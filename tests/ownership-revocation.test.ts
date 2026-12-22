import assert from "node:assert/strict";
import { test } from "node:test";
import { loginAs, type TestApp, type TestEnv } from "./harness/app.ts";
import {
  TEST_MAILBOX_PASSWORD, TEST_PASSWORD, apiOk, apiRequest, assertError, attemptLogin, dbFirst, dbValue, seedMailbox, seedUser,
  setupMailboxEnv,
} from "./harness/mailboxes.ts";

interface AccessRow { password_hash: string | null; can_login: number; forward_to: string | null; auth_version: number; }
interface BindResult { bound: number; transferred: number; unowned: number; alreadyOwned: number; }

const REVOKED_ACCESS = { password_hash: null, can_login: 0, forward_to: null };
const UNCHANGED_FREE_OPTIONS = { canLogin: true, password: TEST_MAILBOX_PASSWORD, forwardTo: "fwd-free@ext.example" };

async function loadAccess(env: TestEnv, mailboxId: number): Promise<AccessRow> {
  const row = await dbFirst<AccessRow>(env, "SELECT password_hash, can_login, forward_to, auth_version FROM mailboxes WHERE id = ?", mailboxId);
  assert.ok(row, `mailbox ${mailboxId} must exist`);
  return row;
}

const ownerOf = (env: TestEnv, mailboxId: number) =>
  dbValue<number | null>(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", mailboxId);

/** 可登录、带转发地址的有主邮箱。 */
function seedHeldMailbox(env: TestEnv, address: string, ownerId: number): Promise<number> {
  return seedMailbox(env, address, { ownerId, canLogin: true, password: TEST_MAILBOX_PASSWORD, forwardTo: `fwd-${address}` });
}

async function seedMessage(env: TestEnv, mailboxId: number): Promise<void> {
  await env.TEMP_MAIL_DB.prepare("INSERT INTO messages (mailbox_id, sender) VALUES (?, ?)").bind(mailboxId, "s@example.com").run();
}

/** 撤销后的邮箱：凭据与转发清空、auth_version 恰好加 1、旧密码与地址都登不进、旧 Cookie 失效。 */
async function assertRevoked(env: TestEnv, mailboxId: number, before: AccessRow, holder: TestApp, address: string): Promise<void> {
  const after = await loadAccess(env, mailboxId);
  assert.deepEqual(
    { password_hash: after.password_hash, can_login: after.can_login, forward_to: after.forward_to },
    REVOKED_ACCESS,
  );
  assert.equal(after.auth_version, before.auth_version + 1);
  assertError(await attemptLogin(env, address, TEST_MAILBOX_PASSWORD), 401, "INVALID_CREDENTIALS");
  assertError(await attemptLogin(env, address, address), 401, "INVALID_CREDENTIALS");
  assert.deepEqual(await apiOk<Record<string, unknown>>(holder, "GET", "/api/session"), { authenticated: false });
  assertError(await apiRequest(holder, "GET", `/api/emails?mailbox=${address}`), 401, "UNAUTHORIZED");
}

/** 邮箱本身与邮件保留，且不再有归属。 */
async function assertKeptUnowned(env: TestEnv, mailboxId: number): Promise<void> {
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE id = ?", mailboxId), 1);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ?", mailboxId), 1);
  assert.equal(await ownerOf(env, mailboxId), null);
}

test("batch bind transfer revokes the previous holder's password, session and forwarding", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const a1 = await seedHeldMailbox(env, "a1@example.com", aliceId);
  const a2 = await seedHeldMailbox(env, "a2@example.com", aliceId);
  const free = await seedMailbox(env, "free@example.com", UNCHANGED_FREE_OPTIONS);
  const holder1 = await loginAs(env, "a1@example.com", TEST_MAILBOX_PASSWORD);
  const holder2 = await loginAs(env, "a2@example.com", TEST_MAILBOX_PASSWORD);
  const freeHolder = await loginAs(env, "free@example.com", TEST_MAILBOX_PASSWORD);
  const before1 = await loadAccess(env, a1);
  const before2 = await loadAccess(env, a2);
  const freeBefore = await loadAccess(env, free);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);

  const result = await apiOk<BindResult>(admin, "POST", "/api/mailboxes/batch", { ids: [a1, a2, free], action: "bind", targetUserId: bobId });
  assert.deepEqual(result, { bound: 3, transferred: 2, unowned: 1, alreadyOwned: 0 });
  await assertRevoked(env, a1, before1, holder1, "a1@example.com");
  await assertRevoked(env, a2, before2, holder2, "a2@example.com");
  assert.deepEqual([await ownerOf(env, a1), await ownerOf(env, a2), await ownerOf(env, free)], [bobId, bobId, bobId]);
  // 无主邮箱被绑定：登录与转发配置原样保留，旧会话继续可用
  assert.deepEqual(await loadAccess(env, free), freeBefore);
  assert.equal((await apiOk<Record<string, unknown>>(freeHolder, "GET", "/api/session")).authenticated, true);
});

test("batch unbind revokes only owned mailboxes and keeps mailbox rows and messages", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const a1 = await seedHeldMailbox(env, "a1@example.com", aliceId);
  await seedMessage(env, a1);
  const free = await seedMailbox(env, "free@example.com", UNCHANGED_FREE_OPTIONS);
  const holder = await loginAs(env, "a1@example.com", TEST_MAILBOX_PASSWORD);
  const freeHolder = await loginAs(env, "free@example.com", TEST_MAILBOX_PASSWORD);
  const before = await loadAccess(env, a1);
  const freeBefore = await loadAccess(env, free);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const unbind = () => apiOk<{ unbound: number }>(admin, "POST", "/api/mailboxes/batch", { ids: [a1, free], action: "unbind" });

  assert.deepEqual(await unbind(), { unbound: 1 });
  await assertRevoked(env, a1, before, holder, "a1@example.com");
  await assertKeptUnowned(env, a1);
  // 混入的无主邮箱：登录与转发配置、旧会话都不动
  assert.deepEqual(await loadAccess(env, free), freeBefore);
  assert.equal((await apiOk<Record<string, unknown>>(freeHolder, "GET", "/api/session")).authenticated, true);
  // 再解绑一次：无主邮箱不算解绑，也不再累加 auth_version
  assert.deepEqual(await unbind(), { unbound: 0 });
  assert.equal((await loadAccess(env, a1)).auth_version, before.auth_version + 1);
});

test("user drawer unbind revokes access and leaves other users' mailboxes untouched", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const a1 = await seedHeldMailbox(env, "a1@example.com", aliceId);
  const b1 = await seedHeldMailbox(env, "b1@example.com", bobId);
  await seedMessage(env, a1);
  const holder = await loginAs(env, "a1@example.com", TEST_MAILBOX_PASSWORD);
  const before = await loadAccess(env, a1);
  const bobBefore = await loadAccess(env, b1);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const unbind = (userId: number, mailboxId: number) => apiRequest(admin, "DELETE", `/api/users/${userId}/mailboxes/${mailboxId}`);

  // 绑定不存在时 404，且不碰邮箱凭据（bob 的邮箱仍属于 bob）
  assertError(await unbind(aliceId, b1), 404, "NOT_FOUND");
  assert.deepEqual(await loadAccess(env, b1), bobBefore);
  assert.deepEqual(await apiOk<{ unbound: boolean }>(admin, "DELETE", `/api/users/${aliceId}/mailboxes/${a1}`), { unbound: true });
  await assertRevoked(env, a1, before, holder, "a1@example.com");
  await assertKeptUnowned(env, a1);
  // 重复解绑 404，auth_version 不再累加
  assertError(await unbind(aliceId, a1), 404, "NOT_FOUND");
  assert.equal((await loadAccess(env, a1)).auth_version, before.auth_version + 1);
});

test("deleting a user revokes access to every mailbox they owned", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const a1 = await seedHeldMailbox(env, "a1@example.com", aliceId);
  const a2 = await seedHeldMailbox(env, "a2@example.com", aliceId);
  await seedMessage(env, a1);
  await seedMessage(env, a2);
  const holder1 = await loginAs(env, "a1@example.com", TEST_MAILBOX_PASSWORD);
  const holder2 = await loginAs(env, "a2@example.com", TEST_MAILBOX_PASSWORD);
  const before1 = await loadAccess(env, a1);
  const before2 = await loadAccess(env, a2);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);

  assert.deepEqual(await apiOk<{ deleted: boolean }>(admin, "DELETE", `/api/users/${aliceId}`), { deleted: true });
  await assertRevoked(env, a1, before1, holder1, "a1@example.com");
  await assertRevoked(env, a2, before2, holder2, "a2@example.com");
  await assertKeptUnowned(env, a1);
  await assertKeptUnowned(env, a2);
});

test("deleting a user with more mailboxes than one IN chunk revokes every chunk", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const count = 51;
  for (let index = 1; index <= count; index += 1) {
    await seedHeldMailbox(env, `bulk${index}@example.com`, aliceId);
  }
  const admin = await loginAs(env, "admin", TEST_PASSWORD);

  await apiOk<{ deleted: boolean }>(admin, "DELETE", `/api/users/${aliceId}`);
  const revoked = await dbValue<number>(
    env,
    "SELECT COUNT(*) AS total FROM mailboxes WHERE can_login = 0 AND password_hash IS NULL AND forward_to IS NULL AND auth_version = 1",
  );
  assert.equal(revoked, count);
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE user_id = ?", aliceId), 0);
  assertError(await attemptLogin(env, `bulk${count}@example.com`, TEST_MAILBOX_PASSWORD), 401, "INVALID_CREDENTIALS");
});
