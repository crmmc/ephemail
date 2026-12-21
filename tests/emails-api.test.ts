import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApp, jsonRequest, loginAs } from "./harness/app.ts";
import { HOUR_MS, HTML_EML, RAW_EML, deletedKeys, seedMessage, seedRaw, setCounts, type ListPage } from "./harness/emails.ts";
import { apiOk, apiRequest, assertError, dbValue, seedMailbox, seedUser, setupMailboxEnv, TEST_MAILBOX_PASSWORD, TEST_PASSWORD } from "./harness/mailboxes.ts";

test("GET /api/emails paginates with id cursors, supports after_id polling, and validates input", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId });
  await seedMailbox(env, "m2@example.com", { ownerId: bobId });
  const base = Date.now() - 10_000;
  const ids: number[] = [];
  for (let index = 1; index <= 5; index += 1) {
    ids.push(await seedMessage(env, m1, { subject: `S${index}`, preview: `preview-${index}`, receivedAt: base + index * 1000 }));
  }
  await setCounts(env, m1, 5, 5);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const step = (query: string) => apiOk<ListPage>(alice, "GET", `/api/emails?${query}`);

  const all = await step("mailbox=m1@example.com");
  assert.deepEqual(all.items.map((item) => item.id), ids);
  assert.deepEqual([all.nextAfterId, all.nextBeforeId, all.hasMoreBefore, all.hasMoreAfter], [ids[4], ids[0], false, false]);
  assert.deepEqual(all.items[0], {
    id: ids[0], mailbox: "m1@example.com", sender: "sender@example.com", senderName: null, subject: "S1",
    preview: "preview-1", code: null, receivedAt: base + 1000, isRead: false,
  });
  const latest = await step("mailbox=M1@EXAMPLE.COM&limit=2");
  assert.deepEqual(latest.items.map((item) => item.id), [ids[3], ids[4]]);
  assert.deepEqual([latest.nextAfterId, latest.nextBeforeId, latest.hasMoreBefore, latest.hasMoreAfter, latest.items[0].mailbox], [ids[4], ids[3], true, false, "m1@example.com"]);
  const older = await step(`mailbox=m1@example.com&before_id=${ids[3]}&limit=2`);
  assert.deepEqual(older.items.map((item) => item.id), [ids[1], ids[2]]);
  assert.deepEqual([older.nextAfterId, older.nextBeforeId, older.hasMoreBefore, older.hasMoreAfter], [ids[2], ids[1], true, false]);
  const oldest = await step(`mailbox=m1@example.com&before_id=${ids[1]}&limit=2`);
  assert.deepEqual([oldest.items.map((item) => item.id), oldest.nextAfterId, oldest.nextBeforeId, oldest.hasMoreBefore, oldest.hasMoreAfter], [[ids[0]], ids[0], ids[0], false, false]);
  const empty = await step(`mailbox=m1@example.com&after_id=${ids[4]}`);
  assert.deepEqual([empty.items, empty.nextAfterId, empty.nextBeforeId, empty.hasMoreBefore, empty.hasMoreAfter], [[], ids[4], null, false, false]);
  const fresh = await seedMessage(env, m1, { subject: "S6", receivedAt: base + 6000 });
  const polled = await step(`mailbox=m1@example.com&after_id=${ids[4]}`);
  assert.deepEqual([polled.items.map((item) => item.id), polled.nextAfterId, polled.hasMoreAfter], [[fresh], fresh, false]);
  assert.deepEqual((await step("mailbox=m1@example.com&after_id=0&limit=2")).items.map((item) => item.id), [ids[4], fresh]);
  const extraA = await seedMessage(env, m1, { subject: "S7", receivedAt: base + 7000 });
  const extraB = await seedMessage(env, m1, { subject: "S8", receivedAt: base + 8000 });
  const firstPage = await step(`mailbox=m1@example.com&after_id=${ids[4]}&limit=2`);
  assert.deepEqual([firstPage.items.map((item) => item.id), firstPage.nextAfterId, firstPage.hasMoreAfter], [[fresh, extraA], extraA, true]);
  const secondPage = await step(`mailbox=m1@example.com&after_id=${extraA}&limit=2`);
  assert.deepEqual([secondPage.items.map((item) => item.id), secondPage.nextAfterId, secondPage.hasMoreAfter], [[extraB], extraB, false]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ? AND is_read = 1", m1), 0);

  for (const query of ["", "mailbox=bad", "mailbox=m1@example.com&limit=0", "mailbox=m1@example.com&limit=201",
    "mailbox=m1@example.com&after_id=abc", `mailbox=m1@example.com&after_id=${ids[1]}&before_id=${ids[4]}`, "mailbox=m1@example.com&before_id=0"]) {
    assertError(await apiRequest(alice, "GET", `/api/emails?${query}`), 400, "VALIDATION_ERROR");
  }
  const foreignMailbox = await apiRequest(alice, "GET", "/api/emails?mailbox=m2@example.com");
  const missingMailbox = await apiRequest(alice, "GET", "/api/emails?mailbox=missing@example.com");
  assertError(foreignMailbox, 404, "NOT_FOUND");
  assertError(missingMailbox, 404, "NOT_FOUND");
  assert.deepEqual(foreignMailbox.body, missingMailbox.body);
  assertError(await apiRequest(createTestApp(env), "GET", "/api/emails?mailbox=m1@example.com"), 401, "UNAUTHORIZED");
});

test("POST /api/emails/:id/read marks read once and detail never writes is_read", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId });
  const first = await seedMessage(env, m1, { code: "482913" });
  const second = await seedMessage(env, m1);
  await setCounts(env, m1, 2, 2);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const unread = () => dbValue(env, "SELECT unread_count FROM mailboxes WHERE id = ?", m1);

  assert.equal((await apiOk<any>(alice, "GET", `/api/emails/${first}`)).isRead, false);
  assert.deepEqual([await dbValue(env, "SELECT is_read FROM messages WHERE id = ?", first), await unread()], [0, 2]);
  assert.deepEqual(await apiOk<any>(alice, "POST", `/api/emails/${first}/read`), { id: first, isRead: true });
  assert.deepEqual([await dbValue(env, "SELECT is_read FROM messages WHERE id = ?", first), await unread()], [1, 1]);
  assert.deepEqual(await apiOk<any>(alice, "POST", `/api/emails/${first}/read`), { id: first, isRead: true });
  assert.equal(await unread(), 1);
  assert.equal((await apiOk<any>(alice, "GET", `/api/emails/${first}`)).isRead, true);
  assert.equal(await dbValue(env, "SELECT is_read FROM messages WHERE id = ?", second), 0);
  assertError(await apiRequest(alice, "POST", "/api/emails/99999/read"), 404, "NOT_FOUND");
  assertError(await apiRequest(alice, "POST", "/api/emails/abc/read"), 400, "VALIDATION_ERROR");
  assertError(await apiRequest(createTestApp(env), "POST", `/api/emails/${second}/read`), 401, "UNAUTHORIZED");
});

test("GET /api/emails/:id parses raw EML from R2 and tolerates missing objects", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId });
  const now = Date.now();
  const textKey = await seedRaw(env, "m1@example.com", "text-uuid", RAW_EML, now);
  const htmlKey = await seedRaw(env, "m1@example.com", "html-uuid", HTML_EML, now);
  const textMsg = await seedMessage(env, m1, {
    key: textKey, sender: "sender@example.com", senderName: "Sender Name", toAddrs: "dest@example.com",
    subject: "Your verification code", code: "482913", preview: "Your verification code is 482913.", receivedAt: now,
  });
  const htmlMsg = await seedMessage(env, m1, { key: htmlKey });
  const missingMsg = await seedMessage(env, m1, { key: "eml/2026/01/01/m1@example.com/missing.eml" });
  const emptyKeyMsg = await seedMessage(env, m1, { key: "" });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  env.MAIL_EML.clearOps();

  assert.deepEqual(await apiOk<any>(alice, "GET", `/api/emails/${textMsg}`), {
    id: textMsg, mailbox: "m1@example.com", sender: "sender@example.com", senderName: "Sender Name",
    subject: "Your verification code", preview: "Your verification code is 482913.", code: "482913",
    receivedAt: now, isRead: false, to: "dest@example.com", text: "Your verification code is 482913.\n", html: "", hasRaw: true,
  });
  assert.deepEqual(env.MAIL_EML.ops, [{ op: "get", key: textKey, found: true }]);
  const htmlDetail = await apiOk<any>(alice, "GET", `/api/emails/${htmlMsg}`);
  assert.deepEqual([htmlDetail.html.includes("<p>Hello"), htmlDetail.text, htmlDetail.hasRaw], [true, "", true]);
  const missing = await apiOk<any>(alice, "GET", `/api/emails/${missingMsg}`);
  assert.deepEqual([missing.text, missing.html, missing.hasRaw], ["", "", false]);
  env.MAIL_EML.clearOps();
  const emptyKey = await apiOk<any>(alice, "GET", `/api/emails/${emptyKeyMsg}`);
  assert.deepEqual([emptyKey.text, emptyKey.html, emptyKey.hasRaw, env.MAIL_EML.ops], ["", "", false, []]);
  assertError(await apiRequest(alice, "GET", "/api/emails/abc"), 400, "VALIDATION_ERROR");
  assertError(await apiRequest(alice, "GET", "/api/emails/0"), 400, "VALIDATION_ERROR");
  assertError(await apiRequest(alice, "GET", "/api/emails/99999"), 404, "NOT_FOUND");
  assertError(await apiRequest(createTestApp(env), "GET", `/api/emails/${textMsg}`), 401, "UNAUTHORIZED");
});

test("GET /api/emails/:id/raw returns binary EML and 404 when raw is missing", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId });
  await seedMailbox(env, "m2@example.com", { ownerId: bobId });
  const key = await seedRaw(env, "m1@example.com", "raw-uuid", RAW_EML);
  const msg = await seedMessage(env, m1, { key });
  const missing = await seedMessage(env, m1, { key: "eml/missing.eml" });
  const emptyKey = await seedMessage(env, m1, { key: "" });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);

  const response = await alice.request(`/api/emails/${msg}/raw`);
  assert.deepEqual([response.status, response.headers.get("content-type"), response.headers.get("content-disposition"), await response.text()], [
    200, "message/rfc822", `attachment; filename="${msg}.eml"`, RAW_EML,
  ]);
  assertError(await jsonRequest(alice, `/api/emails/${missing}/raw`), 404, "NOT_FOUND");
  assertError(await jsonRequest(alice, `/api/emails/${emptyKey}/raw`), 404, "NOT_FOUND");
  assertError(await jsonRequest(bob, `/api/emails/${msg}/raw`), 404, "NOT_FOUND");
  assertError(await jsonRequest(alice, "/api/emails/abc/raw"), 400, "VALIDATION_ERROR");
  assertError(await jsonRequest(createTestApp(env), `/api/emails/${msg}/raw`), 401, "UNAUTHORIZED");
});

test("mailbox sessions only read mail inside the effective view window", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const mWin = await seedMailbox(env, "win@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const mOpen = await seedMailbox(env, "open@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD, viewWindowHours: 0 });
  const now = Date.now();
  const oldKey = await seedRaw(env, "win@example.com", "old-uuid", RAW_EML, now - 25 * HOUR_MS);
  const oldMsg = await seedMessage(env, mWin, { key: oldKey, receivedAt: now - 25 * HOUR_MS });
  const recentMsg = await seedMessage(env, mWin, { receivedAt: now - 60_000 });
  const oldOpenMsg = await seedMessage(env, mOpen, { receivedAt: now - 100 * HOUR_MS });
  await setCounts(env, mWin, 2, 2);
  const winSession = await loginAs(env, "win@example.com", TEST_MAILBOX_PASSWORD);
  const openSession = await loginAs(env, "open@example.com", TEST_MAILBOX_PASSWORD);

  const list = await apiOk<ListPage>(winSession, "GET", "/api/emails?mailbox=win@example.com");
  assert.deepEqual(list.items.map((item) => item.id), [recentMsg]);
  for (const call of [
    () => apiRequest(winSession, "GET", `/api/emails/${oldMsg}`),
    () => apiRequest(winSession, "POST", `/api/emails/${oldMsg}/read`),
    () => jsonRequest(winSession, `/api/emails/${oldMsg}/raw`),
    () => apiRequest(winSession, "DELETE", `/api/emails/${oldMsg}`),
  ]) {
    assertError(await call(), 404, "NOT_FOUND");
  }
  assert.equal(await dbValue(env, "SELECT COUNT(*) AS total FROM messages WHERE id = ?", oldMsg), 1);
  assert.equal((await apiOk<any>(winSession, "GET", `/api/emails/${recentMsg}`)).id, recentMsg);
  assert.deepEqual((await apiRequest(winSession, "DELETE", `/api/emails/${recentMsg}`)).body, { ok: true, data: { deleted: true } });

  assert.deepEqual((await apiOk<ListPage>(openSession, "GET", "/api/emails?mailbox=open@example.com")).items.map((item) => item.id), [oldOpenMsg]);
  assert.equal((await apiOk<any>(openSession, "GET", `/api/emails/${oldOpenMsg}`)).id, oldOpenMsg);
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = 0 WHERE key = 'default_view_window_hours'").run();
  const widened = await apiOk<ListPage>(winSession, "GET", "/api/emails?mailbox=win@example.com");
  assert.deepEqual(widened.items.map((item) => item.id), [oldMsg]);
});

test("DELETE /api/emails/:id removes R2 object, message row, and updates counters", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId });
  await seedMailbox(env, "m2@example.com", { ownerId: bobId });
  const unreadKey = "eml/2026/01/01/m1@example.com/unread.eml";
  const readKey = "eml/2026/01/01/m1@example.com/read.eml";
  await env.MAIL_EML.put(unreadKey, "raw-unread");
  await env.MAIL_EML.put(readKey, "raw-read");
  const unreadMsg = await seedMessage(env, m1, { key: unreadKey, isRead: false });
  const readMsg = await seedMessage(env, m1, { key: readKey, isRead: true });
  const noKeyMsg = await seedMessage(env, m1, { key: "", isRead: false });
  await setCounts(env, m1, 3, 2);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const counts = async () => [
    await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", m1),
    await dbValue(env, "SELECT unread_count FROM mailboxes WHERE id = ?", m1),
  ];
  env.MAIL_EML.clearOps();

  assert.deepEqual((await apiRequest(alice, "DELETE", `/api/emails/${unreadMsg}`)).body, { ok: true, data: { deleted: true } });
  assert.deepEqual([deletedKeys(alice), env.MAIL_EML.has(unreadKey), env.MAIL_EML.has(readKey), await counts(), await dbValue(env, "SELECT COUNT(*) AS total FROM messages WHERE id = ?", unreadMsg)], [
    [unreadKey], false, true, [2, 1], 0,
  ]);
  assert.deepEqual((await apiRequest(alice, "DELETE", `/api/emails/${readMsg}`)).body, { ok: true, data: { deleted: true } });
  assert.deepEqual([deletedKeys(alice), await counts()], [[readKey, unreadKey], [1, 1]]);
  env.MAIL_EML.clearOps();
  assert.deepEqual((await apiRequest(alice, "DELETE", `/api/emails/${noKeyMsg}`)).body, { ok: true, data: { deleted: true } });
  assert.deepEqual([deletedKeys(alice), await counts()], [[], [0, 0]]);
  assertError(await apiRequest(bob, "DELETE", `/api/emails/${readMsg}`), 404, "NOT_FOUND");
  assertError(await apiRequest(alice, "DELETE", "/api/emails/99999"), 404, "NOT_FOUND");
  assertError(await apiRequest(alice, "DELETE", "/api/emails/abc"), 400, "VALIDATION_ERROR");
  assertError(await apiRequest(createTestApp(env), "DELETE", "/api/emails/1"), 401, "UNAUTHORIZED");

  const failKey = "eml/2026/01/01/m1@example.com/fail.eml";
  await env.MAIL_EML.put(failKey, "raw-fail");
  const failMsg = await seedMessage(env, m1, { key: failKey, isRead: false });
  await setCounts(env, m1, 1, 1);
  env.MAIL_EML.delete = async () => {
    throw new Error("r2 boom");
  };
  const failed = await apiRequest(alice, "DELETE", `/api/emails/${failMsg}`);
  assert.deepEqual([failed.status, failed.body], [500, { ok: false, error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } }]);
  assert.deepEqual([await dbValue(env, "SELECT COUNT(*) AS total FROM messages WHERE id = ?", failMsg), env.MAIL_EML.has(failKey), await counts()], [1, true, [1, 1]]);
});

test("DELETE /api/emails?mailbox= clears only owned mailbox mail and R2 objects", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const m2 = await seedMailbox(env, "m2@example.com", { ownerId: bobId });
  const keys = ["eml/m1-1.eml", "eml/m1-2.eml"];
  for (const key of [...keys, "eml/m2-1.eml"]) await env.MAIL_EML.put(key, "raw");
  await seedMessage(env, m1, { key: keys[0], isRead: false });
  await seedMessage(env, m1, { key: keys[1], isRead: true });
  await seedMessage(env, m1, { key: "", isRead: false });
  await seedMessage(env, m2, { key: "eml/m2-1.eml", isRead: false });
  await setCounts(env, m1, 3, 2);
  await setCounts(env, m2, 1, 1);
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const mailbox = await loginAs(env, "m1@example.com", TEST_MAILBOX_PASSWORD);
  env.MAIL_EML.clearOps();

  assert.deepEqual((await apiRequest(alice, "DELETE", "/api/emails?mailbox=M1@Example.com")).body, { ok: true, data: { deletedCount: 3 } });
  assert.deepEqual(deletedKeys(alice), keys);
  assert.deepEqual([env.MAIL_EML.has(keys[0]), env.MAIL_EML.has(keys[1]), env.MAIL_EML.has("eml/m2-1.eml")], [false, false, true]);
  assert.deepEqual(await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", m1), 0);
  assert.deepEqual(await dbValue(env, "SELECT unread_count FROM mailboxes WHERE id = ?", m1), 0);
  assert.deepEqual([await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", m2), await dbValue(env, "SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ?", m2)], [1, 1]);

  // 单邮箱会话没有清空权限（角色不足仍是 403）；bob 清空他人邮箱与清空不存在的邮箱返回同一个 404。
  assertError(await apiRequest(mailbox, "DELETE", "/api/emails?mailbox=m1@example.com"), 403, "FORBIDDEN");
  const foreignClear = await apiRequest(bob, "DELETE", "/api/emails?mailbox=m1@example.com");
  const missingClear = await apiRequest(alice, "DELETE", "/api/emails?mailbox=missing@example.com");
  assertError(foreignClear, 404, "NOT_FOUND");
  assertError(missingClear, 404, "NOT_FOUND");
  assert.deepEqual(foreignClear.body, missingClear.body);
  assertError(await apiRequest(alice, "DELETE", "/api/emails"), 400, "VALIDATION_ERROR");

  const failKey = "eml/m1-fail.eml";
  await env.MAIL_EML.put(failKey, "raw");
  await seedMessage(env, m1, { key: failKey, isRead: false });
  await setCounts(env, m1, 1, 1);
  env.MAIL_EML.delete = async () => {
    throw new Error("r2 boom");
  };
  assertError(await apiRequest(alice, "DELETE", "/api/emails?mailbox=m1@example.com"), 500, "INTERNAL_ERROR");
  assert.deepEqual([await dbValue(env, "SELECT COUNT(*) AS total FROM messages WHERE mailbox_id = ?", m1), env.MAIL_EML.has(failKey), await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", m1), await dbValue(env, "SELECT unread_count FROM mailboxes WHERE id = ?", m1)], [1, true, 1, 1]);
});

test("admins and other users cannot read, download, read-mark, or delete foreign mailbox email", async () => {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const mAlice = await seedMailbox(env, "a@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const mBob = await seedMailbox(env, "b@example.com", { ownerId: bobId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const mAdmin = await seedMailbox(env, "root@example.com", { ownerId: adminId });
  const aliceKey = await seedRaw(env, "a@example.com", "a-uuid", RAW_EML);
  const bobKey = await seedRaw(env, "b@example.com", "b-uuid", RAW_EML);
  const aliceMsg = await seedMessage(env, mAlice, { key: aliceKey });
  const bobMsg = await seedMessage(env, mBob, { key: bobKey });
  const adminMsg = await seedMessage(env, mAdmin, { key: await seedRaw(env, "root@example.com", "root-uuid", RAW_EML) });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const mailbox = await loginAs(env, "a@example.com", TEST_MAILBOX_PASSWORD);

  for (const response of [
    await apiRequest(admin, "GET", "/api/emails?mailbox=a@example.com"),
    await apiRequest(admin, "GET", `/api/emails/${aliceMsg}`),
    await apiRequest(admin, "POST", `/api/emails/${aliceMsg}/read`),
    await apiRequest(admin, "DELETE", `/api/emails/${aliceMsg}`),
    await apiRequest(admin, "DELETE", "/api/emails?mailbox=a@example.com"),
    await jsonRequest(admin, `/api/emails/${aliceMsg}/raw`),
  ]) assertError(response, 404, "NOT_FOUND");
  assert.deepEqual((await apiOk<ListPage>(admin, "GET", "/api/emails?mailbox=root@example.com")).items.map((item) => item.id), [adminMsg]);
  assert.equal((await apiOk<any>(admin, "GET", `/api/emails/${adminMsg}`)).hasRaw, true);
  // 他人的邮件与不存在的邮件返回同一个 404 响应，不能借 message 差异确认邮件 id 是否存在。
  const foreignMessage = await apiRequest(admin, "GET", `/api/emails/${aliceMsg}`);
  const missingMessage = await apiRequest(admin, "GET", "/api/emails/99999");
  assertError(missingMessage, 404, "NOT_FOUND");
  assert.deepEqual(foreignMessage.body, missingMessage.body);

  assertError(await apiRequest(bob, "GET", "/api/emails?mailbox=a@example.com"), 404, "NOT_FOUND");
  assertError(await apiRequest(bob, "GET", `/api/emails/${aliceMsg}`), 404, "NOT_FOUND");
  assertError(await apiRequest(bob, "DELETE", `/api/emails/${aliceMsg}`), 404, "NOT_FOUND");
  assert.deepEqual((await apiOk<ListPage>(mailbox, "GET", "/api/emails?mailbox=a@example.com")).items.map((item) => item.id), [aliceMsg]);
  assertError(await apiRequest(mailbox, "GET", "/api/emails?mailbox=b@example.com"), 404, "NOT_FOUND");
  assertError(await apiRequest(mailbox, "GET", `/api/emails/${bobMsg}`), 404, "NOT_FOUND");
  assertError(await jsonRequest(mailbox, `/api/emails/${bobMsg}/raw`), 404, "NOT_FOUND");
  assertError(await apiRequest(mailbox, "DELETE", `/api/emails/${bobMsg}`), 404, "NOT_FOUND");
  // 单邮箱会话没有清空权限：这是角色不足，保持 403。
  assertError(await apiRequest(mailbox, "DELETE", "/api/emails?mailbox=a@example.com"), 403, "FORBIDDEN");
  assert.deepEqual([await dbValue(env, "SELECT is_read FROM messages WHERE id = ?", aliceMsg), env.MAIL_EML.has(aliceKey), env.MAIL_EML.has(bobKey)], [0, true, true]);
});
