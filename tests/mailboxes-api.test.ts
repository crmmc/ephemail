import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION_COOKIE_NAME, createTestApp, loginAs } from "./harness/app.ts";
import { apiOk, apiRequest, assertError, attemptLogin, dbAll, dbFirst, dbValue, seedMailbox, seedUser, setupMailboxEnv, TEST_MAILBOX_PASSWORD, TEST_PASSWORD } from "./harness/mailboxes.ts";
test("domains expose normalized MAIL_DOMAIN values for every logged-in role", async () => {
  const env = await setupMailboxEnv({ MAIL_DOMAIN: "Example.com, extra.org  example.com" });
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  await seedMailbox(env, "a1@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const domains = { domains: ["example.com", "extra.org"] };
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const mailbox = await loginAs(env, "a1@example.com", TEST_MAILBOX_PASSWORD);
  assert.deepEqual(await apiOk(admin, "GET", "/api/domains"), domains);
  assert.deepEqual(await apiOk(mailbox, "GET", "/api/domains"), domains);
  const anon = await apiRequest(createTestApp(env), "GET", "/api/domains");
  assert.deepEqual([anon.status, anon.body], [401, { ok: false, error: { code: "UNAUTHORIZED", message: "未登录或会话已失效" } }]);
});
test("quota endpoint reports role-based limits and rejects mailbox sessions", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice", { mailboxLimit: 2 });
  await seedMailbox(env, "a1@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  assert.deepEqual(await apiOk(admin, "GET", "/api/me/quota"), { used: 0, limit: null });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  assert.deepEqual(await apiOk(alice, "GET", "/api/me/quota"), { used: 1, limit: 2 });
  const mailbox = await loginAs(env, "a1@example.com", TEST_MAILBOX_PASSWORD);
  assert.equal((await apiRequest(mailbox, "GET", "/api/me/quota")).status, 403);
  assert.equal((await apiRequest(mailbox, "GET", "/api/my/mailboxes")).status, 403);
});
test("POST /api/mailboxes creates within quota, keeps unowned mailboxes admin-only, and reports per-item failures", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice", { mailboxLimit: 2 });
  const bobId = await seedUser(env, "bob", { mailboxLimit: 5 });
  const freeId = await seedMailbox(env, "free@example.com");
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const created = await apiOk<any>(alice, "POST", "/api/mailboxes", { addresses: [" A1@Example.com ", "a2@example.com", "a3@example.com"] });
  assert.deepEqual([created.createdCount, created.failedCount], [2, 1]);
  assert.deepEqual(created.results.map((item: any) => [item.address, item.success]), [["a1@example.com", true], ["a2@example.com", true], ["a3@example.com", false]]);
  assert.equal(typeof created.results[0].mailboxId, "number");
  assert.equal("reason" in created.results[0], false);
  assert.deepEqual(created.results[2], { address: "a3@example.com", success: false, reason: "邮箱数量已达上限" });
  const owned = await dbAll(env, "SELECT m.address, m.local_part, m.domain, m.can_login, m.message_count, m.unread_count FROM mailboxes m JOIN user_mailboxes um ON um.mailbox_id = m.id WHERE um.user_id = ? ORDER BY m.id", aliceId);
  assert.deepEqual(owned.results.map((row: any) => Object.values(row)), [["a1@example.com", "a1", "example.com", 0, 0, 0], ["a2@example.com", "a2", "example.com", 0, 0, 0]]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE address = ?", "a3@example.com"), 0);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const denied = await apiOk<any>(bob, "POST", "/api/mailboxes", { addresses: ["a1@example.com", "free@example.com", "bad@@example.com", "x@other.org"] });
  assert.deepEqual([denied.createdCount, denied.failedCount], [0, 4]);
  assert.deepEqual(denied.results.map((item: any) => [item.address, item.success, item.reason ?? null, "mailboxId" in item]), [
    ["a1@example.com", false, "邮箱已属于其他用户", false], ["free@example.com", false, "邮箱已存在且无主，请联系管理员分配", false],
    ["bad@@example.com", false, "邮箱地址格式不正确", false], ["x@other.org", false, "邮箱域名不在允许列表中", false],
  ]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE mailbox_id = ?", freeId), 0);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE user_id = ?", bobId), 0);
  // 普通用户仍可创建不存在的地址，对自己名下的地址幂等成功，不占额外配额。
  const bobCreated = await apiOk<any>(bob, "POST", "/api/mailboxes", { addresses: ["b1@example.com", "b1@example.com"] });
  assert.deepEqual([bobCreated.createdCount, bobCreated.failedCount, bobCreated.results.map((item: any) => [item.success, typeof item.mailboxId])], [2, 0, [[true, "number"], [true, "number"]]]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE user_id = ?", bobId), 1);
  const rootId = await seedUser(env, "root", { role: "admin" });
  const root = await loginAs(env, "root", TEST_PASSWORD);
  const adminBound = await apiOk<any>(root, "POST", "/api/mailboxes", { addresses: ["root1@example.com", "root2@example.com", "free@example.com", "free@example.com"] });
  assert.deepEqual([adminBound.createdCount, adminBound.failedCount], [4, 0]);
  assert.deepEqual([adminBound.results[2].mailboxId, adminBound.results[3].mailboxId, "reason" in adminBound.results[2]], [freeId, freeId, false]);
  assert.equal(await dbValue(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", freeId), rootId);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE mailbox_id = ?", freeId), 1);
  assert.deepEqual(await apiOk(root, "GET", "/api/me/quota"), { used: 3, limit: null });
  assertError(await apiRequest(alice, "POST", "/api/mailboxes", { addresses: Array.from({ length: 51 }, (_, index) => `m${index}@example.com`) }), 400, "VALIDATION_ERROR");
  assert.equal((await apiRequest(alice, "POST", "/api/mailboxes", { addresses: [] })).status, 400);
  assert.equal((await apiRequest(alice, "POST", "/api/mailboxes", { addresses: [123] })).status, 400);
});
test("concurrent submissions of one unowned mailbox fail for regular users and an admin still binds it", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice", { mailboxLimit: 5 });
  const bobId = await seedUser(env, "bob", { mailboxLimit: 5 });
  const rootId = await seedUser(env, "root", { role: "admin" });
  const mailboxId = await seedMailbox(env, "race@example.com");
  const [alice, bob, root] = await Promise.all([loginAs(env, "alice", TEST_PASSWORD), loginAs(env, "bob", TEST_PASSWORD), loginAs(env, "root", TEST_PASSWORD)]);
  const responses = await Promise.all([
    apiRequest(alice, "POST", "/api/mailboxes", { addresses: ["race@example.com"] }),
    apiRequest(bob, "POST", "/api/mailboxes", { addresses: ["race@example.com"] }),
  ]);
  const outcomes = responses.map((response) => (response.body.ok ? (response.body.data as any).results[0] : null));
  assert.deepEqual(outcomes.map((item) => [item?.success, item?.reason]), [
    [false, "邮箱已存在且无主，请联系管理员分配"], [false, "邮箱已存在且无主，请联系管理员分配"],
  ]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes"), 0);
  // 管理员并发提交同一无主地址：一次 claimed、一次幂等成功，最终只有一条绑定。
  const adminResponses = await Promise.all([
    apiRequest(root, "POST", "/api/mailboxes", { addresses: ["race@example.com"] }),
    apiRequest(root, "POST", "/api/mailboxes", { addresses: ["race@example.com"] }),
  ]);
  const adminItems = adminResponses.map((response) => (response.body.ok ? (response.body.data as any).results[0] : null));
  assert.equal(adminItems.every((item) => item?.success === true && item.mailboxId === mailboxId), true);
  assert.equal(await dbValue(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", mailboxId), rootId);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE user_id IN (?, ?)", aliceId, bobId), 0);
});
test("an unowned mailbox created mid-request is still not bound by a regular user", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const rootId = await seedUser(env, "root", { role: "admin" });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const root = await loginAs(env, "root", TEST_PASSWORD);
  // 在创建事务执行前插入无主邮箱（建箱时间早于请求），模拟请求进行中收信自动建箱，让请求回退到 claimExistingMailbox。
  const originalBatch = env.TEMP_MAIL_DB.batch.bind(env.TEMP_MAIL_DB);
  let pendingAddress: string | null = null;
  env.TEMP_MAIL_DB.batch = async (statements) => {
    if (pendingAddress !== null) {
      const injectedId = await seedMailbox(env, pendingAddress);
      pendingAddress = null;
      await env.TEMP_MAIL_DB.prepare("UPDATE mailboxes SET created_at = ? WHERE id = ?").bind(Date.now() - 1_000, injectedId).run();
    }
    return originalBatch(statements);
  };
  pendingAddress = "late@example.com";
  const denied = await apiOk<any>(alice, "POST", "/api/mailboxes", { addresses: ["late@example.com"] });
  assert.deepEqual(denied.results, [{ address: "late@example.com", success: false, reason: "邮箱已存在且无主，请联系管理员分配" }]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE user_id = ?", aliceId), 0);
  pendingAddress = "late2@example.com";
  const bound = await apiOk<any>(root, "POST", "/api/mailboxes", { addresses: ["late2@example.com"] });
  assert.deepEqual([bound.createdCount, bound.failedCount, bound.results[0].success, typeof bound.results[0].mailboxId], [1, 0, true, "number"]);
  assert.equal(await dbValue(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", bound.results[0].mailboxId), rootId);
});
test("GET /api/my/mailboxes sorts pinned first, paginates with opaque cursor, and filters by query", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  await seedMailbox(env, "a@example.com", { ownerId: aliceId });
  await seedMailbox(env, "b@example.com", { ownerId: aliceId, pinned: true });
  await seedMailbox(env, "c@example.com", { ownerId: aliceId });
  await seedMailbox(env, "d@example.com", { ownerId: aliceId, favorite: true });
  await seedMailbox(env, "bob@example.com", { ownerId: bobId });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const page1 = await apiOk<any>(alice, "GET", "/api/my/mailboxes?limit=2");
  assert.deepEqual(page1.items.map((item: any) => item.address), ["b@example.com", "d@example.com"]);
  assert.match(page1.nextCursor ?? "", /^0:\d+$/);
  const dItem = page1.items[1];
  assert.deepEqual({ ...dItem, id: typeof dItem.id, createdAt: typeof dItem.createdAt }, { id: "number", address: "d@example.com", localPart: "d", domain: "example.com", createdAt: "number", isPinned: false, isFavorite: true, canLogin: false, forwardTo: null, passwordIsDefault: true, viewWindowHours: null, messageCount: 0, unreadCount: 0 });
  const page2 = await apiOk<any>(alice, "GET", `/api/my/mailboxes?limit=2&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`);
  assert.deepEqual([page2.items.map((item: any) => item.address), page2.nextCursor], [["c@example.com", "a@example.com"], null]);
  assert.deepEqual((await apiOk<any>(alice, "GET", "/api/my/mailboxes?query=B@")).items.map((item: any) => item.address), ["b@example.com"]);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  assert.deepEqual((await apiOk<any>(bob, "GET", "/api/my/mailboxes")).items.map((item: any) => item.address), ["bob@example.com"]);
  assertError(await apiRequest(alice, "GET", "/api/my/mailboxes?cursor=9:1"), 400, "VALIDATION_ERROR");
});
test("GET /api/mailboxes scopes non-admin to owned mailboxes and supports admin filters", async () => {
  const env = await setupMailboxEnv({ MAIL_DOMAIN: "example.com, other.org" });
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  await seedMailbox(env, "m1@example.com", { ownerId: aliceId, canLogin: true, forwardTo: "fwd@example.com", pinned: true, favorite: true });
  await seedMailbox(env, "m2@example.com", { ownerId: bobId });
  await seedMailbox(env, "m3@example.com", { canLogin: true });
  await seedMailbox(env, "m4@example.com", { ownerId: adminId, canLogin: true, password: TEST_MAILBOX_PASSWORD, pinned: true, favorite: true });
  await seedMailbox(env, "m5@other.org", { ownerId: bobId });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const all = await apiOk<any>(admin, "GET", "/api/mailboxes");
  assert.deepEqual(all.items.map((item: any) => item.address), ["m5@other.org", "m4@example.com", "m3@example.com", "m2@example.com", "m1@example.com"]);
  const m1Item = all.items.find((item: any) => item.address === "m1@example.com");
  assert.deepEqual({ ...m1Item, createdAt: typeof m1Item.createdAt }, { id: m1Item.id, address: "m1@example.com", createdAt: "number", owner: { id: aliceId, username: "alice" }, canLogin: true, forwardTo: "fwd@example.com", passwordIsDefault: true, viewWindowHours: null, isPinned: false, isFavorite: false });
  const m4Item = all.items.find((item: any) => item.address === "m4@example.com");
  assert.deepEqual([m4Item.owner, m4Item.isPinned, m4Item.isFavorite], [{ id: adminId, username: "admin" }, true, true]);
  assert.equal(all.items.find((item: any) => item.address === "m3@example.com").owner, null);
  const page1 = await apiOk<any>(admin, "GET", "/api/mailboxes?limit=2");
  assert.deepEqual(page1.items.map((item: any) => item.address), ["m5@other.org", "m4@example.com"]);
  const page2 = await apiOk<any>(admin, "GET", `/api/mailboxes?limit=2&cursor=${page1.nextCursor}`);
  assert.deepEqual(page2.items.map((item: any) => item.address), ["m3@example.com", "m2@example.com"]);
  const page3 = await apiOk<any>(admin, "GET", `/api/mailboxes?limit=2&cursor=${page2.nextCursor}`);
  assert.deepEqual([page3.items.map((item: any) => item.address), page3.nextCursor], [["m1@example.com"], null]);
  const addresses = async (query: string) => (await apiOk<any>(admin, "GET", `/api/mailboxes?${query}`)).items.map((item: any) => item.address);
  assert.deepEqual(await addresses("userFilter=unowned"), ["m3@example.com"]);
  assert.deepEqual(await addresses(`userFilter=${aliceId}`), ["m1@example.com"]);
  assert.deepEqual(await addresses("loginFilter=yes"), ["m4@example.com", "m3@example.com", "m1@example.com"]);
  assert.deepEqual(await addresses("loginFilter=no"), ["m5@other.org", "m2@example.com"]);
  assert.deepEqual(await addresses("favoriteFilter=yes"), ["m4@example.com"]);
  assert.deepEqual(await addresses("favoriteFilter=no"), ["m5@other.org", "m3@example.com", "m2@example.com", "m1@example.com"]);
  assert.deepEqual(await addresses("forwardFilter=yes"), ["m1@example.com"]);
  assert.deepEqual(await addresses("forwardFilter=no"), ["m5@other.org", "m4@example.com", "m3@example.com", "m2@example.com"]);
  assert.deepEqual(await addresses("domain=other.org"), ["m5@other.org"]);
  assert.deepEqual(await addresses("query=M1"), ["m1@example.com"]);
  assert.equal((await apiRequest(admin, "GET", "/api/mailboxes?userFilter=weird")).status, 400);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const aliceItems = (await apiOk<any>(alice, "GET", "/api/mailboxes?userFilter=unowned")).items;
  assert.deepEqual(aliceItems.map((item: any) => [item.address, item.isPinned, item.isFavorite, item.owner.username]), [["m1@example.com", true, true, "alice"]]);
  const mailbox = await loginAs(env, "m4@example.com", TEST_MAILBOX_PASSWORD);
  assert.equal((await apiRequest(mailbox, "GET", "/api/mailboxes")).status, 403);
});
test("batch bind transfers, claims unowned, preserves already owned, and enforces quota", async () => {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice", { mailboxLimit: 3 });
  const bobId = await seedUser(env, "bob", { mailboxLimit: 3 });
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId, pinned: true, favorite: true });
  const m2 = await seedMailbox(env, "m2@example.com", { ownerId: aliceId });
  const m3 = await seedMailbox(env, "m3@example.com", { ownerId: bobId, pinned: true, favorite: true });
  const m4 = await seedMailbox(env, "m4@example.com");
  const m5 = await seedMailbox(env, "m5@example.com");
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const bind = (app: Parameters<typeof apiRequest>[0], body: unknown) => apiRequest(app, "POST", "/api/mailboxes/batch", body);
  assert.deepEqual((await bind(admin, { ids: [m1, m3, m4], action: "bind", targetUserId: bobId })).body, { ok: true, data: { bound: 2, transferred: 1, unowned: 1, alreadyOwned: 1 } });
  const rows = await dbAll(env, "SELECT mailbox_id, user_id, is_pinned, is_favorite FROM user_mailboxes WHERE mailbox_id IN (?, ?, ?, ?) ORDER BY mailbox_id", m1, m2, m3, m4);
  assert.deepEqual(rows.results.map((row: any) => [row.mailbox_id, row.user_id, row.is_pinned, row.is_favorite]), [[m1, bobId, 0, 0], [m2, aliceId, 0, 0], [m3, bobId, 1, 1], [m4, bobId, 0, 0]]);
  assertError(await bind(admin, { ids: [m5], action: "bind", targetUserId: bobId }), 409, "MAILBOX_LIMIT_EXCEEDED");
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE mailbox_id = ?", m5), 0);
  assert.deepEqual((await bind(admin, { ids: [m3], action: "bind", targetUserId: bobId })).body, { ok: true, data: { bound: 0, transferred: 0, unowned: 0, alreadyOwned: 1 } });
  assert.deepEqual((await bind(admin, { ids: [m5], action: "bind", targetUserId: adminId })).body, { ok: true, data: { bound: 1, transferred: 0, unowned: 1, alreadyOwned: 0 } });
  assert.equal(await dbValue(env, "SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?", m5), adminId);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  assert.equal((await bind(alice, { ids: [m1], action: "bind", targetUserId: bobId })).status, 403);
  assert.equal((await bind(admin, { ids: [m1], action: "bind", targetUserId: 99999 })).status, 404);
  assert.equal((await bind(admin, { ids: [99999], action: "bind", targetUserId: adminId })).status, 404);
  assertError(await bind(admin, { ids: [m1], action: "bind" }), 400, "VALIDATION_ERROR");
  assert.equal((await bind(admin, { ids: [], action: "unbind" })).status, 400);
  assert.equal((await bind(admin, { ids: [m1], action: "unknown" })).status, 400);
});
test("batch allow/deny toggles login and revokes sessions; unbind keeps mailboxes", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const m2 = await seedMailbox(env, "m2@example.com", { ownerId: bobId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const m3 = await seedMailbox(env, "m3@example.com");
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const mailboxApp = await loginAs(env, "m1@example.com", TEST_MAILBOX_PASSWORD);
  const oldCookie = mailboxApp.cookies.get(SESSION_COOKIE_NAME);
  assert.ok(oldCookie);
  assert.equal((await apiOk<any>(mailboxApp, "GET", "/api/session")).authenticated, true);
  assert.deepEqual((await apiRequest(alice, "POST", "/api/mailboxes/batch", { ids: [m1], action: "deny" })).body, { ok: true, data: { updated: 1 } });
  assert.deepEqual(await dbFirst(env, "SELECT can_login, auth_version FROM mailboxes WHERE id = ?", m1), { can_login: 0, auth_version: 1 });
  assert.deepEqual((await apiOk<any>(mailboxApp, "GET", "/api/session")).authenticated, false);
  assert.deepEqual((await apiRequest(alice, "POST", "/api/mailboxes/batch", { ids: [m1], action: "allow" })).body, { ok: true, data: { updated: 1 } });
  const replayed = createTestApp(env);
  replayed.cookies.set(SESSION_COOKIE_NAME, oldCookie);
  assert.deepEqual(await apiOk<any>(replayed, "GET", "/api/session"), { authenticated: false });
  // 未设密码的邮箱不能被批量放行：单选与混选都整体拒绝，数据库无变化
  const mixed = await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids: [m1, m3], action: "allow" });
  assert.deepEqual([mixed.status, mixed.body.ok ? "" : mixed.body.error.code, mixed.body.ok ? "" : mixed.body.error.message], [400, "PASSWORD_REQUIRED", "所选邮箱中有 1 个未设置密码，请先设置密码"]);
  assertError(await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids: [m3], action: "allow" }), 400, "PASSWORD_REQUIRED");
  assert.deepEqual(await dbFirst(env, "SELECT can_login, auth_version FROM mailboxes WHERE id = ?", m3), { can_login: 0, auth_version: 0 });
  assert.ok((await loginAs(env, "m1@example.com", TEST_MAILBOX_PASSWORD)).cookies.get(SESSION_COOKIE_NAME));
  assert.equal((await apiRequest(alice, "POST", "/api/mailboxes/batch", { ids: [m2], action: "deny" })).status, 403);
  assert.deepEqual((await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids: [m2], action: "deny" })).body, { ok: true, data: { updated: 1 } });
  assert.deepEqual(await dbFirst(env, "SELECT can_login, auth_version FROM mailboxes WHERE id = ?", m2), { can_login: 0, auth_version: 1 });
  assert.equal((await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids: [99999], action: "deny" })).status, 404);
  assert.deepEqual((await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids: [m1, m3], action: "unbind" })).body, { ok: true, data: { unbound: 1 } });
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE id = ?", m1), 1);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM user_mailboxes WHERE mailbox_id = ?", m1), 0);
  assert.equal((await apiRequest(alice, "POST", "/api/mailboxes/batch", { ids: [m2], action: "unbind" })).status, 403);
  assert.equal((await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids: [99999], action: "unbind" })).status, 404);
});
test("batch allow counts passwordless mailboxes across IN-clause chunks", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "admin", { role: "admin" });
  // SQL_IN_CHUNK_SIZE = 50：唯一无密码的邮箱放在第 51 个，计数必须跨分块累加而不是只看第一块。
  const ids: number[] = [];
  let lastId = 0;
  for (let index = 0; index < 51; index += 1) {
    lastId = await seedMailbox(env, `chunk-${index}@example.com`);
    ids.push(lastId);
  }
  await env.TEMP_MAIL_DB.prepare("UPDATE mailboxes SET password_hash = ? WHERE id != ?").bind("pbkdf2:sha256:AAAA:BBBB", lastId).run();
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const rejected = await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids, action: "allow" });
  assert.deepEqual([rejected.status, rejected.body.ok ? "" : rejected.body.error.code, rejected.body.ok ? "" : rejected.body.error.message], [400, "PASSWORD_REQUIRED", "所选邮箱中有 1 个未设置密码，请先设置密码"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE can_login = 1"), 0);
  await apiOk(admin, "POST", `/api/mailboxes/${lastId}/password`, { password: TEST_MAILBOX_PASSWORD });
  assert.deepEqual((await apiRequest(admin, "POST", "/api/mailboxes/batch", { ids, action: "allow" })).body, { ok: true, data: { updated: 51 } });
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE can_login = 1"), 51);
});
test("mailbox metadata, binding, and password management enforce ownership and validation", async () => {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const m2 = await seedMailbox(env, "m2@example.com", { ownerId: bobId });
  const m3 = await seedMailbox(env, "m3@example.com");
  const m4 = await seedMailbox(env, "m4@example.com", { ownerId: aliceId });
  const m5 = await seedMailbox(env, "m5@example.com", { ownerId: adminId });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const updated = await apiOk<any>(alice, "PATCH", `/api/mailboxes/${m1}`, { forwardTo: " Fwd@Example.COM ", viewWindowHours: 0, canLogin: true });
  assert.deepEqual({ ...updated, createdAt: typeof updated.createdAt }, { id: m1, address: "m1@example.com", createdAt: "number", owner: { id: aliceId, username: "alice" }, canLogin: true, forwardTo: "fwd@example.com", passwordIsDefault: false, viewWindowHours: 0, isPinned: false, isFavorite: false });
  const cleared = await apiOk<any>(alice, "PATCH", `/api/mailboxes/${m1}`, { forwardTo: null, viewWindowHours: null });
  assert.deepEqual([cleared.forwardTo, cleared.viewWindowHours], [null, null]);
  assert.equal((await apiOk<any>(alice, "PATCH", `/api/mailboxes/${m1}`, { canLogin: false })).canLogin, false);
  assert.deepEqual(await dbFirst(env, "SELECT can_login, auth_version FROM mailboxes WHERE id = ?", m1), { can_login: 0, auth_version: 1 });
  const adminEdit = await apiOk<any>(admin, "PATCH", `/api/mailboxes/${m2}`, { forwardTo: "owner@example.com", viewWindowHours: 12 });
  assert.deepEqual([adminEdit.owner, adminEdit.forwardTo, adminEdit.viewWindowHours, adminEdit.isPinned], [{ id: bobId, username: "bob" }, "owner@example.com", 12, false]);
  assert.equal((await apiRequest(alice, "PATCH", `/api/mailboxes/${m2}`, { canLogin: true })).status, 403);
  assert.equal((await apiRequest(admin, "PATCH", "/api/mailboxes/99999", { canLogin: true })).status, 404);
  // 未设密码的邮箱不能开启登录，数据库无变化
  assertError(await apiRequest(alice, "PATCH", `/api/mailboxes/${m4}`, { canLogin: true }), 400, "PASSWORD_REQUIRED");
  assert.deepEqual(await dbFirst(env, "SELECT can_login, auth_version FROM mailboxes WHERE id = ?", m4), { can_login: 0, auth_version: 0 });
  for (const bad of [{ foo: 1 }, { viewWindowHours: -1 }, { viewWindowHours: 1.5 }, { viewWindowHours: "24" }, { forwardTo: "bad" }, { canLogin: "yes" }]) {
    assertError(await apiRequest(alice, "PATCH", `/api/mailboxes/${m1}`, bad), 400, "VALIDATION_ERROR");
  }
  assert.deepEqual((await apiRequest(alice, "PATCH", `/api/my/mailboxes/${m4}/binding`, { isPinned: true, isFavorite: true })).body, { ok: true, data: { id: m4, isPinned: true, isFavorite: true } });
  assert.deepEqual((await apiRequest(alice, "PATCH", `/api/my/mailboxes/${m4}/binding`, { isPinned: false })).body, { ok: true, data: { id: m4, isPinned: false, isFavorite: true } });
  const listItem = (await apiOk<any>(alice, "GET", "/api/my/mailboxes")).items.find((item: any) => item.id === m4);
  assert.deepEqual([listItem.isPinned, listItem.isFavorite], [false, true]);
  assert.equal((await apiRequest(admin, "PATCH", `/api/my/mailboxes/${m4}/binding`, { isPinned: true })).status, 403);
  assert.equal((await apiRequest(bob, "PATCH", `/api/my/mailboxes/${m4}/binding`, { isFavorite: true })).status, 403);
  assert.equal((await apiRequest(alice, "PATCH", `/api/my/mailboxes/${m3}/binding`, { isPinned: true })).status, 403);
  assert.equal((await apiRequest(alice, "PATCH", "/api/my/mailboxes/99999/binding", { isPinned: true })).status, 404);
  assert.deepEqual((await apiRequest(admin, "PATCH", `/api/my/mailboxes/${m5}/binding`, { isFavorite: true })).body, { ok: true, data: { id: m5, isPinned: false, isFavorite: true } });
  assert.equal((await apiRequest(alice, "PATCH", `/api/my/mailboxes/${m4}/binding`, { isPinned: "yes" })).status, 400);
  assert.equal((await apiRequest(alice, "PATCH", `/api/my/mailboxes/${m4}/binding`, { extra: true })).status, 400);
  assert.equal((await apiOk<any>(alice, "PATCH", `/api/mailboxes/${m1}`, { canLogin: true })).canLogin, true);
  const freshMailbox = await loginAs(env, "m1@example.com", TEST_MAILBOX_PASSWORD);
  assert.equal((await apiRequest(freshMailbox, "PATCH", `/api/mailboxes/${m1}`, { canLogin: false })).status, 403);
  assertError(await apiRequest(alice, "POST", `/api/mailboxes/${m1}/password`, { password: "12345" }), 400, "VALIDATION_ERROR");
  assert.deepEqual((await apiRequest(alice, "POST", `/api/mailboxes/${m1}/password`, { password: "new-mail-pass-1" })).body, { ok: true, data: { updated: true, passwordIsDefault: false } });
  const row1 = await dbFirst<{ password_hash: string; auth_version: number }>(env, "SELECT password_hash, auth_version FROM mailboxes WHERE id = ?", m1);
  assert.ok(row1 !== null && row1.password_hash.startsWith("pbkdf2:sha256:") && row1.auth_version === 2);
  assert.deepEqual((await apiOk<any>(freshMailbox, "GET", "/api/session")).authenticated, false);
  assert.equal((await attemptLogin(env, "m1@example.com", TEST_MAILBOX_PASSWORD)).status, 401);
  assert.equal((await attemptLogin(env, "m1@example.com", "new-mail-pass-1")).status, 200);
  assert.equal((await apiRequest(bob, "POST", `/api/mailboxes/${m1}/password`, { password: "hijack-pass-1" })).status, 403);
  assert.deepEqual((await apiRequest(admin, "POST", `/api/mailboxes/${m1}/password`, { password: "admin-set-pass-1" })).body, { ok: true, data: { updated: true, passwordIsDefault: false } });
  assert.equal(await dbValue(env, "SELECT auth_version FROM mailboxes WHERE id = ?", m1), 3);
  assert.equal((await attemptLogin(env, "m1@example.com", "admin-set-pass-1")).status, 200);
  assert.equal((await apiRequest(bob, "POST", `/api/mailboxes/${m1}/reset-password`)).status, 403);
  assert.deepEqual((await apiRequest(alice, "POST", `/api/mailboxes/${m1}/reset-password`)).body, { ok: true, data: { updated: true, canLogin: false, passwordIsDefault: true } });
  assert.deepEqual(await dbFirst(env, "SELECT password_hash, can_login, auth_version FROM mailboxes WHERE id = ?", m1), { password_hash: null, can_login: 0, auth_version: 4 });
  assert.equal((await attemptLogin(env, "m1@example.com", "admin-set-pass-1")).status, 401);
  assert.equal((await attemptLogin(env, "m1@example.com", "m1@example.com")).status, 401);
  assertError(await apiRequest(alice, "PATCH", `/api/mailboxes/${m1}`, { canLogin: true }), 400, "PASSWORD_REQUIRED");
  assert.deepEqual(await dbFirst(env, "SELECT password_hash, can_login, auth_version FROM mailboxes WHERE id = ?", m1), { password_hash: null, can_login: 0, auth_version: 4 });
  assert.equal((await apiRequest(admin, "POST", "/api/mailboxes/99999/reset-password")).status, 404);
});
test("DELETE /api/mailboxes/:id removes R2 EML objects and related D1 rows", async () => {
  const env = await setupMailboxEnv();
  await seedUser(env, "root", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId });
  const m2 = await seedMailbox(env, "m2@example.com", { ownerId: bobId });
  const m3 = await seedMailbox(env, "m3@example.com");
  const key1 = "eml/2026/01/01/m1@example.com/1-a.eml";
  const key2 = "eml/2026/01/01/m1@example.com/2-b.eml";
  await env.MAIL_EML.put(key1, "raw-1");
  await env.MAIL_EML.put(key2, "raw-2");
  await env.MAIL_EML.put("eml/other.eml", "keep");
  const insertMessage = (key: string) => env.TEMP_MAIL_DB.prepare("INSERT INTO messages (mailbox_id, sender, subject, r2_object_key, received_at) VALUES (?, ?, ?, ?, ?)").bind(m1, "s@example.com", "subject", key, Date.now()).run();
  await insertMessage(key1);
  await insertMessage(key2);
  await insertMessage("");
  await env.TEMP_MAIL_DB.prepare("INSERT INTO sent_emails (user_id, mailbox_id, provider, from_addr, to_addrs, subject, created_at, updated_at) VALUES (?, ?, 'resend', ?, ?, ?, ?, ?)").bind(aliceId, m1, "m1@example.com", "t@example.com", "hi", Date.now(), Date.now()).run();
  await env.TEMP_MAIL_DB.prepare("INSERT INTO sent_emails (user_id, mailbox_id, provider, from_addr, to_addrs, subject, created_at, updated_at) VALUES (?, ?, 'resend', ?, ?, ?, ?, ?)").bind(bobId, m2, "m2@example.com", "t@example.com", "keep", Date.now(), Date.now()).run();
  env.MAIL_EML.clearOps();
  const admin = await loginAs(env, "root", TEST_PASSWORD);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  assert.equal((await apiRequest(bob, "DELETE", `/api/mailboxes/${m1}`)).status, 403);
  assert.equal((await apiRequest(alice, "DELETE", `/api/mailboxes/${m3}`)).status, 403);
  assert.equal((await apiRequest(alice, "DELETE", "/api/mailboxes/99999")).status, 404);
  assert.deepEqual((await apiRequest(alice, "DELETE", `/api/mailboxes/${m1}`)).body, { ok: true, data: { deleted: true } });
  const deletedKeys = env.MAIL_EML.ops.filter((op) => op.op === "delete").flatMap((op) => op.keys).sort();
  assert.deepEqual(deletedKeys, [key1, key2]);
  assert.deepEqual([env.MAIL_EML.has(key1), env.MAIL_EML.has(key2), env.MAIL_EML.has("eml/other.eml")], [false, false, true]);
  for (const [table, id] of [["mailboxes WHERE id = ?", m1], ["messages WHERE mailbox_id = ?", m1], ["user_mailboxes WHERE mailbox_id = ?", m1], ["sent_emails WHERE mailbox_id = ?", m1]] as const) {
    assert.equal(await dbValue(env, `SELECT COUNT(*) AS total FROM ${table}`, id), 0, table);
  }
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM sent_emails WHERE mailbox_id = ?", m2), 1);
  assert.deepEqual((await apiRequest(admin, "DELETE", `/api/mailboxes/${m2}`)).body, { ok: true, data: { deleted: true } });
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM mailboxes WHERE id = ?", m2), 0);
});
