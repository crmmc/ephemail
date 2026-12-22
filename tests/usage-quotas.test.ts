import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../worker/index.ts";
import { ApiError } from "../worker/lib/errors.ts";
import { consumeSendQuota, consumeUsage, isMinuteUsageExhausted, refundUsage, type ConsumeUsageOptions, type UsageDb } from "../worker/lib/usage.ts";
import type { TestEnv } from "./harness/app.ts";
import { applyInitSql, createTestD1, type TestD1 } from "./harness/d1.ts";
import { buildRawEml, createFakeEmailMessage, type FakeEmailMessage, type FakeEmailMessageOptions } from "./harness/mail.ts";
import { dbFirst, dbValue, seedMailbox, setupMailboxEnv } from "./harness/mailboxes.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
// 固定时间，落在某个分钟与日的中间，便于构造「上一窗口」的计数行。
const NOW = 1_800_000_012_345;
const MINUTE = Math.floor(NOW / MINUTE_MS) * MINUTE_MS;
const DAY = Math.floor(NOW / DAY_MS) * DAY_MS;

interface CounterRow {
  minute_start: number;
  minute_count: number;
  day_start: number;
  day_count: number;
}

function consume(db: TestD1, overrides: Partial<ConsumeUsageOptions> = {}) {
  return consumeUsage(db, { scope: "send:1", amount: 1, now: NOW, minuteLimit: 3, dayLimit: 5, label: "发信", ...overrides });
}

async function seedCounter(db: TestD1, scope: string, minuteStart: number, minuteCount: number, dayStart: number, dayCount: number): Promise<void> {
  await db
    .prepare("INSERT INTO usage_counters (scope, minute_start, minute_count, day_start, day_count) VALUES (?, ?, ?, ?, ?)")
    .bind(scope, minuteStart, minuteCount, dayStart, dayCount)
    .run();
}

function readCounter(db: TestD1, scope: string): Promise<CounterRow | null> {
  return db
    .prepare("SELECT minute_start, minute_count, day_start, day_count FROM usage_counters WHERE scope = ?")
    .bind(scope)
    .first<CounterRow>();
}

test("consumeUsage counts within limits and rejects once the minute window is exhausted", async () => {
  const db = createTestD1();
  await applyInitSql(db);
  for (let index = 0; index < 3; index += 1) {
    assert.deepEqual(await consume(db), { allowed: true, retryAfterSeconds: 0, message: "" });
  }
  const blocked = await consume(db);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, Math.ceil((MINUTE + MINUTE_MS - NOW) / 1000));
  assert.match(blocked.message, /过于频繁/);
  assert.deepEqual(await readCounter(db, "send:1"), { minute_start: MINUTE, minute_count: 3, day_start: DAY, day_count: 3 });
  db.close();
});

test("consumeUsage resets both windows after they roll over", async () => {
  const db = createTestD1();
  await applyInitSql(db);
  await seedCounter(db, "send:1", MINUTE - MINUTE_MS, 3, DAY - DAY_MS, 5);
  assert.equal((await consume(db, { amount: 2 })).allowed, true);
  assert.deepEqual(await readCounter(db, "send:1"), { minute_start: MINUTE, minute_count: 2, day_start: DAY, day_count: 2 });
  db.close();
});

test("consumeUsage enforces both windows and reports the one that is exhausted", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  await seedCounter(db, "day-full", MINUTE, 0, DAY, 5);
  const dayBlocked = await consume(db, { scope: "day-full" });
  assert.equal(dayBlocked.allowed, false);
  assert.equal(dayBlocked.retryAfterSeconds, Math.ceil((DAY + DAY_MS - NOW) / 1000));
  assert.equal(dayBlocked.message, "今日发信额度已用完");
  assert.deepEqual(await readCounter(db, "day-full"), { minute_start: MINUTE, minute_count: 0, day_start: DAY, day_count: 5 });

  await seedCounter(db, "minute-full", MINUTE, 3, DAY, 0);
  const minuteBlocked = await consume(db, { scope: "minute-full" });
  assert.equal(minuteBlocked.allowed, false);
  assert.equal(minuteBlocked.retryAfterSeconds, Math.ceil((MINUTE + MINUTE_MS - NOW) / 1000));
  assert.equal(minuteBlocked.message, "发信过于频繁，请稍后再试");

  // 两个窗口都满：要等较晚恢复的日窗口，重试才能通过。
  await seedCounter(db, "both-full", MINUTE, 3, DAY, 5);
  const both = await consume(db, { scope: "both-full" });
  assert.equal(both.allowed, false);
  assert.equal(both.retryAfterSeconds, Math.ceil((DAY + DAY_MS - NOW) / 1000));
  db.close();
});

test("consumeUsage pre-deducts batch amounts and rejects a batch that would exceed a limit", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  // 行不存在时 INSERT 不受 WHERE 约束，所以单次用量超过任一上限要先拒绝，且不写行。
  assert.equal((await consume(db, { scope: "batch", amount: 6, minuteLimit: 5 })).allowed, false);
  assert.equal((await consume(db, { scope: "batch", amount: 6, minuteLimit: 10, dayLimit: 5 })).allowed, false);
  assert.equal(await readCounter(db, "batch"), null);

  assert.equal((await consume(db, { scope: "batch", amount: 3, minuteLimit: 5 })).allowed, true);
  const tooBig = await consume(db, { scope: "batch", amount: 3, minuteLimit: 5 });
  assert.equal(tooBig.allowed, false);
  assert.deepEqual(await readCounter(db, "batch"), { minute_start: MINUTE, minute_count: 3, day_start: DAY, day_count: 3 });
  assert.equal((await consume(db, { scope: "batch", amount: 2, minuteLimit: 5 })).allowed, true);
  assert.deepEqual(await readCounter(db, "batch"), { minute_start: MINUTE, minute_count: 5, day_start: DAY, day_count: 5 });
  db.close();
});

test("consumeUsage ignores the day window when no day limit is given", async () => {
  const db = createTestD1();
  await applyInitSql(db);
  for (let index = 0; index < 3; index += 1) {
    assert.equal((await consume(db, { scope: "inbound", dayLimit: undefined, minuteLimit: 3 })).allowed, true);
  }
  assert.equal((await consume(db, { scope: "inbound", dayLimit: undefined, minuteLimit: 3 })).allowed, false);
  assert.deepEqual(await readCounter(db, "inbound"), { minute_start: MINUTE, minute_count: 3, day_start: 0, day_count: 0 });

  // 历史行里日计数很高也不影响只用分钟窗口的 scope。
  await seedCounter(db, "inbound-legacy", MINUTE, 0, DAY, 999);
  assert.equal((await consume(db, { scope: "inbound-legacy", dayLimit: undefined, minuteLimit: 3 })).allowed, true);
  assert.deepEqual(await readCounter(db, "inbound-legacy"), { minute_start: MINUTE, minute_count: 1, day_start: 0, day_count: 0 });
  db.close();
});

test("refundUsage returns failed amounts without going below zero", async () => {
  const db = createTestD1();
  await applyInitSql(db);
  await seedCounter(db, "send:1", MINUTE, 3, DAY, 3);
  await refundUsage(db, "send:1", 1);
  assert.deepEqual(await readCounter(db, "send:1"), { minute_start: MINUTE, minute_count: 2, day_start: DAY, day_count: 2 });
  await refundUsage(db, "send:1", 5);
  assert.deepEqual(await readCounter(db, "send:1"), { minute_start: MINUTE, minute_count: 0, day_start: DAY, day_count: 0 });
  await refundUsage(db, "missing", 1);
  assert.equal(await readCounter(db, "missing"), null);
  db.close();
});

const emailHandler = worker.email as unknown as (message: FakeEmailMessage, env: TestEnv) => Promise<void>;

async function deliver(env: TestEnv, options: FakeEmailMessageOptions): Promise<FakeEmailMessage> {
  const message = createFakeEmailMessage(options);
  await emailHandler(message, env);
  return message;
}

async function setSetting(env: TestEnv, key: string, value: number): Promise<void> {
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(value, key).run();
}

test("isMinuteUsageExhausted only reports an exhausted current window", async () => {
  const db = createTestD1();
  await applyInitSql(db);
  assert.equal(await isMinuteUsageExhausted(db, "inbound", NOW, 3), false);

  for (let index = 0; index < 3; index += 1) await consume(db, { scope: "inbound" });
  assert.equal(await isMinuteUsageExhausted(db, "inbound", NOW, 3), true);
  assert.equal(await isMinuteUsageExhausted(db, "inbound", NOW, 4), false);
  // 窗口切换后不再视为用满。
  assert.equal(await isMinuteUsageExhausted(db, "inbound", NOW + MINUTE_MS, 3), false);
  db.close();
});

test("counters throw when usage_counters is missing while inbound mail is stored and sending is refused", async () => {
  // 升级后漏跑 d1-init.sql：计数函数抛出数据库原始错误，由调用方决定降级（收信）还是拒绝（发信）。
  const db = createTestD1();
  await applyInitSql(db);
  await db.exec("DROP TABLE usage_counters");
  await assert.rejects(consume(db), /no such table/i);
  await assert.rejects(isMinuteUsageExhausted(db, "send:1", NOW, 1), /no such table/i);
  await assert.rejects(refundUsage(db, "send:1", 1), /no such table/i);
  db.close();

  // 收信照常入库，拒收会让邮件既不入库也不重试。
  const env = await setupMailboxEnv();
  await env.TEMP_MAIL_DB.exec("DROP TABLE usage_counters");
  const stored = await deliver(env, { raw: buildRawEml({ to: "a@example.com" }) });
  assert.deepEqual(stored.rejectedReasons, []);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM messages"), 1);

  // 发信在调用渠道之前预扣，缺表时拒绝请求而不是放行。
  const alice = { role: "user" as const, userId: 1, username: "alice", canSend: true, mailboxLimit: 10, authVersion: 0 };
  await assert.rejects(
    consumeSendQuota(env.TEMP_MAIL_DB, alice, 1),
    (error: unknown) =>
      error instanceof ApiError && error.status === 503 && error.code === "INTERNAL_ERROR" &&
      error.message === "发信配额未启用，请先重新执行 d1-init.sql",
  );
});

test("usage counting does not swallow unrelated database errors", async () => {
  const failure = new Error("D1_ERROR: network timeout");
  const broken: UsageDb = { prepare: () => { throw failure; } };
  const options: ConsumeUsageOptions = { scope: "send:1", amount: 1, now: NOW, minuteLimit: 3, label: "发信" };
  await assert.rejects(consumeUsage(broken, options), (error: unknown) => error === failure);
  await assert.rejects(isMinuteUsageExhausted(broken, "send:1", NOW, 3), (error: unknown) => error === failure);
});

test("mailbox limit check does not carry counts from a previous database", async () => {
  const first = await setupMailboxEnv();
  await seedMailbox(first, "a@example.com");
  await seedMailbox(first, "b@example.com");
  await setSetting(first, "max_mailboxes", 2);
  const rejected = await deliver(first, { raw: buildRawEml({ to: "new@example.com" }) });
  assert.deepEqual(rejected.rejectedReasons, ["Mailbox limit reached"]);

  // 新建数据库时夹具会清空模块级缓存，不会带着上一个库的计数。
  const second = await setupMailboxEnv();
  await setSetting(second, "max_mailboxes", 2);
  const created = await deliver(second, { raw: buildRawEml({ to: "new@example.com" }) });
  assert.deepEqual(created.rejectedReasons, []);
});

test("inbound mail to a new address is rejected without creating a mailbox once max_mailboxes is reached", async () => {
  const env = await setupMailboxEnv();
  await seedMailbox(env, "a@example.com");
  await seedMailbox(env, "b@example.com");
  await setSetting(env, "max_mailboxes", 2);

  const rejected = await deliver(env, { raw: buildRawEml({ to: "new@example.com" }) });
  assert.deepEqual(rejected.rejectedReasons, ["Mailbox limit reached"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes"), 2);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM messages"), 0);
  assert.deepEqual(env.MAIL_EML.ops, []);

  const existing = await deliver(env, { raw: buildRawEml({ to: "a@example.com" }) });
  assert.deepEqual(existing.rejectedReasons, []);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM messages"), 1);

  // 调高上限后恢复；新建成功后本地计数加 1，再次达到上限的邮件仍被拒收。
  await setSetting(env, "max_mailboxes", 3);
  const created = await deliver(env, { raw: buildRawEml({ to: "new@example.com" }) });
  assert.deepEqual(created.rejectedReasons, []);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes"), 3);
  const again = await deliver(env, { raw: buildRawEml({ to: "another@example.com" }) });
  assert.deepEqual(again.rejectedReasons, ["Mailbox limit reached"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes"), 3);
});

test("inbound mail is rejected once the global per-minute limit is reached and recovers next minute", async () => {
  const env = await setupMailboxEnv();
  await seedMailbox(env, "rate@example.com");
  await setSetting(env, "max_inbound_per_minute_global", 2);

  for (let index = 0; index < 2; index += 1) {
    const accepted = await deliver(env, { raw: buildRawEml({ to: "rate@example.com" }) });
    assert.deepEqual(accepted.rejectedReasons, []);
  }
  const rejected = await deliver(env, { raw: buildRawEml({ to: "rate@example.com" }) });
  assert.deepEqual(rejected.rejectedReasons, ["Rate limit exceeded"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM messages"), 2);
  assert.equal(env.MAIL_EML.ops.filter((op) => op.op === "put").length, 2);
  assert.equal(await dbValue(env, "SELECT message_count FROM mailboxes WHERE address = ?", "rate@example.com"), 2);
  // 限流生效后寄给新地址的邮件在建箱之前就被拒收，不会留下空邮箱。
  const fresh = await deliver(env, { raw: buildRawEml({ to: "fresh@example.com" }) });
  assert.deepEqual(fresh.rejectedReasons, ["Rate limit exceeded"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes"), 1);

  const row = await dbFirst<CounterRow>(env, "SELECT minute_start, minute_count, day_start, day_count FROM usage_counters WHERE scope = ?", "inbound");
  assert.ok(row);
  assert.deepEqual([row.minute_count, row.day_start, row.day_count], [2, 0, 0]);

  // 把计数行挪到上一分钟，模拟窗口切换：恢复收信并重新计数。
  const now = Date.now();
  await env.TEMP_MAIL_DB.prepare("UPDATE usage_counters SET minute_start = ? WHERE scope = ?")
    .bind(Math.floor(now / MINUTE_MS) * MINUTE_MS - MINUTE_MS, "inbound")
    .run();
  const recovered = await deliver(env, { raw: buildRawEml({ to: "rate@example.com" }) });
  assert.deepEqual(recovered.rejectedReasons, []);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM messages"), 3);
  assert.equal(await dbValue(env, "SELECT minute_count FROM usage_counters WHERE scope = ?", "inbound"), 1);
});

test("inbound mail rejected by per-mailbox limits does not consume the global quota", async () => {
  const env = await setupMailboxEnv();
  const mailboxId = await seedMailbox(env, "full@example.com");
  await env.TEMP_MAIL_DB.prepare("UPDATE mailboxes SET message_count = 10 WHERE id = ?").bind(mailboxId).run();
  await setSetting(env, "max_messages_per_mailbox", 10);
  await setSetting(env, "max_inbound_per_minute_global", 1);

  const full = await deliver(env, { raw: buildRawEml({ to: "full@example.com" }) });
  assert.deepEqual(full.rejectedReasons, ["Mailbox full"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM usage_counters WHERE scope = ?", "inbound"), 0);

  await seedMailbox(env, "ok@example.com");
  const first = await deliver(env, { raw: buildRawEml({ to: "ok@example.com" }) });
  assert.deepEqual(first.rejectedReasons, []);
  const second = await deliver(env, { raw: buildRawEml({ to: "ok@example.com" }) });
  assert.deepEqual(second.rejectedReasons, ["Rate limit exceeded"]);
});
