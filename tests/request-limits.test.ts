import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_API_KEYS_PER_USER } from "../worker/lib/api-keys.ts";
import { ApiError } from "../worker/lib/errors.ts";
import { MAX_BATCH_IDS, parseMailboxBatchBody } from "../worker/lib/mailbox-input.ts";
import { JSON_BODY_MAX_BYTES, readJsonBody } from "../worker/lib/response.ts";
import { SEND_BODY_MAX_BYTES } from "../worker/lib/send-input.ts";
import { ValidationError } from "../worker/lib/validation.ts";
import { EMAIL_DETAIL_RATE_LIMIT_PER_MINUTE } from "../worker/routes/emails.ts";
import { jsonRequest, loginAs, type TestApp, type TestEnv } from "./harness/app.ts";
import { seedApiKey, seedUserKey, setupV1, v1Fetch } from "./harness/apiv1.ts";
import { seedMessage } from "./harness/emails.ts";
import {
  TEST_PASSWORD, apiOk, apiRequest, assertError, dbValue, seedMailbox, seedUser, setupMailboxEnv, type SeedUserOptions,
} from "./harness/mailboxes.ts";

interface CreatedKey { id: number; name: string; prefix: string; key: string; createdAt: number; }
interface BatchSendData { results: Array<{ index: number; success: boolean; error: string }>; }

// 限流器是模块级单例，各测试共享计数；先用占位用户把目标用户的 id 推到本文件内唯一的区间。
const UNIQUE_USER_ID_PAD = 30;

async function padUsers(env: TestEnv, prefix: string): Promise<void> {
  for (let index = 0; index < UNIQUE_USER_ID_PAD; index += 1) {
    await env.TEMP_MAIL_DB.prepare("INSERT INTO users (username, password_hash) VALUES (?, 'pad')")
      .bind(`pad-${prefix}-${index}`)
      .run();
  }
}

async function seedPaddedUser(env: TestEnv, username: string, options: SeedUserOptions = {}): Promise<number> {
  await padUsers(env, username);
  return seedUser(env, username, options);
}

async function seedPaddedUserKey(env: TestEnv, username: string) {
  await padUsers(env, `v1-${username}`);
  return seedUserKey(env, username);
}

function isApiError(error: unknown, code: string, status: number, message: string): boolean {
  return error instanceof ApiError && error.code === code && error.status === status && error.message === message;
}

function postRawJson(app: TestApp, path: string, body: string) {
  return jsonRequest(app, path, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) },
  });
}

// 没有 Content-Length 的流式请求体：state 记录从流里拉取的块数与是否被取消。
function streamedRequest(chunks: Uint8Array[]) {
  const state = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.pulled >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[state.pulled]);
      state.pulled += 1;
    },
    cancel() {
      state.cancelled = true;
    },
  });
  const request = new Request("http://ephemail.test/api/x", { method: "POST", body: stream, duplex: "half" });
  return { request, state };
}

test("parseMailboxBatchBody caps unique ids at 200", () => {
  const ids = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
  assert.deepEqual(parseMailboxBatchBody({ ids: ids(MAX_BATCH_IDS), action: "deny" }), { ids: ids(MAX_BATCH_IDS), action: "deny" });
  const duplicated = parseMailboxBatchBody({ ids: [...ids(MAX_BATCH_IDS), 1, 2], action: "deny" });
  assert.deepEqual(duplicated.ids, ids(MAX_BATCH_IDS));
  assert.throws(
    () => parseMailboxBatchBody({ ids: ids(MAX_BATCH_IDS + 1), action: "deny" }),
    (error: unknown) => error instanceof ValidationError && error.code === "VALIDATION_ERROR" && error.status === 400,
  );
});

test("POST /api/mailboxes/batch runs 200 ids and rejects 201 with 400", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const mailboxIds: number[] = [];
  for (let index = 0; index < MAX_BATCH_IDS; index += 1) {
    mailboxIds.push(await seedMailbox(env, `batch-${index}@example.com`));
  }
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  assert.deepEqual(await apiOk(admin, "POST", "/api/mailboxes/batch", { ids: mailboxIds, action: "deny" }), { updated: MAX_BATCH_IDS });
  assertError(
    await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids: [...mailboxIds, 999_999], action: "deny" }),
    400, "VALIDATION_ERROR",
  );
  assert.equal(await dbValue(env, "SELECT auth_version FROM mailboxes WHERE id = ?", mailboxIds[0]), 1);
});

test("readJsonBody rejects oversized Content-Length before reading the body", async () => {
  const url = "http://ephemail.test/api/x";
  const oversized = new Request(url, {
    method: "POST",
    headers: { "content-length": String(JSON_BODY_MAX_BYTES + 1) },
    body: "x",
  });
  await assert.rejects(readJsonBody(oversized), (error: unknown) => isApiError(error, "VALIDATION_ERROR", 400, "请求体过大"));
  assert.equal(oversized.bodyUsed, false);

  const exactBody = JSON.stringify({ pad: "x".repeat(JSON_BODY_MAX_BYTES - 10) });
  assert.equal(Buffer.byteLength(exactBody), JSON_BODY_MAX_BYTES);
  const exact = new Request(url, {
    method: "POST",
    headers: { "content-length": String(JSON_BODY_MAX_BYTES) },
    body: exactBody,
  });
  assert.deepEqual(Object.keys((await readJsonBody(exact)) as Record<string, unknown>), ["pad"]);

  const small = new Request(url, { method: "POST", headers: { "content-length": "20" }, body: '{"a":1234567890}' });
  await assert.rejects(readJsonBody(small, 16), (error: unknown) => isApiError(error, "VALIDATION_ERROR", 400, "请求体过大"));
  assert.equal(small.bodyUsed, false);
  assert.deepEqual(await readJsonBody(small, 32), { a: 1234567890 });

  const withoutLength = new Request(url, { method: "POST", body: '{"ok":true}' });
  assert.equal(withoutLength.headers.get("content-length"), null);
  assert.deepEqual(await readJsonBody(withoutLength), { ok: true });
  await assert.rejects(
    readJsonBody(new Request(url, { method: "POST", body: "{bad" })),
    (error: unknown) => isApiError(error, "VALIDATION_ERROR", 400, "请求体不是合法的 JSON"),
  );
});

test("readJsonBody stops reading a streamed body once the actual size exceeds the limit", async () => {
  const chunkBytes = 1024;
  const totalBytes = 80 * 1024;
  const chunks = Array.from({ length: totalBytes / chunkBytes }, () => new Uint8Array(chunkBytes).fill(0x78));
  const { request, state } = streamedRequest(chunks);
  assert.equal(request.headers.get("content-length"), null);
  await assert.rejects(readJsonBody(request), (error: unknown) => isApiError(error, "VALIDATION_ERROR", 400, "请求体过大"));
  assert.equal(state.cancelled, true);
  assert.ok(state.pulled * chunkBytes < totalBytes, `pulled ${state.pulled * chunkBytes} bytes`);
});

test("readJsonBody parses a streamed body within the limit across chunk boundaries", async () => {
  // 多字节字符按 3 字节编码，100 字节的切点会落在字符中间：流式解码不能把它拆坏。
  const pad = "中".repeat(300);
  const bytes = new TextEncoder().encode(JSON.stringify({ pad }));
  const chunks = Array.from({ length: Math.ceil(bytes.length / 100) }, (_, index) => bytes.slice(index * 100, (index + 1) * 100));
  const { request, state } = streamedRequest(chunks);
  assert.equal(request.headers.get("content-length"), null);
  assert.deepEqual(await readJsonBody(request), { pad });
  assert.equal(state.cancelled, false);
  assert.equal(state.pulled, chunks.length);
});

test("readJsonBody rejects by actual size when Content-Length understates the body", async () => {
  const request = new Request("http://ephemail.test/api/x", {
    method: "POST",
    headers: { "content-length": "1000" },
    body: "x".repeat(80 * 1024),
  });
  await assert.rejects(readJsonBody(request), (error: unknown) => isApiError(error, "VALIDATION_ERROR", 400, "请求体过大"));
});

test("readJsonBody allows exactly the limit across uneven chunks and keeps stream failures at 400", async () => {
  // 上限 16 字节：6+10 恰好等于上限要正常解析，6+11 多 1 字节要拒绝。
  const exact = new TextEncoder().encode('{"pad":"123456"}');
  assert.equal(exact.length, 16);
  const atLimit = streamedRequest([exact.slice(0, 6), exact.slice(6)]);
  assert.deepEqual(await readJsonBody(atLimit.request, 16), { pad: "123456" });
  assert.equal(atLimit.state.cancelled, false);
  const overLimit = streamedRequest([exact.slice(0, 6), new Uint8Array(11).fill(0x20)]);
  await assert.rejects(readJsonBody(overLimit.request, 16), (error: unknown) => isApiError(error, "VALIDATION_ERROR", 400, "请求体过大"));
  assert.equal(overLimit.state.cancelled, true);

  // 客户端中途断开时 reader.read() 拒绝：仍是 400，不让原始异常进入 500。
  let pulls = 0;
  const aborted = new Request("http://ephemail.test/api/x", {
    method: "POST",
    duplex: "half",
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 1) throw new Error("client aborted");
        controller.enqueue(new Uint8Array(2).fill(0x7b));
      },
    }),
  });
  await assert.rejects(readJsonBody(aborted), (error: unknown) => isApiError(error, "VALIDATION_ERROR", 400, "请求体不是合法的 JSON"));
});

test("send routes accept bodies up to 4MB while other routes stop at 64KB", async () => {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  await seedMailbox(env, "admin@example.com", { ownerId: adminId });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const sendItem = { from: "admin@example.com", to: "to@example.net", subject: "big", html: "x".repeat(JSON_BODY_MAX_BYTES) };
  const largeBody = JSON.stringify(sendItem);
  assert.ok(Buffer.byteLength(largeBody) > JSON_BODY_MAX_BYTES && Buffer.byteLength(largeBody) < SEND_BODY_MAX_BYTES);

  // 渠道未配置：请求体已被完整解析并进入发信流程，而不是被通用上限拒绝。
  assertError(await postRawJson(admin, "/api/send", largeBody), 503, "PROVIDER_NOT_CONFIGURED");
  const batch = await apiOk<BatchSendData>(admin, "POST", "/api/send/batch", { items: [sendItem] });
  assert.deepEqual(batch.results.map((item) => [item.index, item.success]), [[0, false]]);
  const oversizedForGeneric = await postRawJson(admin, "/api/mailboxes/batch", JSON.stringify({ ids: [1], action: "deny", forwardTo: largeBody.slice(0, JSON_BODY_MAX_BYTES) }));
  assertError(oversizedForGeneric, 400, "VALIDATION_ERROR");
  assert.equal(oversizedForGeneric.body.ok ? "" : oversizedForGeneric.body.error.message, "请求体过大");

  const oversized = JSON.stringify({ ...sendItem, html: "x".repeat(SEND_BODY_MAX_BYTES) });
  assert.ok(Buffer.byteLength(oversized) > SEND_BODY_MAX_BYTES);
  for (const path of ["/api/send", "/api/send/batch"]) {
    const response = await postRawJson(admin, path, oversized);
    assertError(response, 400, "VALIDATION_ERROR");
    assert.equal(response.body.ok ? "" : response.body.error.message, "请求体过大");
  }
});

test("GET /api/emails/:id is rate limited per session subject with Retry-After", async () => {
  const env = await setupMailboxEnv();
  const ownerId = await seedPaddedUser(env, "detail-owner");
  const otherId = await seedPaddedUser(env, "detail-other");
  const mailboxId = await seedMailbox(env, "detail@example.com", { ownerId });
  const otherMailboxId = await seedMailbox(env, "detail-other@example.com", { ownerId: otherId });
  const messageId = await seedMessage(env, mailboxId);
  const otherMessageId = await seedMessage(env, otherMailboxId);
  const owner = await loginAs(env, "detail-owner", TEST_PASSWORD);

  for (let request = 1; request <= EMAIL_DETAIL_RATE_LIMIT_PER_MINUTE; request += 1) {
    assert.equal((await apiRequest(owner, "GET", `/api/emails/${messageId}`)).status, 200, `request ${request}`);
  }
  const limited = await apiRequest(owner, "GET", `/api/emails/${messageId}`);
  assertError(limited, 429, "RATE_LIMITED");
  const retryAfter = Number(limited.headers.get("retry-after"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `retry-after ${retryAfter}`);
  assert.equal((await apiRequest(owner, "GET", "/api/emails?mailbox=detail@example.com")).status, 200);

  const other = await loginAs(env, "detail-other", TEST_PASSWORD);
  assert.equal((await apiRequest(other, "GET", `/api/emails/${otherMessageId}`)).status, 200);
});

test("GET /api/emails/:id rate limits mailbox sessions per mailbox", async () => {
  const env = await setupMailboxEnv();
  const password = "detail-mb-pass-1";
  const mailboxId = await seedMailbox(env, "detail-mb@example.com", { password, canLogin: true });
  const otherMailboxId = await seedMailbox(env, "detail-mb-other@example.com", { password, canLogin: true });
  const messageId = await seedMessage(env, mailboxId);
  const otherMessageId = await seedMessage(env, otherMailboxId);
  const session = await loginAs(env, "detail-mb@example.com", password);
  const otherSession = await loginAs(env, "detail-mb-other@example.com", password);

  for (let request = 1; request <= EMAIL_DETAIL_RATE_LIMIT_PER_MINUTE; request += 1) {
    assert.equal((await apiRequest(session, "GET", `/api/emails/${messageId}`)).status, 200, `request ${request}`);
  }
  assertError(await apiRequest(session, "GET", `/api/emails/${messageId}`), 429, "RATE_LIMITED");
  // 键是 mailbox:<id>，另一个邮箱的会话有独立的桶
  assert.equal((await apiRequest(otherSession, "GET", `/api/emails/${otherMessageId}`)).status, 200);
});

test("POST /api/api-keys caps each user at 10 keys and releases the slot after revoke", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  await seedUser(env, "bob");
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const aliceKeyCount = () => dbValue(env, "SELECT COUNT(*) AS total FROM api_keys WHERE user_id = ?", aliceId);

  const created: CreatedKey[] = [];
  for (let index = 1; index <= MAX_API_KEYS_PER_USER; index += 1) {
    created.push(await apiOk<CreatedKey>(alice, "POST", "/api/api-keys", { name: `key-${index}` }));
  }
  assertError(await apiRequest(alice, "POST", "/api/api-keys", { name: "key-11" }), 409, "CONFLICT");
  assert.equal(await aliceKeyCount(), MAX_API_KEYS_PER_USER);
  assert.equal((await apiRequest(bob, "POST", "/api/api-keys", { name: "bob-key" })).status, 200);

  assert.deepEqual(await apiOk(alice, "DELETE", `/api/api-keys/${created[0].id}`), { deleted: true });
  const recreated = await apiOk<CreatedKey>(alice, "POST", "/api/api-keys", { name: "key-11" });
  assert.equal(recreated.name, "key-11");
  assert.equal(await aliceKeyCount(), MAX_API_KEYS_PER_USER);
});

test("API keys of the same user share one rate limit bucket", async () => {
  const { env, app } = await setupV1();
  const alice = await seedPaddedUserKey(env, "shared-alice");
  const aliceSecond = await seedApiKey(env, alice.id, "shared-alice-2");
  const bob = await seedPaddedUserKey(env, "shared-bob");
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = 3 WHERE key = 'api_key_rate_limit_per_minute'").run();

  assert.equal((await v1Fetch(app, "GET", "/api/v1/domains", alice.key)).status, 200);
  assert.equal((await v1Fetch(app, "GET", "/api/v1/domains", aliceSecond.key)).status, 200);
  assert.equal((await v1Fetch(app, "GET", "/api/v1/domains", alice.key)).status, 200);
  const limited = await v1Fetch(app, "GET", "/api/v1/domains", aliceSecond.key);
  assertError(limited, 429, "RATE_LIMITED");
  assertError(await v1Fetch(app, "GET", "/api/v1/domains", alice.key), 429, "RATE_LIMITED");
  const retryAfter = Number(limited.headers.get("retry-after"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60, `retry-after ${retryAfter}`);
  assert.equal((await v1Fetch(app, "GET", "/api/v1/domains", bob.key)).status, 200);
});
