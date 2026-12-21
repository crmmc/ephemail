import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyPassword } from "../worker/lib/crypto.ts";
import { createTestApp, jsonRequest, loginAs } from "./harness/app.ts";
import {
  TEST_MAILBOX_PASSWORD, TEST_PASSWORD, apiOk, apiRequest, assertError, attemptLogin, dbFirst, dbValue, seedMailbox, seedUser, setupMailboxEnv,
} from "./harness/mailboxes.ts";

interface UserDto { id: number; username: string; role: "admin" | "user"; canSend: boolean; mailboxLimit: number; mailboxCount: number; createdAt: number; }
interface UsersPage { items: UserDto[]; nextCursor: number | null; }
interface AssignResult { results: Array<{ address: string; success: boolean; reason?: string }>; assignedCount: number; }
interface AdminStats { users: number; admins: number; canSendUsers: number; mailboxes: number; }

test("user admin endpoints reject anonymous, regular user, and mailbox sessions", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  await seedMailbox(env, "m1@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const endpoints: Array<[string, string, unknown?]> = [
    ["GET", "/api/users"], ["POST", "/api/users", { username: "newuser", password: "secret-123" }],
    ["PATCH", "/api/users/2", { canSend: true }], ["DELETE", "/api/users/2"],
    ["POST", "/api/users/2/mailboxes", { addresses: ["m1@example.com"] }], ["DELETE", "/api/users/2/mailboxes/1"],
    ["GET", "/api/admin/stats"],
  ];
  const anon = createTestApp(env);
  for (const [method, path, json] of endpoints) {
    assertError(await apiRequest(anon, method, path, json), 401, "UNAUTHORIZED");
  }
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const mailbox = await loginAs(env, "m1@example.com", TEST_MAILBOX_PASSWORD);
  for (const app of [alice, mailbox]) {
    for (const [method, path, json] of endpoints) {
      assertError(await apiRequest(app, method, path, json), 403, "FORBIDDEN");
    }
  }
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  assert.equal((await apiRequest(admin, "GET", "/api/users")).status, 200);
  assert.deepEqual(await apiOk<AdminStats>(admin, "GET", "/api/admin/stats"), { users: 2, admins: 1, canSendUsers: 1, mailboxes: 1 });
});

test("GET /api/users paginates by id cursor, searches usernames, and includes mailbox counts", async () => {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const carolId = await seedUser(env, "carol");
  await seedMailbox(env, "a1@example.com", { ownerId: aliceId });
  await seedMailbox(env, "a2@example.com", { ownerId: aliceId });
  await seedMailbox(env, "b1@example.com", { ownerId: bobId });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);

  const page1 = await apiOk<UsersPage>(admin, "GET", "/api/users?limit=2");
  assert.deepEqual(page1.items.map((item) => item.username), ["carol", "bob"]);
  assert.equal(page1.nextCursor, bobId);
  const carol = page1.items[0];
  assert.deepEqual({ ...carol, id: typeof carol.id, createdAt: typeof carol.createdAt }, {
    id: "number", username: "carol", role: "user", canSend: false, mailboxLimit: 10, mailboxCount: 0, createdAt: "number",
  });
  const page2 = await apiOk<UsersPage>(admin, "GET", `/api/users?limit=2&cursor=${bobId}`);
  assert.deepEqual(page2.items.map((item) => item.username), ["alice", "admin"]);
  assert.deepEqual([page2.nextCursor, page2.items[0].mailboxCount, page2.items[0].id, page2.items[1].id], [null, 2, aliceId, adminId]);
  const adminItem = page2.items[1];
  assert.deepEqual([adminItem.role, adminItem.canSend, adminItem.mailboxLimit], ["admin", true, 9999]);
  const all = await apiOk<UsersPage>(admin, "GET", "/api/users?limit=4");
  assert.deepEqual([all.items.length, all.nextCursor], [4, null]);
  const names = async (query: string) => (await apiOk<UsersPage>(admin, "GET", `/api/users?${query}`)).items.map((item) => item.username);
  assert.deepEqual(await names("query=AL"), ["alice"]);
  assert.deepEqual(await names(`query=car&cursor=${carolId}`), []);
  assert.deepEqual(await names("query=%25"), []);
  for (const query of ["limit=0", "limit=201", "limit=2.5", "cursor=abc", "cursor=0"]) {
    assertError(await apiRequest(admin, "GET", `/api/users?${query}`), 400, "VALIDATION_ERROR");
  }
});

test("POST /api/users creates normal users with defaults and enforces validation and admin-name reservation", async () => {
  const env = await setupMailboxEnv({ ADMIN_NAME: " RootAdmin ", ADMIN_PASSWORD: "env-root-pass-1" });
  const adminApp = createTestApp(env);
  const loginResponse = await jsonRequest(adminApp, "/api/login", {
    method: "POST", json: { username: "rootadmin", password: "env-root-pass-1" }, headers: { "cf-connecting-ip": "198.51.100.201" },
  });
  assert.equal(loginResponse.status, 200);
  const post = (body: unknown) => apiRequest(adminApp, "POST", "/api/users", body);

  const created = await apiOk<{ user: UserDto }>(adminApp, "POST", "/api/users", { username: "  alice ", password: "alice-pass-1" });
  assert.deepEqual({ ...created.user, id: typeof created.user.id, createdAt: typeof created.user.createdAt }, {
    id: "number", username: "alice", role: "user", canSend: false, mailboxLimit: 10, mailboxCount: 0, createdAt: "number",
  });
  const row = await dbFirst<{ role: string; can_send: number; mailbox_limit: number; auth_version: number; password_hash: string }>(
    env, "SELECT role, can_send, mailbox_limit, auth_version, password_hash FROM users WHERE id = ?", created.user.id,
  );
  assert.ok(row);
  assert.deepEqual([row.role, row.can_send, row.mailbox_limit, row.auth_version], ["user", 0, 10, 0]);
  assert.match(row.password_hash, /^pbkdf2:sha256:/);
  assert.equal(await verifyPassword("alice-pass-1", row.password_hash), true);

  const bob = await apiOk<{ user: UserDto }>(adminApp, "POST", "/api/users", { username: "bob", password: "bob-pass-12", mailboxLimit: 4, canSend: true });
  assert.deepEqual([bob.user.username, bob.user.role, bob.user.mailboxLimit, bob.user.canSend], ["bob", "user", 4, true]);
  assertError(await post({ username: "ALICE", password: "another-pass-1" }), 409, "CONFLICT");
  for (const username of ["rootadmin", "ROOTADMIN"]) {
    assertError(await post({ username, password: "another-pass-1" }), 400, "VALIDATION_ERROR");
  }
  env.ADMIN_NAME = "NewRoot";
  assertError(await post({ username: "newroot", password: "another-pass-1" }), 400, "VALIDATION_ERROR");
  assertError(await post({ username: "rootadmin", password: "another-pass-1" }), 400, "VALIDATION_ERROR");

  for (const body of [
    { username: "bad@name", password: "valid-pass-1" }, { username: "carol", password: "short" },
    { username: "", password: "valid-pass-1" }, { username: "carol" },
    { username: "carol", password: "valid-pass-1", mailboxLimit: -1 },
    { username: "carol", password: "valid-pass-1", mailboxLimit: 1.5 },
    { username: "carol", password: "valid-pass-1", canSend: "yes" },
    { username: "carol", password: "valid-pass-1", role: "admin" }, "not-an-object",
  ]) {
    assertError(await post(body), 400, "VALIDATION_ERROR");
  }
  const malformed = await jsonRequest(adminApp, "/api/users", { method: "POST", body: "{bad", headers: { "content-type": "application/json" } });
  assertError(malformed, 400, "VALIDATION_ERROR");
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM users WHERE username IN ('carol', 'newuser')"), 0);
});

test("PATCH /api/users updates normal users and password changes invalidate old sessions", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  await seedUser(env, "bob");
  await seedMailbox(env, "a1@example.com", { ownerId: aliceId });
  await seedMailbox(env, "a2@example.com", { ownerId: aliceId });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const patch = (body: unknown) => apiRequest(admin, "PATCH", `/api/users/${aliceId}`, body);
  const key = await apiOk<{ id: number; key: string }>(alice, "POST", "/api/api-keys", { name: "alice-key" });
  const callWithKey = () => jsonRequest(createTestApp(env), "/api/v1/mailboxes", { headers: { "x-api-key": key.key } });

  const updated = await apiOk<{ user: UserDto }>(admin, "PATCH", `/api/users/${aliceId}`, { username: " Alice2 ", mailboxLimit: 1, canSend: true });
  assert.deepEqual([updated.user.username, updated.user.mailboxLimit, updated.user.canSend, updated.user.mailboxCount], ["alice2", 1, true, 2]);
  assert.equal(await dbValue<number>(env, "SELECT auth_version FROM users WHERE id = ?", aliceId), 0);
  const session = await apiOk<Record<string, unknown>>(alice, "GET", "/api/session");
  assert.deepEqual([session.authenticated, session.role, session.username, session.canSend, session.mailboxLimit], [true, "user", "alice2", true, 1]);
  assertError(await attemptLogin(env, "alice", TEST_PASSWORD), 401, "INVALID_CREDENTIALS");
  assert.equal((await attemptLogin(env, "alice2", TEST_PASSWORD)).status, 200);
  // 只改用户名或配额：API Key 原样可用
  assert.equal((await callWithKey()).status, 200);

  // 改密与用户名冲突同批提交：整批回滚，密码、auth_version 与 API Key 都原样保留
  assertError(await patch({ username: "bob", password: "clash-fjwq-63" }), 409, "CONFLICT");
  assert.equal((await attemptLogin(env, "alice2", TEST_PASSWORD)).status, 200);
  assert.equal(await dbValue<number>(env, "SELECT auth_version FROM users WHERE id = ?", aliceId), 0);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM api_keys WHERE user_id = ?", aliceId), 1);
  assert.equal((await callWithKey()).status, 200);

  const changed = await apiOk<{ user: UserDto }>(admin, "PATCH", `/api/users/${aliceId}`, { password: "fresh-pass-99" });
  assert.equal(changed.user.username, "alice2");
  assert.equal(await dbValue<number>(env, "SELECT auth_version FROM users WHERE id = ?", aliceId), 1);
  assertError(await apiRequest(alice, "GET", "/api/my/mailboxes"), 401, "UNAUTHORIZED");
  assertError(await attemptLogin(env, "alice2", TEST_PASSWORD), 401, "INVALID_CREDENTIALS");
  assert.equal((await attemptLogin(env, "alice2", "fresh-pass-99")).status, 200);
  // 改密同时删除该用户的 API Key，旧 Key 立即失效
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM api_keys WHERE user_id = ?", aliceId), 0);
  assertError(await callWithKey(), 401, "UNAUTHORIZED");

  assertError(await patch({ username: "bob" }), 409, "CONFLICT");
  assertError(await patch({ username: "admin" }), 400, "VALIDATION_ERROR");
  assertError(await patch({ role: "admin" }), 400, "VALIDATION_ERROR");
  assertError(await patch({ password: "short" }), 400, "VALIDATION_ERROR");
  assertError(await apiRequest(admin, "PATCH", "/api/users/9999", { canSend: true }), 404, "NOT_FOUND");
  assertError(await apiRequest(admin, "PATCH", "/api/users/abc", { canSend: true }), 400, "VALIDATION_ERROR");
  const lowered = await apiOk<{ user: UserDto }>(admin, "PATCH", `/api/users/${aliceId}`, { mailboxLimit: 0 });
  assert.deepEqual([lowered.user.mailboxLimit, lowered.user.mailboxCount], [0, 2]);
});

test("the admin row cannot be renamed or deleted and only allows password changes", async () => {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  for (const patch of [{ username: "root" }, { mailboxLimit: 3 }, { canSend: false }]) {
    assertError(await apiRequest(admin, "PATCH", `/api/users/${adminId}`, patch), 403, "FORBIDDEN");
  }
  assertError(await apiRequest(admin, "PATCH", `/api/users/${adminId}`, { username: "root", password: "changed-admin-1" }), 403, "FORBIDDEN");
  assertError(await apiRequest(admin, "DELETE", `/api/users/${adminId}`), 403, "FORBIDDEN");
  const unchanged = await dbFirst<{ username: string; role: string; can_send: number; mailbox_limit: number; auth_version: number; password_hash: string }>(
    env, "SELECT username, role, can_send, mailbox_limit, auth_version, password_hash FROM users WHERE id = ?", adminId,
  );
  assert.ok(unchanged);
  assert.deepEqual([unchanged.username, unchanged.role, unchanged.can_send, unchanged.mailbox_limit, unchanged.auth_version], ["admin", "admin", 1, 9999, 0]);
  assert.equal(await verifyPassword(TEST_PASSWORD, unchanged.password_hash), true);

  const changed = await apiOk<{ user: UserDto }>(admin, "PATCH", `/api/users/${adminId}`, { password: "new-admin-pass" });
  assert.deepEqual([changed.user.role, changed.user.canSend, changed.user.mailboxLimit], ["admin", true, 9999]);
  assert.equal(await dbValue<number>(env, "SELECT auth_version FROM users WHERE id = ?", adminId), 1);
  assertError(await attemptLogin(env, "admin", TEST_PASSWORD), 401, "INVALID_CREDENTIALS");
  const fresh = await loginAs(env, "admin", "new-admin-pass");
  assert.deepEqual((await apiOk<UsersPage>(fresh, "GET", "/api/users")).items.map((item) => item.username), ["admin"]);
  assertError(await apiRequest(admin, "GET", "/api/users"), 401, "UNAUTHORIZED");
});

test("DELETE /api/users unbinds mailboxes, revokes API keys, keeps content, and invalidates sessions", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const mailboxId = await seedMailbox(env, "a1@example.com", { ownerId: aliceId });
  const now = Date.now();
  await env.TEMP_MAIL_DB.prepare("INSERT INTO messages (mailbox_id, sender, subject, received_at) VALUES (?, ?, ?, ?)")
    .bind(mailboxId, "sender@example.com", "hello", now).run();
  await env.TEMP_MAIL_DB.prepare(
    "INSERT INTO sent_emails (user_id, mailbox_id, provider, from_addr, to_addrs, subject, created_at, updated_at) " +
      "VALUES (?, ?, 'resend', ?, ?, ?, ?, ?)",
  ).bind(aliceId, mailboxId, "a1@example.com", "to@example.com", "subject", now, now).run();
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const key = await apiOk<{ id: number }>(alice, "POST", "/api/api-keys", { name: "alice-key" });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM api_keys WHERE user_id = ?", aliceId), 1);

  assert.deepEqual(await apiOk<{ deleted: boolean }>(admin, "DELETE", `/api/users/${aliceId}`), { deleted: true });
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM users WHERE id = ?", aliceId), 0);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE user_id = ?", aliceId), 0);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM api_keys WHERE id = ?", key.id), 0);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE id = ?", mailboxId), 1);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ?", mailboxId), 1);
  const sent = await dbFirst<{ user_id: number | null; mailbox_id: number | null }>(
    env, "SELECT user_id, mailbox_id FROM sent_emails WHERE mailbox_id = ?", mailboxId,
  );
  assert.deepEqual(sent, { user_id: null, mailbox_id: mailboxId });
  assertError(await apiRequest(alice, "GET", "/api/my/mailboxes"), 401, "UNAUTHORIZED");
  const unowned = await apiOk<{ items: Array<{ address: string; owner: unknown }> }>(admin, "GET", "/api/mailboxes?userFilter=unowned");
  assert.deepEqual(unowned.items.map((item) => [item.address, item.owner]), [["a1@example.com", null]]);
  assertError(await apiRequest(admin, "DELETE", "/api/users/9999"), 404, "NOT_FOUND");
});

test("POST /api/users/:id/mailboxes assigns only existing mailboxes within quota and reports failures", async () => {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice", { mailboxLimit: 3 });
  const bobId = await seedUser(env, "bob");
  const free1 = await seedMailbox(env, "free1@example.com");
  const free2 = await seedMailbox(env, "free2@example.com");
  const free3 = await seedMailbox(env, "free3@example.com");
  const bobMailbox = await seedMailbox(env, "bob@example.com", { ownerId: bobId });
  await seedMailbox(env, "alice@example.com", { ownerId: aliceId });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const assign = (userId: number, addresses: unknown) => apiRequest(admin, "POST", `/api/users/${userId}/mailboxes`, { addresses });

  const assigned = await apiOk<AssignResult>(admin, "POST", `/api/users/${aliceId}/mailboxes`, {
    addresses: [
      " FREE1@example.com ", "free1@example.com", "free2@example.com", "free3@example.com",
      "missing@example.com", "bob@example.com", "alice@example.com", "bad@@example.com",
    ],
  });
  assert.equal(assigned.assignedCount, 3);
  assert.deepEqual(assigned.results, [
    { address: "free1@example.com", success: true },
    { address: "free2@example.com", success: true },
    { address: "free3@example.com", success: false, reason: "邮箱数量已达上限" },
    { address: "missing@example.com", success: false, reason: "邮箱不存在，请先在生成邮箱中创建" },
    { address: "bob@example.com", success: false, reason: "邮箱已属于其他用户，请在邮箱管理中转移绑定" },
    { address: "alice@example.com", success: true },
    { address: "bad@@example.com", success: false, reason: "邮箱地址格式不正确" },
  ]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE address = ?", "missing@example.com"), 0);
  const ownerOf = (mailboxId: number) => dbValue<number | null>(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", mailboxId);
  assert.deepEqual([await ownerOf(free1), await ownerOf(free2), await ownerOf(free3), await ownerOf(bobMailbox)], [aliceId, aliceId, null, bobId]);

  await apiOk<{ user: UserDto }>(admin, "PATCH", `/api/users/${aliceId}`, { mailboxLimit: 4 });
  const second = await apiOk<AssignResult>(admin, "POST", `/api/users/${aliceId}/mailboxes`, { addresses: ["free3@example.com"] });
  assert.deepEqual(second, { results: [{ address: "free3@example.com", success: true }], assignedCount: 1 });
  await env.TEMP_MAIL_DB.prepare("UPDATE users SET mailbox_limit = 0 WHERE id = ?").bind(adminId).run();
  const free4 = await seedMailbox(env, "free4@example.com");
  const adminAssigned = await apiOk<AssignResult>(admin, "POST", `/api/users/${adminId}/mailboxes`, { addresses: ["free4@example.com"] });
  assert.deepEqual(adminAssigned, { results: [{ address: "free4@example.com", success: true }], assignedCount: 1 });
  assert.equal(await ownerOf(free4), adminId);

  assertError(await assign(9999, ["free4@example.com"]), 404, "NOT_FOUND");
  assertError(await assign(aliceId, []), 400, "VALIDATION_ERROR");
  assertError(await assign(aliceId, Array.from({ length: 101 }, (_, index) => `m${index}@example.com`)), 400, "VALIDATION_ERROR");
  assertError(await assign(aliceId, [42]), 400, "VALIDATION_ERROR");
  assertError(await assign(aliceId, "free4@example.com"), 400, "VALIDATION_ERROR");
});

test("DELETE /api/users/:id/mailboxes/:mailboxId unbinds without deleting mailbox or messages", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const mailboxId = await seedMailbox(env, "a1@example.com", { ownerId: aliceId });
  const bobMailboxId = await seedMailbox(env, "b1@example.com", { ownerId: bobId });
  await env.TEMP_MAIL_DB.prepare("INSERT INTO messages (mailbox_id, sender) VALUES (?, ?)").bind(mailboxId, "s@example.com").run();
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const unbind = (userId: number, mailbox: number) => apiRequest(admin, "DELETE", `/api/users/${userId}/mailboxes/${mailbox}`);

  assert.deepEqual(await apiOk<{ unbound: boolean }>(admin, "DELETE", `/api/users/${aliceId}/mailboxes/${mailboxId}`), { unbound: true });
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE mailbox_id = ?", mailboxId), 0);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE id = ?", mailboxId), 1);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ?", mailboxId), 1);
  assertError(await unbind(aliceId, bobMailboxId), 404, "NOT_FOUND");
  assert.equal(await dbValue<number | null>(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", bobMailboxId), bobId);
  assertError(await unbind(aliceId, mailboxId), 404, "NOT_FOUND");
  assertError(await unbind(9999, mailboxId), 404, "NOT_FOUND");
  assertError(await unbind(aliceId, 9999), 404, "NOT_FOUND");
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  assertError(await apiRequest(alice, "DELETE", `/api/users/${bobId}/mailboxes/${bobMailboxId}`), 403, "FORBIDDEN");
  const unowned = await apiOk<{ items: Array<{ address: string; owner: unknown }> }>(admin, "GET", "/api/mailboxes?userFilter=unowned");
  assert.deepEqual(unowned.items.map((item) => [item.address, item.owner]), [["a1@example.com", null]]);
});
