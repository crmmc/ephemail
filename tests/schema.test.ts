import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_SETTINGS,
  SettingsValidationError,
  getSettings,
  updateSettings,
} from "../worker/lib/settings.ts";
import { applyInitSql, createTestD1, type TestD1 } from "./harness/d1.ts";

const EXPECTED_TABLES = [
  "api_keys",
  "mailboxes",
  "messages",
  "sent_emails",
  "settings",
  "usage_counters",
  "user_mailboxes",
  "users",
];

const EXPECTED_INDEXES = [
  "idx_messages_mailbox_id",
  "idx_messages_mailbox_received_at",
  "idx_sent_emails_mailbox_id",
  "idx_sent_emails_provider_message",
  "idx_user_mailboxes_user_pinned",
  "idx_users_single_admin",
];

async function insertUser(db: TestD1, username: string, role: "admin" | "user" = "user"): Promise<number> {
  const isAdmin = role === "admin";
  const result = await db
    .prepare("INSERT INTO users (username, password_hash, role, can_send, mailbox_limit) VALUES (?, ?, ?, ?, ?)")
    .bind(username, "hash", role, isAdmin ? 1 : 0, isAdmin ? 9999 : 10)
    .run();
  return result.meta.last_row_id;
}

async function insertMailbox(db: TestD1, address: string, viewWindowHours: number | null = null): Promise<number> {
  const at = address.indexOf("@");
  const result = await db
    .prepare("INSERT INTO mailboxes (address, local_part, domain, view_window_hours) VALUES (?, ?, ?, ?)")
    .bind(address, address.slice(0, at), address.slice(at + 1), viewWindowHours)
    .run();
  return result.meta.last_row_id;
}

test("d1-init.sql creates eight tables and required indexes", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  const tables = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all<{ name: string }>();
  assert.deepEqual(
    tables.results.map((row) => row.name).filter((name) => !name.startsWith("sqlite_")),
    EXPECTED_TABLES,
  );

  const indexes = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' ORDER BY name")
    .all<{ name: string }>();
  const indexNames = new Set(indexes.results.map((row) => row.name));
  for (const indexName of EXPECTED_INDEXES) {
    assert.ok(indexNames.has(indexName), `missing index ${indexName}`);
  }
  db.close();
});

test("d1-init.sql seeds ten setting defaults and re-running preserves existing values", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  const rows = await db
    .prepare("SELECT key, value FROM settings ORDER BY key")
    .all<{ key: string; value: number }>();
  assert.deepEqual(rows.results, [
    { key: "api_key_rate_limit_per_minute", value: 120 },
    { key: "default_view_window_hours", value: 24 },
    { key: "max_inbound_per_minute", value: 10 },
    { key: "max_inbound_per_minute_global", value: 600 },
    { key: "max_mailboxes", value: 10000 },
    { key: "max_message_size_kb", value: 1024 },
    { key: "max_messages_per_mailbox", value: 500 },
    { key: "max_send_per_day_per_user", value: 500 },
    { key: "max_send_per_minute_per_user", value: 100 },
    { key: "session_expire_days", value: 7 },
  ]);

  await db.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(12, "max_messages_per_mailbox").run();
  await applyInitSql(db);

  const preserved = await db
    .prepare("SELECT value FROM settings WHERE key = ?")
    .bind("max_messages_per_mailbox")
    .first<number>("value");
  assert.equal(preserved, 12);
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM settings").first<number>("total"), 10);
  db.close();
});

test("schema enforces constraints, uniqueness, and millisecond timestamp defaults", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  await insertUser(db, "admin", "admin");
  await assert.rejects(() => insertUser(db, "admin2", "admin"), /UNIQUE constraint failed/);
  await assert.rejects(() => insertUser(db, "admin"), /UNIQUE constraint failed/);
  await assert.rejects(
    () => db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)").bind("badrole", "hash", "owner").run(),
    /CHECK constraint failed/,
  );

  const admin = await db
    .prepare("SELECT id, can_send, mailbox_limit, auth_version, created_at FROM users WHERE username = ?")
    .bind("admin")
    .first<{ id: number; can_send: number; mailbox_limit: number; auth_version: number; created_at: number }>();
  assert.ok(admin);
  assert.equal(admin.can_send, 1);
  assert.equal(admin.mailbox_limit, 9999);
  assert.equal(admin.auth_version, 0);
  assert.ok(Number.isSafeInteger(admin.created_at) && admin.created_at > 1_000_000_000_000);

  const aliceId = await insertUser(db, "alice");
  assert.deepEqual(
    await db.prepare("SELECT can_send, mailbox_limit FROM users WHERE id = ?").bind(aliceId).first(),
    { can_send: 0, mailbox_limit: 10 },
  );

  await assert.rejects(() => insertMailbox(db, "a@example.com", -1), /CHECK constraint failed/);
  const mailboxId = await insertMailbox(db, "a@example.com");
  await assert.rejects(() => insertMailbox(db, "a@example.com"), /UNIQUE constraint failed/);
  assert.deepEqual(
    await db
      .prepare("SELECT can_login, message_count, unread_count, auth_version, password_hash FROM mailboxes WHERE id = ?")
      .bind(mailboxId)
      .first(),
    { can_login: 0, message_count: 0, unread_count: 0, auth_version: 0, password_hash: null },
  );

  const binding = db.prepare("INSERT INTO user_mailboxes (user_id, mailbox_id) VALUES (?, ?)");
  assert.equal((await binding.bind(aliceId, mailboxId).run()).meta.changes, 1);
  await assert.rejects(() => binding.bind(admin.id, mailboxId).run(), /UNIQUE constraint failed/);
  const freshMailboxId = await insertMailbox(db, "fresh@example.com");
  await assert.rejects(() => binding.bind(9999, freshMailboxId).run(), /FOREIGN KEY constraint failed/);
  await assert.rejects(() => binding.bind(aliceId, 99999).run(), /FOREIGN KEY constraint failed/);

  await assert.rejects(
    () =>
      db
        .prepare("INSERT INTO sent_emails (provider, from_addr, to_addrs, subject) VALUES (?, ?, ?, ?)")
        .bind("unknown", "a@example.com", "b@example.net", "hi")
        .run(),
    /CHECK constraint failed/,
  );
  db.close();
});

test("foreign key cascades clean up mailbox and user relations", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  const userId = await insertUser(db, "alice");
  const mailboxId = await insertMailbox(db, "a@example.com");
  await db.prepare("INSERT INTO user_mailboxes (user_id, mailbox_id) VALUES (?, ?)").bind(userId, mailboxId).run();
  await db
    .prepare("INSERT INTO messages (mailbox_id, sender, subject, r2_object_key) VALUES (?, ?, ?, ?)")
    .bind(mailboxId, "sender@example.net", "hello", "eml/a.eml")
    .run();
  await db
    .prepare("INSERT INTO sent_emails (user_id, mailbox_id, provider, from_addr, to_addrs, subject) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(userId, mailboxId, "sendflare", "a@example.com", "b@example.net", "hi")
    .run();
  await db
    .prepare("INSERT INTO api_keys (user_id, name, key_prefix, key_hash) VALUES (?, ?, ?, ?)")
    .bind(userId, "key", "fm_abcd", "hash-alice")
    .run();

  await db.prepare("DELETE FROM mailboxes WHERE id = ?").bind(mailboxId).run();
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM messages").first<number>("total"), 0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM user_mailboxes").first<number>("total"), 0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM sent_emails").first<number>("total"), 0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM api_keys").first<number>("total"), 1);

  const secondMailboxId = await insertMailbox(db, "b@example.com");
  await db.prepare("INSERT INTO user_mailboxes (user_id, mailbox_id) VALUES (?, ?)").bind(userId, secondMailboxId).run();
  await db
    .prepare("INSERT INTO sent_emails (user_id, mailbox_id, provider, from_addr, to_addrs, subject) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(userId, secondMailboxId, "resend", "b@example.com", "c@example.net", "hello")
    .run();

  await db.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM user_mailboxes").first<number>("total"), 0);
  assert.equal(await db.prepare("SELECT COUNT(*) AS total FROM api_keys").first<number>("total"), 0);
  assert.deepEqual(
    await db.prepare("SELECT user_id, mailbox_id FROM sent_emails WHERE mailbox_id = ?").bind(secondMailboxId).first(),
    { user_id: null, mailbox_id: secondMailboxId },
  );
  db.close();
});

test("getSettings returns defaults and falls back when rows are missing", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  assert.deepEqual(await getSettings(db), DEFAULT_SETTINGS);
  assert.deepEqual(DEFAULT_SETTINGS, {
    maxMessagesPerMailbox: 500,
    maxMessageSizeKb: 1024,
    maxInboundPerMinute: 10,
    apiKeyRateLimitPerMinute: 120,
    defaultViewWindowHours: 24,
    sessionExpireDays: 7,
    maxMailboxes: 10000,
    maxInboundPerMinuteGlobal: 600,
    maxSendPerMinutePerUser: 100,
    maxSendPerDayPerUser: 500,
  });

  await db
    .prepare("DELETE FROM settings WHERE key IN (?, ?)")
    .bind("max_message_size_kb", "session_expire_days")
    .run();
  assert.deepEqual(await getSettings(db), DEFAULT_SETTINGS);

  await db.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(2, "max_messages_per_mailbox").run();
  await db.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(0, "default_view_window_hours").run();
  const settings = await getSettings(db);
  assert.equal(settings.maxMessagesPerMailbox, 2);
  assert.equal(settings.defaultViewWindowHours, 0);
  assert.equal(settings.maxMessageSizeKb, 1024);
  db.close();
});

test("updateSettings validates, persists partial updates, and merges the result", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  const updated = await updateSettings(db, { maxMessagesPerMailbox: 2, defaultViewWindowHours: 0 });
  assert.deepEqual(updated, { ...DEFAULT_SETTINGS, maxMessagesPerMailbox: 2, defaultViewWindowHours: 0 });
  assert.deepEqual(await getSettings(db), updated);

  const rows = await db
    .prepare("SELECT key, value, updated_at FROM settings WHERE key IN (?, ?) ORDER BY key")
    .bind("default_view_window_hours", "max_messages_per_mailbox")
    .all<{ key: string; value: number; updated_at: number }>();
  assert.deepEqual(
    rows.results.map((row) => ({ key: row.key, value: row.value })),
    [
      { key: "default_view_window_hours", value: 0 },
      { key: "max_messages_per_mailbox", value: 2 },
    ],
  );
  for (const row of rows.results) {
    assert.ok(Number.isSafeInteger(row.updated_at) && row.updated_at > 1_000_000_000_000);
  }

  const second = await updateSettings(db, { sessionExpireDays: 14 });
  assert.equal(second.sessionExpireDays, 14);
  assert.equal(second.maxMessagesPerMailbox, 2);
  assert.equal(second.defaultViewWindowHours, 0);
  assert.deepEqual(await updateSettings(db, {}), second);

  await updateSettings(db, { maxMessagesPerMailbox: 500 });
  const reset = await getSettings(db);
  assert.equal(reset.maxMessagesPerMailbox, 500);
  assert.equal(reset.sessionExpireDays, 14);
  db.close();
});

test("updateSettings rejects invalid patches without writing anything", async () => {
  const db = createTestD1();
  await applyInitSql(db);

  const invalidInputs: unknown[] = [
    null,
    [],
    "settings",
    42,
    { unknownSetting: 1 },
    { maxMessagesPerMailbox: 0 },
    { maxMessagesPerMailbox: -5 },
    { maxMessagesPerMailbox: 2, sessionExpireDays: 0 },
    { maxMessageSizeKb: 1.5 },
    { maxInboundPerMinute: "10" },
    { apiKeyRateLimitPerMinute: Number.NaN },
    { defaultViewWindowHours: -1 },
    { sessionExpireDays: null },
  ];

  for (const input of invalidInputs) {
    await assert.rejects(
      () => updateSettings(db, input),
      (error: unknown) => {
        assert.ok(error instanceof SettingsValidationError);
        assert.equal(error.code, "VALIDATION_ERROR");
        assert.equal(error.status, 400);
        assert.ok(error.message.length > 0);
        return true;
      },
    );
  }

  assert.deepEqual(await getSettings(db), DEFAULT_SETTINGS);
  db.close();
});
