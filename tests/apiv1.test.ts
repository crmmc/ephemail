import assert from "node:assert/strict";
import { test } from "node:test";
import { jsonRequest, loginAs } from "./harness/app.ts";
import {
  MAILBOX_OWN_KEYS, countWhere, mailboxCounts, seedRawMessage, seedUserKey, seedUserMailbox,
  setupV1, v1Fetch, v1Ok,
  type ClaimData, type DomainsData, type EmailDetailView, type EmailListData, type MailboxOwnView, type WaitData,
} from "./harness/apiv1.ts";
import { RAW_EML, deletedKeys, seedMessage, setCounts } from "./harness/emails.ts";
import { TEST_MAILBOX_PASSWORD, apiRequest, assertError, dbValue, seedMailbox } from "./harness/mailboxes.ts";
import { parseV1WaitQuery } from "../worker/lib/v1-input.ts";

test("API key auth accepts Bearer and X-API-Key only and rejects cookies and revoked keys", async () => {
  const { env, app } = await setupV1();
  const alice = await seedUserMailbox(env, "alice", "alice@example.com", { canLogin: true, password: TEST_MAILBOX_PASSWORD });
  assertError(await v1Fetch(app, "GET", "/api/v1/domains", null), 401, "UNAUTHORIZED");
  assertError(await v1Fetch(app, "GET", "/api/v1/domains", "fm_invalid"), 401, "UNAUTHORIZED");
  assertError(await v1Fetch(app, "GET", "/api/v1/domains", null, { headers: { authorization: "Basic abc" } }), 401, "UNAUTHORIZED");
  const mailboxApp = await loginAs(env, "alice@example.com", TEST_MAILBOX_PASSWORD);
  assertError(await apiRequest(mailboxApp, "GET", "/api/v1/domains"), 401, "UNAUTHORIZED");
  assert.equal((await v1Fetch(app, "GET", "/api/v1/domains", alice.key)).status, 200);
  await env.TEMP_MAIL_DB.prepare("DELETE FROM api_keys WHERE id = ?").bind(alice.keyId).run();
  assertError(await v1Fetch(app, "GET", "/api/v1/domains", alice.key), 401, "UNAUTHORIZED");
});

test("GET /api/v1/domains normalizes MAIL_DOMAIN, accepts X-API-Key, and throttles last_used_at writes", async () => {
  const { env, app } = await setupV1({ MAIL_DOMAIN: "Example.com, extra.org  example.com" });
  const alice = await seedUserKey(env, "alice");
  const first = await jsonRequest<DomainsData>(app, "/api/v1/domains", { headers: { "x-api-key": alice.key } });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { ok: true, data: { domains: ["example.com", "extra.org"] } });
  const row = await env.TEMP_MAIL_DB.prepare("SELECT last_used_at FROM api_keys WHERE id = ?").bind(alice.keyId).first<{ last_used_at: number | null }>();
  assert.ok(row !== null && row.last_used_at !== null && row.last_used_at > 1_000_000_000_000 && row.last_used_at <= Date.now());
  await env.TEMP_MAIL_DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(12345, alice.keyId).run();
  assert.deepEqual(await v1Ok<DomainsData>(app, "GET", "/api/v1/domains", alice.key), { domains: ["example.com", "extra.org"] });
  assert.equal(await dbValue(env, "SELECT last_used_at FROM api_keys WHERE id = ?", alice.keyId), 12345);
});

test("GET /api/v1/mailboxes lists only mailboxes bound to the key owner", async () => {
  const { env, app } = await setupV1();
  const alice = await seedUserKey(env, "alice");
  const bob = await seedUserMailbox(env, "bob", "bob@example.com");
  const pinned = await seedMailbox(env, "a1@example.com", { ownerId: alice.id, pinned: true });
  await seedMailbox(env, "a2@example.com", { ownerId: alice.id, favorite: true });
  await seedMailbox(env, "unowned@example.com");
  const data = await v1Ok<{ mailboxes: MailboxOwnView[] }>(app, "GET", "/api/v1/mailboxes", alice.key);
  assert.deepEqual(data.mailboxes.map((item) => item.address), ["a1@example.com", "a2@example.com"]);
  assert.deepEqual([data.mailboxes[0].id, data.mailboxes[0].isPinned, data.mailboxes[1].isFavorite], [pinned, true, true]);
  assert.deepEqual(Object.keys(data.mailboxes[0]).sort(), MAILBOX_OWN_KEYS);
  const own = await v1Ok<{ mailboxes: MailboxOwnView[] }>(app, "GET", "/api/v1/mailboxes", bob.key);
  assert.deepEqual(own.mailboxes.map((item) => item.address), ["bob@example.com"]);
});

test("POST /api/v1/mailboxes random mode validates input and enforces quota per item", async () => {
  const { env, app } = await setupV1({ MAIL_DOMAIN: "example.com, extra.org" });
  const alice = await seedUserKey(env, "alice", { mailboxLimit: 2 });
  const invalid = [
    {}, { mode: "bogus" }, { mode: "random", count: 0 }, { mode: "random", count: 51 }, { mode: "random", length: 5 },
    { mode: "random", length: 21 }, { mode: "random", domain: "other.org" }, { mode: "random", count: "2" },
    { mode: "random", extra: true }, { mode: "custom", locals: ["a"], length: 8 }, "not-object", [1],
  ];
  for (const body of invalid) assertError(await v1Fetch(app, "POST", "/api/v1/mailboxes", alice.key, { json: body }), 400, "VALIDATION_ERROR");
  const first = await v1Ok<ClaimData>(app, "POST", "/api/v1/mailboxes", alice.key, { mode: "random" });
  assert.deepEqual([first.createdCount, first.failedCount, first.results.length], [1, 0, 1]);
  assert.match(first.results[0].address, /^[a-z0-9]{8}@example\.com$/);
  assert.deepEqual([first.results[0].success, first.results[0].status, typeof first.results[0].mailboxId], [true, "created", "number"]);
  const second = await v1Ok<ClaimData>(app, "POST", "/api/v1/mailboxes", alice.key, { mode: "random", count: 2, length: 10, domain: " EXTRA.org " });
  assert.deepEqual([second.createdCount, second.failedCount], [1, 1]);
  const succeeded = second.results.find((item) => item.success);
  const failed = second.results.find((item) => !item.success);
  assert.ok(succeeded !== undefined && failed !== undefined);
  assert.match(succeeded.address, /^[a-z0-9]{10}@extra\.org$/);
  assert.deepEqual([failed.success, failed.status, failed.error, "mailboxId" in failed], [false, "failed", "邮箱数量已达上限", false]);
  assert.equal(await countWhere(env, "user_mailboxes", "user_id", alice.id), 2);
});

test("POST /api/v1/mailboxes custom mode reports per-item statuses and only admin keys claim unowned mailboxes", async () => {
  const { env, app } = await setupV1();
  const alice = await seedUserKey(env, "alice", { mailboxLimit: 10 });
  const bob = await seedUserKey(env, "bob");
  const admin = await seedUserKey(env, "admin", { role: "admin" });
  const freeId = await seedMailbox(env, "free@example.com");
  await seedMailbox(env, "own@example.com", { ownerId: alice.id });
  await seedMailbox(env, "bobmail@example.com", { ownerId: bob.id });
  const data = await v1Ok<ClaimData>(app, "POST", "/api/v1/mailboxes", alice.key, {
    mode: "custom", locals: [" Own ", "free", "bobmail", "brandnew", "brandnew"], domain: "example.com",
  });
  assert.deepEqual(data.results.map((item) => [item.address, item.success, item.status]), [
    ["own@example.com", true, "exists"], ["free@example.com", false, "failed"], ["bobmail@example.com", false, "failed"],
    ["brandnew@example.com", true, "created"], ["brandnew@example.com", true, "exists"],
  ]);
  assert.deepEqual([data.createdCount, data.failedCount], [3, 2]);
  assert.deepEqual([data.results[1].error, "mailboxId" in data.results[1], data.results[2].error], ["邮箱已存在且无主，请联系管理员分配", false, "邮箱已属于其他用户"]);
  assert.equal(await countWhere(env, "user_mailboxes", "mailbox_id", freeId), 0);
  assert.equal(await countWhere(env, "user_mailboxes", "user_id", alice.id), 2);
  const invalid = [
    { mode: "custom" }, { mode: "custom", locals: [] }, { mode: "custom", locals: "a" }, { mode: "custom", locals: [1] },
    { mode: "custom", locals: Array.from({ length: 51 }, (_, index) => `l${index}`) }, { mode: "custom", locals: ["a"], domain: "other.org" },
    { mode: "custom", locals: ["bad local"] }, { mode: "custom", locals: ["a@b"] }, { mode: "custom", locals: [""] },
  ];
  for (const body of invalid) assertError(await v1Fetch(app, "POST", "/api/v1/mailboxes", alice.key, { json: body }), 400, "VALIDATION_ERROR");
  const raceId = await seedMailbox(env, "race@example.com");
  const race = await Promise.all([
    v1Fetch<ClaimData>(app, "POST", "/api/v1/mailboxes", alice.key, { json: { mode: "custom", locals: ["race"] } }),
    v1Fetch<ClaimData>(app, "POST", "/api/v1/mailboxes", bob.key, { json: { mode: "custom", locals: ["race"] } }),
  ]);
  const raceItems = race.flatMap((response) => (response.body.ok ? response.body.data.results : []));
  assert.deepEqual(raceItems.map((item) => [item.success, item.error]), [
    [false, "邮箱已存在且无主，请联系管理员分配"], [false, "邮箱已存在且无主，请联系管理员分配"],
  ]);
  assert.equal(await countWhere(env, "user_mailboxes", "mailbox_id", raceId), 0);
  const claimed = await v1Ok<ClaimData>(app, "POST", "/api/v1/mailboxes", admin.key, { mode: "custom", locals: ["free", "race"], domain: "example.com" });
  assert.deepEqual(claimed.results.map((item) => [item.address, item.success, item.status, item.mailboxId]), [
    ["free@example.com", true, "claimed", freeId], ["race@example.com", true, "claimed", raceId],
  ]);
  assert.deepEqual([await dbValue(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", freeId), await dbValue(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", raceId)], [admin.id, admin.id]);
});

test("DELETE /api/v1/mailboxes removes only the owner's mailbox with messages and R2 objects", async () => {
  const { env, app } = await setupV1();
  const admin = await seedUserKey(env, "admin", { role: "admin" });
  const alice = await seedUserMailbox(env, "alice", "mine@example.com");
  const bob = await seedUserMailbox(env, "bob", "bob@example.com");
  const unowned = await seedMailbox(env, "unowned@example.com");
  const keys = ["eml/mine-1.eml", "eml/mine-2.eml", "eml/bob-1.eml"];
  for (const key of keys) await env.MAIL_EML.put(key, "raw");
  await seedMessage(env, alice.mailboxId, { key: keys[0] });
  await seedMessage(env, alice.mailboxId, { key: keys[1] });
  await seedMessage(env, bob.mailboxId, { key: keys[2] });
  const base = "/api/v1/mailboxes";
  const cases = [
    [`${base}?address=bob@example.com`, alice.key, 404, "NOT_FOUND"], [`${base}?address=unowned@example.com`, alice.key, 404, "NOT_FOUND"],
    [`${base}?address=missing@example.com`, alice.key, 404, "NOT_FOUND"], [`${base}?address=bad`, alice.key, 400, "VALIDATION_ERROR"],
    [base, alice.key, 400, "VALIDATION_ERROR"], [`${base}?address=mine@example.com`, admin.key, 404, "NOT_FOUND"],
  ] as const;
  for (const [path, key, status, code] of cases) assertError(await v1Fetch(app, "DELETE", path, key), status, code);
  env.MAIL_EML.clearOps();
  assert.deepEqual(await v1Ok(app, "DELETE", "/api/v1/mailboxes?address=MINE@Example.com", alice.key), { deleted: true });
  assert.deepEqual(deletedKeys(app), [keys[0], keys[1]]);
  const counts = await Promise.all([
    countWhere(env, "messages", "mailbox_id", alice.mailboxId), countWhere(env, "user_mailboxes", "mailbox_id", alice.mailboxId),
    countWhere(env, "mailboxes", "id", alice.mailboxId), countWhere(env, "mailboxes", "id", bob.mailboxId),
    countWhere(env, "mailboxes", "id", unowned), env.MAIL_EML.has(keys[2]),
  ]);
  assert.deepEqual(counts, [0, 0, 0, 1, 1, true]);
});

test("GET /api/v1/emails uses id cursors, default limit 20, and never writes is_read", async () => {
  const { env, app } = await setupV1();
  const alice = await seedUserMailbox(env, "alice", "alice@example.com");
  const bob = await seedUserMailbox(env, "bob", "bob@example.com");
  const ids: number[] = [];
  for (let index = 1; index <= 21; index += 1) ids.push(await seedMessage(env, alice.mailboxId, { subject: `S${index}` }));
  await seedMessage(env, bob.mailboxId, { subject: "other" });
  await setCounts(env, alice.mailboxId, 21, 21);
  const latest = await v1Ok<EmailListData>(app, "GET", "/api/v1/emails?mailbox=alice@example.com", alice.key);
  assert.deepEqual(latest.items.map((item) => item.id), ids.slice(1));
  assert.deepEqual([latest.nextAfterId, Object.keys(latest).sort()], [ids[20], ["items", "nextAfterId"]]);
  const after = await v1Ok<EmailListData>(app, "GET", `/api/v1/emails?mailbox=alice@example.com&after_id=${ids[18]}&limit=2`, alice.key);
  assert.deepEqual([after.items.map((item) => item.id), after.nextAfterId], [[ids[19], ids[20]], ids[20]]);
  const empty = await v1Ok<EmailListData>(app, "GET", `/api/v1/emails?mailbox=alice@example.com&after_id=${ids[20]}`, alice.key);
  assert.deepEqual([empty.items, empty.nextAfterId], [[], ids[20]]);
  const latestTwo = await v1Ok<EmailListData>(app, "GET", "/api/v1/emails?mailbox=alice@example.com&limit=2", alice.key);
  assert.deepEqual(latestTwo.items.map((item) => item.id), [ids[19], ids[20]]);
  const badQueries = ["", "mailbox=bad", "mailbox=alice@example.com&limit=0", "mailbox=alice@example.com&limit=101", "mailbox=alice@example.com&after_id=abc"];
  for (const query of badQueries) assertError(await v1Fetch(app, "GET", `/api/v1/emails?${query}`, alice.key), 400, "VALIDATION_ERROR");
  const foreignMailbox = await v1Fetch(app, "GET", "/api/v1/emails?mailbox=bob@example.com", alice.key);
  const missingMailbox = await v1Fetch(app, "GET", "/api/v1/emails?mailbox=missing@example.com", alice.key);
  assertError(foreignMailbox, 404, "NOT_FOUND");
  assertError(missingMailbox, 404, "NOT_FOUND");
  assert.deepEqual(foreignMailbox.body, missingMailbox.body);
  assertError(await v1Fetch(app, "GET", "/api/v1/emails?mailbox=alice@example.com", bob.key), 404, "NOT_FOUND");
  const readCount = await dbValue(env, "SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ? AND is_read = 1", alice.mailboxId);
  const unread = await dbValue(env, "SELECT unread_count FROM mailboxes WHERE id = ?", alice.mailboxId);
  assert.deepEqual([await countWhere(env, "messages", "mailbox_id", alice.mailboxId), readCount, unread], [21, 0, 21]);
});

test("GET /api/v1/emails/:id and raw serve detail without marking read and encode base64", async () => {
  const { env, app } = await setupV1();
  const alice = await seedUserMailbox(env, "alice", "alice@example.com");
  const bob = await seedUserKey(env, "bob");
  const messageId = await seedRawMessage(env, alice.mailboxId, "alice@example.com", "detail-uuid", { code: "482913", subject: "Your verification code" });
  const missing = await seedMessage(env, alice.mailboxId, { key: "eml/missing.eml" });
  const emptyKey = await seedMessage(env, alice.mailboxId, { key: "" });
  await setCounts(env, alice.mailboxId, 3, 3);
  const data = await v1Ok<{ email: EmailDetailView }>(app, "GET", `/api/v1/emails/${messageId}`, alice.key);
  assert.deepEqual(Object.keys(data), ["email"]);
  const fields = [data.email.id, data.email.code, data.email.hasRaw, data.email.isRead, data.email.to, data.email.text.includes("482913")];
  assert.deepEqual(fields, [messageId, "482913", true, false, "dest@example.com", true]);
  const raw = await v1Fetch<{ filename: string; contentType: string; contentBase64: string }>(app, "GET", `/api/v1/emails/${messageId}/raw`, alice.key);
  assert.equal(raw.status, 200);
  assert.ok((raw.headers.get("content-type") ?? "").startsWith("application/json"));
  const contents = Buffer.from(RAW_EML, "utf8").toString("base64");
  assert.deepEqual(raw.body, { ok: true, data: { filename: `${messageId}.eml`, contentType: "message/rfc822", contentBase64: contents } });
  const state = [await dbValue(env, "SELECT is_read FROM messages WHERE id = ?", messageId), await dbValue(env, "SELECT unread_count FROM mailboxes WHERE id = ?", alice.mailboxId)];
  assert.deepEqual(state, [0, 3]);
  assertError(await v1Fetch(app, "GET", `/api/v1/emails/${messageId}`, bob.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "GET", `/api/v1/emails/${messageId}/raw`, bob.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "GET", `/api/v1/emails/${missing}/raw`, alice.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "GET", `/api/v1/emails/${emptyKey}/raw`, alice.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "GET", "/api/v1/emails/99999", alice.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "GET", "/api/v1/emails/abc", alice.key), 400, "VALIDATION_ERROR");
  assertError(await v1Fetch(app, "GET", "/api/v1/emails/abc/raw", alice.key), 400, "VALIDATION_ERROR");
});

test("DELETE /api/v1/emails removes a message or clears a mailbox with R2 cleanup and counters", async () => {
  const { env, app } = await setupV1();
  const alice = await seedUserMailbox(env, "alice", "alice@example.com");
  const bob = await seedUserMailbox(env, "bob", "bob@example.com");
  const keys = ["eml/alice-1.eml", "eml/alice-2.eml", "eml/bob-1.eml"];
  for (const key of keys) await env.MAIL_EML.put(key, "raw");
  const first = await seedMessage(env, alice.mailboxId, { key: keys[0] });
  await seedMessage(env, alice.mailboxId, { key: keys[1], isRead: true });
  await seedMessage(env, alice.mailboxId, { key: "" });
  const bobMessage = await seedMessage(env, bob.mailboxId, { key: keys[2] });
  await setCounts(env, alice.mailboxId, 3, 2);
  await setCounts(env, bob.mailboxId, 1, 1);
  env.MAIL_EML.clearOps();
  assert.deepEqual(await v1Ok(app, "DELETE", `/api/v1/emails/${first}`, alice.key), { deleted: true });
  assert.deepEqual(deletedKeys(app), [keys[0]]);
  assert.deepEqual(await mailboxCounts(env, alice.mailboxId), [2, 1]);
  assertError(await v1Fetch(app, "DELETE", `/api/v1/emails/${bobMessage}`, alice.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "DELETE", "/api/v1/emails/99999", alice.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "DELETE", "/api/v1/emails/abc", alice.key), 400, "VALIDATION_ERROR");
  env.MAIL_EML.clearOps();
  const cleared = await v1Ok(app, "DELETE", "/api/v1/emails?mailbox=ALICE@example.com", alice.key);
  assert.deepEqual(cleared, { deletedCount: 2 });
  assert.deepEqual(deletedKeys(app), [keys[1]]);
  const remaining = [await mailboxCounts(env, alice.mailboxId), await countWhere(env, "messages", "mailbox_id", alice.mailboxId), env.MAIL_EML.has(keys[2])];
  assert.deepEqual(remaining, [[0, 0], 0, true]);
  assertError(await v1Fetch(app, "DELETE", "/api/v1/emails?mailbox=bob@example.com", alice.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "DELETE", "/api/v1/emails", alice.key), 400, "VALIDATION_ERROR");
  assertError(await v1Fetch(app, "DELETE", "/api/v1/emails?mailbox=missing@example.com", alice.key), 404, "NOT_FOUND");
});

test("admin API keys only reach admin-bound mailboxes and have no admin endpoints", async () => {
  const { env, app } = await setupV1();
  const admin = await seedUserMailbox(env, "admin", "root@example.com", { role: "admin" });
  const alice = await seedUserMailbox(env, "alice", "alice@example.com");
  const rootMessage = await seedRawMessage(env, admin.mailboxId, "root@example.com", "root-uuid");
  const aliceMessage = await seedRawMessage(env, alice.mailboxId, "alice@example.com", "alice-uuid");
  const boxes = await v1Ok<{ mailboxes: MailboxOwnView[] }>(app, "GET", "/api/v1/mailboxes", admin.key);
  assert.deepEqual(boxes.mailboxes.map((item) => item.address), ["root@example.com"]);
  const ownDetail = await v1Ok<{ email: EmailDetailView }>(app, "GET", `/api/v1/emails/${rootMessage}`, admin.key);
  assert.equal(ownDetail.email.id, rootMessage);
  const foreign = [
    ["GET", "/api/v1/emails?mailbox=alice@example.com"], ["GET", `/api/v1/emails/${aliceMessage}`],
    ["GET", `/api/v1/emails/${aliceMessage}/raw`], ["DELETE", `/api/v1/emails/${aliceMessage}`],
    ["DELETE", "/api/v1/emails?mailbox=alice@example.com"], ["DELETE", "/api/v1/mailboxes?address=alice@example.com"],
  ] as const;
  for (const [method, path] of foreign) assertError(await v1Fetch(app, method, path, admin.key), 404, "NOT_FOUND");
  const foreignMessage = await v1Fetch(app, "GET", `/api/v1/emails/${aliceMessage}`, admin.key);
  const missingMessage = await v1Fetch(app, "GET", "/api/v1/emails/99999", admin.key);
  assertError(missingMessage, 404, "NOT_FOUND");
  assert.deepEqual(foreignMessage.body, missingMessage.body);
  assertError(await v1Fetch(app, "GET", "/api/v1/users", admin.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "GET", "/api/v1/settings", admin.key), 404, "NOT_FOUND");
  for (const path of ["/api/users", "/api/settings", "/api/api-keys"]) assertError(await jsonRequest(app, path, { headers: { authorization: `Bearer ${admin.key}` } }), 401, "UNAUTHORIZED");
});

test("GET /api/v1/wait polls every 2 seconds, returns new mail early, and times out with an empty result", async () => {
  const { env, app } = await setupV1();
  const alice = await seedUserMailbox(env, "alice", "alice@example.com");
  await seedUserMailbox(env, "bob", "bob@example.com");
  const first = await seedMessage(env, alice.mailboxId, { subject: "A" });
  const second = await seedMessage(env, alice.mailboxId, { subject: "B" });
  const immediate = await v1Ok<WaitData>(app, "GET", "/api/v1/wait?mailbox=alice@example.com", alice.key);
  assert.deepEqual([immediate.items.map((item) => item.id), immediate.nextAfterId, immediate.timedOut], [[first, second], second, false]);
  // 300ms 后到达的新邮件要等到 2 秒轮询点才返回：1 秒间隔会在 1 秒左右返回，这里能区分开。
  setTimeout(() => void seedMessage(env, alice.mailboxId, { subject: "C" }), 300);
  const startedAt = Date.now();
  const polled = await v1Ok<WaitData>(app, "GET", `/api/v1/wait?mailbox=alice@example.com&after_id=${second}&timeout=5`, alice.key);
  const elapsed = Date.now() - startedAt;
  assert.deepEqual([polled.items.map((item) => item.subject), polled.nextAfterId, polled.timedOut], [["C"], polled.items[0].id, false]);
  assert.ok(elapsed >= 1_800 && elapsed < 4_000, `elapsed=${elapsed}`);
  const timedOutAt = Date.now();
  const empty = await v1Ok<WaitData>(app, "GET", `/api/v1/wait?mailbox=alice@example.com&after_id=${polled.nextAfterId}&timeout=1`, alice.key);
  assert.deepEqual([empty.items, empty.nextAfterId, empty.timedOut], [[], polled.nextAfterId, true]);
  assert.ok(Date.now() - timedOutAt >= 900);
  const badQueries = ["", "mailbox=bad", "mailbox=alice@example.com&timeout=abc", "mailbox=alice@example.com&after_id=abc"];
  for (const query of badQueries) assertError(await v1Fetch(app, "GET", `/api/v1/wait?${query}`, alice.key), 400, "VALIDATION_ERROR");
  const timeoutFor = (timeout?: string) =>
    parseV1WaitQuery({ mailbox: "alice@example.com", ...(timeout === undefined ? {} : { timeout }) }).timeoutSeconds;
  assert.deepEqual([timeoutFor(), timeoutFor("0"), timeoutFor("3"), timeoutFor("999"), timeoutFor("-5")], [25, 1, 3, 25, 1]);
  assertError(await v1Fetch(app, "GET", "/api/v1/wait?mailbox=bob@example.com", alice.key), 404, "NOT_FOUND");
  assertError(await v1Fetch(app, "GET", "/api/v1/wait?mailbox=missing@example.com", alice.key), 404, "NOT_FOUND");
});

test("API key rate limit returns 429 on the 121st request and uses the configured limit", async () => {
  const { env, app } = await setupV1();
  // 限流按用户计数且计数器是模块级单例：先用占位用户把本用例的用户 id 推到本文件其他用例没用过的区间。
  for (let index = 0; index < 30; index += 1) {
    await env.TEMP_MAIL_DB.prepare("INSERT INTO users (username, password_hash) VALUES (?, 'pad')").bind(`pad-${index}`).run();
  }
  const alice = await seedUserKey(env, "alice");
  const bob = await seedUserKey(env, "bob");
  for (let request = 1; request <= 120; request += 1) assert.equal((await v1Fetch<DomainsData>(app, "GET", "/api/v1/domains", alice.key)).status, 200, `request ${request}`);
  const limited = await v1Fetch(app, "GET", "/api/v1/domains", alice.key);
  assertError(limited, 429, "RATE_LIMITED");
  const retryAfter = Number(limited.headers.get("retry-after"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60);
  assert.equal((await v1Fetch(app, "GET", "/api/v1/domains", bob.key)).status, 200);
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = 2 WHERE key = 'api_key_rate_limit_per_minute'").run();
  const carol = await seedUserKey(env, "carol");
  assert.equal((await v1Fetch(app, "GET", "/api/v1/domains", carol.key)).status, 200);
  assert.equal((await v1Fetch(app, "GET", "/api/v1/domains", carol.key)).status, 200);
  assertError(await v1Fetch(app, "GET", "/api/v1/domains", carol.key), 429, "RATE_LIMITED");
});
