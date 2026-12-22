import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256Hex } from "../worker/lib/crypto.ts";
import { SESSION_COOKIE_NAME, createTestApp, jsonRequest, loginAs } from "./harness/app.ts";
import {
  TEST_MAILBOX_PASSWORD, TEST_PASSWORD, apiOk, apiRequest, assertError, dbFirst, dbValue, seedMailbox, seedUser, setupMailboxEnv,
} from "./harness/mailboxes.ts";

interface SettingsView {
  maxMessagesPerMailbox: number; maxMessageSizeKb: number; maxInboundPerMinute: number;
  apiKeyRateLimitPerMinute: number; defaultViewWindowHours: number; sessionExpireDays: number;
  maxMailboxes: number; maxInboundPerMinuteGlobal: number; maxSendPerMinutePerUser: number; maxSendPerDayPerUser: number;
}
interface ApiKeyItem { id: number; name: string; prefix: string; ownerUsername: string; createdAt: number; lastUsedAt: number | null; }
interface CreatedApiKey { id: number; name: string; prefix: string; key: string; createdAt: number; }

const DEFAULT_SETTINGS: SettingsView = {
  maxMessagesPerMailbox: 500, maxMessageSizeKb: 1024, maxInboundPerMinute: 10,
  apiKeyRateLimitPerMinute: 120, defaultViewWindowHours: 24, sessionExpireDays: 7,
  maxMailboxes: 10000, maxInboundPerMinuteGlobal: 600, maxSendPerMinutePerUser: 100, maxSendPerDayPerUser: 500,
};

async function setupEnvWithRoles() {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  await seedMailbox(env, "m1@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  return { env, adminId, aliceId };
}

function sessionCookie(headers: Headers): string {
  const cookie = headers.getSetCookie().find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.ok(cookie, "session cookie missing");
  return cookie;
}

test("settings endpoints are admin-only", async () => {
  const { env } = await setupEnvWithRoles();
  const anon = createTestApp(env);
  assertError(await apiRequest(anon, "GET", "/api/settings"), 401, "UNAUTHORIZED");
  assertError(await apiRequest(anon, "PATCH", "/api/settings", { maxMessagesPerMailbox: 10 }), 401, "UNAUTHORIZED");
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const mailbox = await loginAs(env, "m1@example.com", TEST_MAILBOX_PASSWORD);
  for (const app of [alice, mailbox]) {
    assertError(await apiRequest(app, "GET", "/api/settings"), 403, "FORBIDDEN");
    assertError(await apiRequest(app, "PATCH", "/api/settings", { maxMessagesPerMailbox: 10 }), 403, "FORBIDDEN");
  }
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  assert.equal((await apiRequest(admin, "GET", "/api/settings")).status, 200);
});

test("GET /api/settings returns the ten default values", async () => {
  const { env } = await setupEnvWithRoles();
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  assert.deepEqual(await apiOk<SettingsView>(admin, "GET", "/api/settings"), DEFAULT_SETTINGS);
});

test("PATCH /api/settings persists partial updates and rejects invalid values", async () => {
  const { env } = await setupEnvWithRoles();
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const replaced = await apiOk<SettingsView>(admin, "PATCH", "/api/settings", {
    maxMessagesPerMailbox: 2, maxMessageSizeKb: 512, maxInboundPerMinute: 5,
    apiKeyRateLimitPerMinute: 30, defaultViewWindowHours: 0, sessionExpireDays: 14,
    maxMailboxes: 20, maxInboundPerMinuteGlobal: 30, maxSendPerMinutePerUser: 3, maxSendPerDayPerUser: 7,
  });
  assert.deepEqual(replaced, {
    maxMessagesPerMailbox: 2, maxMessageSizeKb: 512, maxInboundPerMinute: 5,
    apiKeyRateLimitPerMinute: 30, defaultViewWindowHours: 0, sessionExpireDays: 14,
    maxMailboxes: 20, maxInboundPerMinuteGlobal: 30, maxSendPerMinutePerUser: 3, maxSendPerDayPerUser: 7,
  });
  assert.deepEqual(await apiOk<SettingsView>(admin, "GET", "/api/settings"), replaced);
  const partial = await apiOk<SettingsView>(admin, "PATCH", "/api/settings", { maxMessagesPerMailbox: 3 });
  assert.deepEqual(partial, { ...replaced, maxMessagesPerMailbox: 3 });
  const stored = await dbFirst<{ value: number; updated_at: number }>(
    env, "SELECT value, updated_at FROM settings WHERE key = ?", "max_messages_per_mailbox",
  );
  assert.ok(stored);
  assert.equal(stored.value, 3);
  assert.ok(Number.isSafeInteger(stored.updated_at) && stored.updated_at > 1_000_000_000_000);

  for (const body of [
    { unknownKey: 1 }, { maxMessagesPerMailbox: 0 }, { maxMessageSizeKb: -1 }, { maxInboundPerMinute: 1.5 },
    { apiKeyRateLimitPerMinute: "120" }, { defaultViewWindowHours: -1 }, { sessionExpireDays: null },
    { maxMessagesPerMailbox: Number.MAX_SAFE_INTEGER + 1 }, { maxMailboxes: 0 }, { maxSendPerDayPerUser: 0 },
    [1, 2], "not-an-object",
  ]) {
    assertError(await apiRequest(admin, "PATCH", "/api/settings", body), 400, "VALIDATION_ERROR");
  }
  const malformed = await jsonRequest(admin, "/api/settings", { method: "PATCH", body: "{bad", headers: { "content-type": "application/json" } });
  assertError(malformed, 400, "VALIDATION_ERROR");
  assert.deepEqual(await apiOk<SettingsView>(admin, "GET", "/api/settings"), partial);
});

test("settings changes take effect immediately for login expiry and mailbox view window", async () => {
  const { env } = await setupEnvWithRoles();
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  await apiOk<SettingsView>(admin, "PATCH", "/api/settings", { sessionExpireDays: 3, defaultViewWindowHours: 48 });
  const login = (username: string, ip: string) =>
    jsonRequest<Record<string, unknown>>(createTestApp(env), "/api/login", {
      method: "POST", json: { username, password: username === "alice" ? TEST_PASSWORD : TEST_MAILBOX_PASSWORD }, headers: { "cf-connecting-ip": ip },
    });

  const aliceLogin = await login("alice", "198.51.100.211");
  assert.equal(aliceLogin.status, 200);
  assert.ok(sessionCookie(aliceLogin.headers).includes("Max-Age=259200"));
  assert.equal(aliceLogin.body.ok ? (aliceLogin.body.data as Record<string, unknown>).defaultViewWindowHours : null, 48);
  assert.equal((await apiRequest(admin, "GET", "/api/settings")).status, 200);

  const mailboxLogin = await login("m1@example.com", "198.51.100.212");
  assert.equal(mailboxLogin.status, 200);
  assert.ok(sessionCookie(mailboxLogin.headers).includes("Max-Age=259200"));
  assert.deepEqual(mailboxLogin.body.ok ? mailboxLogin.body.data : null, {
    role: "mailbox", username: "m1@example.com",
    mailbox: { address: "m1@example.com", effectiveViewWindowHours: 48, passwordIsDefault: false },
    defaultViewWindowHours: 48,
  });

  await apiOk<SettingsView>(admin, "PATCH", "/api/settings", { defaultViewWindowHours: 0 });
  const unlimited = await login("m1@example.com", "198.51.100.213");
  assert.deepEqual(unlimited.body.ok ? unlimited.body.data : null, {
    role: "mailbox", username: "m1@example.com",
    mailbox: { address: "m1@example.com", effectiveViewWindowHours: 0, passwordIsDefault: false },
    defaultViewWindowHours: 0,
  });
});

test("API key endpoints reject anonymous and mailbox sessions", async () => {
  const { env } = await setupEnvWithRoles();
  const endpoints: Array<[string, string, unknown?]> = [
    ["GET", "/api/api-keys"], ["POST", "/api/api-keys", { name: "blocked" }], ["DELETE", "/api/api-keys/1"],
  ];
  const anon = createTestApp(env);
  for (const [method, path, json] of endpoints) {
    assertError(await apiRequest(anon, method, path, json), 401, "UNAUTHORIZED");
  }
  const mailbox = await loginAs(env, "m1@example.com", TEST_MAILBOX_PASSWORD);
  for (const [method, path, json] of endpoints) {
    assertError(await apiRequest(mailbox, method, path, json), 403, "FORBIDDEN");
  }
});

test("POST /api/api-keys returns the full key once and stores only hash and prefix", async () => {
  const { env, aliceId } = await setupEnvWithRoles();
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const created = await apiOk<CreatedApiKey>(alice, "POST", "/api/api-keys", { name: "  CI Key  " });
  assert.deepEqual(Object.keys(created).sort(), ["createdAt", "id", "key", "name", "prefix"]);
  assert.equal(created.name, "CI Key");
  assert.match(created.key, /^fm_[0-9A-Za-z]{32}$/);
  assert.equal(created.key.length, 35);
  assert.equal(created.prefix, created.key.slice(0, 7));
  assert.ok(Number.isSafeInteger(created.createdAt) && created.createdAt > 1_000_000_000_000);

  const row = await dbFirst<{ user_id: number; name: string; key_prefix: string; key_hash: string; created_at: number; last_used_at: number | null }>(
    env, "SELECT user_id, name, key_prefix, key_hash, created_at, last_used_at FROM api_keys WHERE id = ?", created.id,
  );
  assert.ok(row);
  assert.equal(row.user_id, aliceId);
  assert.equal(row.name, "CI Key");
  assert.equal(row.key_prefix, created.prefix);
  assert.equal(row.key_hash, await sha256Hex(created.key));
  assert.notEqual(row.key_hash, created.key);
  assert.deepEqual([row.created_at, row.last_used_at], [created.createdAt, null]);

  const second = await apiOk<CreatedApiKey>(alice, "POST", "/api/api-keys", { name: "CI Key" });
  assert.deepEqual([second.id === created.id, second.key === created.key, second.prefix === second.key.slice(0, 7)], [false, false, true]);
  for (const body of [{}, { name: "" }, { name: "   " }, { name: 123 }, { name: "x", extra: true }, { name: "a".repeat(101) }, "not-an-object"]) {
    assertError(await apiRequest(alice, "POST", "/api/api-keys", body), 400, "VALIDATION_ERROR");
  }
});

test("GET /api/api-keys scopes users to their own keys and shows all keys to admin", async () => {
  const { env } = await setupEnvWithRoles();
  await seedUser(env, "bob");
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const aliceKey = await apiOk<CreatedApiKey>(alice, "POST", "/api/api-keys", { name: "alice-key" });
  const bobKey = await apiOk<CreatedApiKey>(bob, "POST", "/api/api-keys", { name: "bob-key" });
  const adminKey = await apiOk<CreatedApiKey>(admin, "POST", "/api/api-keys", { name: "admin-key" });

  const aliceList = await apiRequest(alice, "GET", "/api/api-keys");
  assert.equal(aliceList.status, 200);
  const aliceItems = aliceList.body.ok ? (aliceList.body.data as { items: ApiKeyItem[] }).items : [];
  assert.deepEqual(aliceItems, [{
    id: aliceKey.id, name: "alice-key", prefix: aliceKey.prefix, ownerUsername: "alice", createdAt: aliceKey.createdAt, lastUsedAt: null,
  }]);
  assert.deepEqual(Object.keys(aliceItems[0]).sort(), ["createdAt", "id", "lastUsedAt", "name", "ownerUsername", "prefix"]);
  assert.equal(JSON.stringify(aliceList.body).includes(aliceKey.key), false);
  assert.equal(JSON.stringify(aliceList.body).includes("key_hash"), false);
  const bobItems = await apiOk<{ items: ApiKeyItem[] }>(bob, "GET", "/api/api-keys");
  assert.deepEqual(bobItems.items.map((item) => [item.name, item.ownerUsername]), [["bob-key", "bob"]]);

  const usedAt = Date.now();
  await env.TEMP_MAIL_DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(usedAt, aliceKey.id).run();
  assert.equal((await apiOk<{ items: ApiKeyItem[] }>(alice, "GET", "/api/api-keys")).items[0].lastUsedAt, usedAt);

  const adminList = await apiRequest(admin, "GET", "/api/api-keys");
  assert.equal(adminList.status, 200);
  const adminItems = adminList.body.ok ? (adminList.body.data as { items: ApiKeyItem[] }).items : [];
  assert.deepEqual(adminItems.map((item) => [item.name, item.ownerUsername, item.prefix]), [
    ["admin-key", "admin", adminKey.prefix], ["bob-key", "bob", bobKey.prefix], ["alice-key", "alice", aliceKey.prefix],
  ]);
  for (const fullKey of [aliceKey.key, bobKey.key, adminKey.key]) {
    assert.equal(JSON.stringify(adminList.body).includes(fullKey), false);
  }
});

test("DELETE /api/api-keys/:id lets owners and admins revoke keys and rejects other users", async () => {
  const { env } = await setupEnvWithRoles();
  await seedUser(env, "bob");
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const aliceKey = await apiOk<CreatedApiKey>(alice, "POST", "/api/api-keys", { name: "alice-key" });
  const bobKey = await apiOk<CreatedApiKey>(bob, "POST", "/api/api-keys", { name: "bob-key" });

  assertError(await apiRequest(bob, "DELETE", `/api/api-keys/${aliceKey.id}`), 403, "FORBIDDEN");
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM api_keys WHERE id = ?", aliceKey.id), 1);
  assert.deepEqual(await apiOk<{ deleted: boolean }>(alice, "DELETE", `/api/api-keys/${aliceKey.id}`), { deleted: true });
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM api_keys WHERE id = ?", aliceKey.id), 0);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM api_keys WHERE key_hash = ?", await sha256Hex(aliceKey.key)), 0);
  assert.deepEqual(await apiOk<{ items: ApiKeyItem[] }>(alice, "GET", "/api/api-keys"), { items: [] });

  assert.deepEqual(await apiOk<{ deleted: boolean }>(admin, "DELETE", `/api/api-keys/${bobKey.id}`), { deleted: true });
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM api_keys WHERE id = ?", bobKey.id), 0);
  assertError(await apiRequest(admin, "DELETE", "/api/api-keys/9999"), 404, "NOT_FOUND");
  assertError(await apiRequest(admin, "DELETE", "/api/api-keys/abc"), 400, "VALIDATION_ERROR");
  assertError(await apiRequest(admin, "DELETE", "/api/api-keys/0"), 400, "VALIDATION_ERROR");
});
