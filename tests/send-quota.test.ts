import assert from "node:assert/strict";
import { test } from "node:test";
import { loginAs, type TestEnv } from "./harness/app.ts";
import { TEST_PASSWORD, apiOk, apiRequest, assertError, dbFirst, dbValue } from "./harness/mailboxes.ts";
import { jsonResponse, setupSending, withGlobalFetch, type FetchCall } from "./harness/send.ts";

interface CounterRow {
  minute_start: number;
  minute_count: number;
  day_start: number;
  day_count: number;
}
interface BatchResult {
  results: Array<{ index: number; success: boolean; error?: string; providerMessageId?: string | null; sent?: { id: number } }>;
}
interface LimitedResponse {
  status: number;
  headers: Headers;
  body: { ok: boolean; error?: { code: string; message: string } };
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const item = (subject: string) => ({ from: "alice@example.com", to: "to@example.net", subject, text: "body" });
const adminItem = (subject: string) => ({ ...item(subject), from: "admin@example.com" });

function resendFetch(call: FetchCall): Response {
  const body = call.body as { subject: string } | Array<{ subject: string }>;
  if (Array.isArray(body)) return jsonResponse({ data: body.map((entry) => ({ id: `re-${entry.subject}` })) });
  return jsonResponse({ id: `re-${body.subject}` });
}

function sendflareFetch(call: FetchCall): Response {
  const body = call.body as { subject: string };
  if (body.subject.startsWith("fail")) {
    return jsonResponse({ requestId: "req_fail", success: false, message: "sendflare failure" });
  }
  return jsonResponse({ requestId: `req-${body.subject}`, success: true, data: { id: `sf-${body.subject}` } });
}

async function setSetting(env: TestEnv, key: string, value: number): Promise<void> {
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(value, key).run();
}

function readCounter(env: TestEnv, scope: string): Promise<CounterRow | null> {
  return dbFirst<CounterRow>(
    env, "SELECT minute_start, minute_count, day_start, day_count FROM usage_counters WHERE scope = ?", scope,
  );
}

function errorMessage(response: LimitedResponse): string {
  return response.body.ok ? "" : (response.body.error?.message ?? "");
}

// Retry-After 是窗口剩余秒数向上取整；断言时已过去几毫秒，允许 1 秒误差。
function assertRetryAfter(response: LimitedResponse, windowEndMs: number): void {
  const value = Number(response.headers.get("retry-after"));
  const expected = Math.ceil((windowEndMs - Date.now()) / 1000);
  assert.ok(Number.isSafeInteger(value) && Math.abs(value - expected) <= 1, `Retry-After ${value}, expected about ${expected}`);
}

test("POST /api/send rate-limits normal users per minute with Retry-After and skips the provider", async () => {
  const { env, aliceId } = await setupSending({ RESEND_API_KEY: "re_key" });
  await setSetting(env, "max_send_per_minute_per_user", 2);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch(resendFetch, async (calls) => {
    await apiOk(alice, "POST", "/api/send", item("one"));
    await apiOk(alice, "POST", "/api/send", item("two"));
    const blocked = await apiRequest(alice, "POST", "/api/send", item("three"));
    assertError(blocked, 429, "RATE_LIMITED");
    assert.equal(errorMessage(blocked), "发信过于频繁，请稍后再试");
    const now = Date.now();
    assertRetryAfter(blocked, Math.floor(now / MINUTE_MS) * MINUTE_MS + MINUTE_MS);
    assert.equal(calls.length, 2);
    assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM sent_emails WHERE user_id = ?", aliceId), 2);
  });
  const row = await readCounter(env, `send:${aliceId}`);
  assert.ok(row);
  assert.deepEqual([row.minute_count, row.day_count], [2, 2]);
});

test("POST /api/send enforces the daily quota independently of the minute window", async () => {
  const { env, aliceId } = await setupSending({ RESEND_API_KEY: "re_key" });
  await setSetting(env, "max_send_per_day_per_user", 2);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch(resendFetch, async (calls) => {
    await apiOk(alice, "POST", "/api/send", item("one"));
    await apiOk(alice, "POST", "/api/send", item("two"));
    const blocked = await apiRequest(alice, "POST", "/api/send", item("three"));
    assertError(blocked, 429, "RATE_LIMITED");
    assert.equal(errorMessage(blocked), "今日发信额度已用完");
    const now = Date.now();
    assertRetryAfter(blocked, Math.floor(now / DAY_MS) * DAY_MS + DAY_MS);
    assert.equal(calls.length, 2);

    // 分钟窗口滚过后日配额仍然生效；日窗口滚过后恢复。
    const scope = `send:${aliceId}`;
    await env.TEMP_MAIL_DB.prepare("UPDATE usage_counters SET minute_start = ? WHERE scope = ?")
      .bind(Math.floor(now / MINUTE_MS) * MINUTE_MS - MINUTE_MS, scope)
      .run();
    assertError(await apiRequest(alice, "POST", "/api/send", item("four")), 429, "RATE_LIMITED");
    assert.equal(calls.length, 2);
    await env.TEMP_MAIL_DB.prepare("UPDATE usage_counters SET day_start = ? WHERE scope = ?")
      .bind(Math.floor(now / DAY_MS) * DAY_MS - DAY_MS, scope)
      .run();
    await apiOk(alice, "POST", "/api/send", item("five"));
    assert.equal(calls.length, 3);
    const row = await readCounter(env, scope);
    assert.ok(row);
    assert.deepEqual([row.minute_count, row.day_count], [1, 1]);
  });
});

test("POST /api/send refunds the pre-deducted quota when the provider fails", async () => {
  const { env, aliceId } = await setupSending({ RESEND_API_KEY: "re_key" });
  await setSetting(env, "max_send_per_minute_per_user", 1);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch((call) => {
    const body = call.body as { subject: string };
    return body.subject === "fail" ? jsonResponse({ message: "upstream boom" }, 500) : resendFetch(call);
  }, async (calls) => {
    assertError(await apiRequest(alice, "POST", "/api/send", item("fail")), 500, "INTERNAL_ERROR");
    assert.equal(calls.length, 1);
    const refunded = await readCounter(env, `send:${aliceId}`);
    assert.ok(refunded);
    assert.deepEqual([refunded.minute_count, refunded.day_count], [0, 0]);

    await apiOk(alice, "POST", "/api/send", item("ok"));
    assertError(await apiRequest(alice, "POST", "/api/send", item("again")), 429, "RATE_LIMITED");
    const row = await readCounter(env, `send:${aliceId}`);
    assert.ok(row);
    assert.deepEqual([row.minute_count, row.day_count], [1, 1]);
  });
});

test("POST /api/send/batch pre-deducts the whole batch and refunds per-item failures", async () => {
  const { env, aliceId } = await setupSending({ SENDFLARE_API_KEY: "example.com=sf_key" });
  await setSetting(env, "max_send_per_minute_per_user", 5);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch(sendflareFetch, async (calls) => {
    const data = await apiOk<BatchResult>(alice, "POST", "/api/send/batch", {
      items: [item("one"), item("fail-one"), item("two"), item("three")],
    });
    assert.deepEqual(data.results.map((entry) => entry.success), [true, false, true, true]);
    assert.equal(calls.length, 4);
    assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM sent_emails WHERE user_id = ?", aliceId), 3);
    const row = await readCounter(env, `send:${aliceId}`);
    assert.ok(row);
    assert.deepEqual([row.minute_count, row.day_count], [3, 3]);

    // 剩余 2 封：整批 3 封放不下时不调用渠道；2 封刚好；之后 1 封也放不下。
    const tooBig = await apiRequest(alice, "POST", "/api/send/batch", { items: [item("a"), item("b"), item("c")] });
    assertError(tooBig, 429, "RATE_LIMITED");
    assert.equal(calls.length, 4);
    await apiOk<BatchResult>(alice, "POST", "/api/send/batch", { items: [item("d"), item("e")] });
    assert.equal(calls.length, 6);
    assertError(await apiRequest(alice, "POST", "/api/send/batch", { items: [item("f")] }), 429, "RATE_LIMITED");
    assert.equal(calls.length, 6);
    assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM sent_emails WHERE user_id = ?", aliceId), 5);
  });
});

test("admins are not subject to send quotas", async () => {
  const { env, adminId } = await setupSending({ RESEND_API_KEY: "re_key" });
  await setSetting(env, "max_send_per_minute_per_user", 1);
  await setSetting(env, "max_send_per_day_per_user", 1);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  await withGlobalFetch(resendFetch, async (calls) => {
    await apiOk(admin, "POST", "/api/send", adminItem("one"));
    await apiOk(admin, "POST", "/api/send", adminItem("two"));
    const batch = await apiOk<BatchResult>(admin, "POST", "/api/send/batch", {
      items: [adminItem("b1"), adminItem("b2"), adminItem("b3")],
    });
    assert.deepEqual(batch.results.map((entry) => entry.success), [true, true, true]);
    // 单发 2 次 + Resend 批量接口 1 次。
    assert.equal(calls.length, 3);
    assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM usage_counters WHERE scope = ?", `send:${adminId}`), 0);
  });
});

test("deleting sent records does not restore quota", async () => {
  const { env, aliceId } = await setupSending({ RESEND_API_KEY: "re_key" });
  await setSetting(env, "max_send_per_minute_per_user", 2);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch(resendFetch, async (calls) => {
    const first = await apiOk<{ sent: { id: number } }>(alice, "POST", "/api/send", item("one"));
    await apiOk(alice, "POST", "/api/send", item("two"));
    await apiOk<{ deleted: boolean }>(alice, "DELETE", `/api/sent/${first.sent.id}`);
    assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM sent_emails WHERE user_id = ?", aliceId), 1);
    assertError(await apiRequest(alice, "POST", "/api/send", item("three")), 429, "RATE_LIMITED");
    assert.equal(calls.length, 2);
    const row = await readCounter(env, `send:${aliceId}`);
    assert.ok(row);
    assert.equal(row.minute_count, 2);
  });
});

test("send quota is consumed only after sender validation passes", async () => {
  const { env, aliceId } = await setupSending({ RESEND_API_KEY: "re_key" });
  await setSetting(env, "max_send_per_minute_per_user", 1);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch(resendFetch, async (calls) => {
    // 他人邮箱与不存在的邮箱统一按 404 处理（getMailboxAccess 的约定），此时不能预扣额度。
    for (const from of ["bob@example.com", "none@example.com"]) {
      assertError(await apiRequest(alice, "POST", "/api/send", { ...item("x"), from }), 404, "NOT_FOUND");
      assertError(
        await apiRequest(alice, "POST", "/api/send/batch", { items: [{ ...item("y"), from }] }),
        404, "NOT_FOUND",
      );
    }
    assert.equal(await readCounter(env, `send:${aliceId}`), null);
    assert.equal(calls.length, 0);

    await apiOk(alice, "POST", "/api/send", item("ok"));
    assertError(await apiRequest(alice, "POST", "/api/send", item("again")), 429, "RATE_LIMITED");
  });
});

test("POST /api/send/batch keeps going when one sent record fails to persist", async () => {
  const { env, aliceId } = await setupSending({ SENDFLARE_API_KEY: "example.com=sf_key" });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await env.TEMP_MAIL_DB.exec(
    "CREATE TRIGGER fail_sent_persist BEFORE INSERT ON sent_emails WHEN NEW.subject = 'persist-fail' " +
      "BEGIN SELECT RAISE(ABORT, 'persist boom'); END;",
  );
  await withGlobalFetch(sendflareFetch, async (calls) => {
    const data = await apiOk<BatchResult>(alice, "POST", "/api/send/batch", {
      items: [item("one"), item("fail-one"), item("persist-fail"), item("two")],
    });
    assert.deepEqual(data.results.map((entry) => entry.success), [true, false, true, true]);
    assert.equal(calls.length, 4);
    assert.equal(data.results[1].error, "sendflare failure");
    // 渠道已受理但写库失败：记为已发出、带渠道消息 ID、没有发件记录。
    const unpersisted = data.results[2];
    assert.equal(unpersisted.providerMessageId, "sf-persist-fail");
    assert.equal("sent" in unpersisted, false);
    assert.equal(unpersisted.error, "邮件已发出，但发件记录写入失败");
    assert.ok(data.results[0].sent && data.results[3].sent);
    assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM sent_emails WHERE user_id = ?", aliceId), 2);
    // 预扣 4 封，只退渠道未受理的 1 封；写库失败的那封确实发出了，不退。
    const row = await readCounter(env, `send:${aliceId}`);
    assert.ok(row);
    assert.deepEqual([row.minute_count, row.day_count], [3, 3]);
  });
});

test("POST /api/send returns 503 instead of skipping quotas when usage_counters is missing", async () => {
  const { env } = await setupSending({ RESEND_API_KEY: "re_key" });
  await env.TEMP_MAIL_DB.exec("DROP TABLE usage_counters");
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  await withGlobalFetch(resendFetch, async (calls) => {
    const single = await apiRequest(alice, "POST", "/api/send", item("one"));
    const batch = await apiRequest(alice, "POST", "/api/send/batch", { items: [item("two")] });
    for (const response of [single, batch]) {
      assert.deepEqual([response.status, response.body], [503, {
        ok: false,
        error: { code: "INTERNAL_ERROR", message: "发信配额未启用，请先重新执行 d1-init.sql" },
      }]);
    }
    assert.equal(calls.length, 0);

    // 管理员不经过发信配额，单发与批量都照常发信。
    await apiOk(admin, "POST", "/api/send", adminItem("one"));
    const adminBatch = await apiOk<BatchResult>(admin, "POST", "/api/send/batch", {
      items: [adminItem("b1"), adminItem("b2")],
    });
    assert.deepEqual(adminBatch.results.map((entry) => entry.success), [true, true]);
    // 单发 1 次 + Resend 批量接口 1 次。
    assert.equal(calls.length, 2);
  });
});
