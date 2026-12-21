import assert from "node:assert/strict";
import { test } from "node:test";
import { buildEmlObjectKey, deleteEmlObjects, getEmlObject, putEmlObject } from "../worker/lib/r2.ts";
import { getMailboxAccess, viewWindowCutoff } from "../worker/lib/mailboxes.ts";
import { loginAs } from "./harness/app.ts";
import { apiRequest, rejectsWithCode, seedMailbox, seedUser, setupMailboxEnv, TEST_PASSWORD } from "./harness/mailboxes.ts";

test("EML object keys, put/get, and chunked delete follow the R2 contract", async () => {
  const env = await setupMailboxEnv();
  const timestamp = Date.UTC(2026, 0, 2, 3, 4, 5);
  assert.equal(buildEmlObjectKey("A+B@Example.com", timestamp, "fixed-uuid"), `eml/2026/01/02/ab@example.com/${timestamp}-fixed-uuid.eml`);
  assert.match(buildEmlObjectKey("x@example.com", timestamp), new RegExp(`^eml/2026/01/02/x@example\\.com/${timestamp}-[0-9a-f-]{36}\\.eml$`));
  await putEmlObject(env.MAIL_EML, "eml/p.eml", new TextEncoder().encode("hello"));
  const putOp = env.MAIL_EML.ops.at(-1);
  assert.deepEqual([putOp?.op, putOp?.contentType, putOp?.size], ["put", "message/rfc822", 5]);
  const bytes = await getEmlObject(env.MAIL_EML, "eml/p.eml");
  assert.equal(bytes === null ? "" : new TextDecoder().decode(bytes), "hello");
  assert.equal(await getEmlObject(env.MAIL_EML, "eml/missing.eml"), null);
  env.MAIL_EML.clearOps();
  assert.equal(await getEmlObject(env.MAIL_EML, ""), null);
  assert.deepEqual(env.MAIL_EML.ops, []);

  const keys = [...Array.from({ length: 1200 }, (_, index) => `eml/chunk-${index}.eml`), "", "eml/chunk-0.eml"];
  await deleteEmlObjects(env.MAIL_EML, keys);
  const deleteOps = env.MAIL_EML.ops.filter((op) => op.op === "delete");
  assert.deepEqual(deleteOps.map((op) => op.keys.length), [500, 500, 200]);
  const deletedKeys = deleteOps.flatMap((op) => op.keys);
  assert.equal(deletedKeys.length, 1200);
  assert.equal(deletedKeys.includes(""), false);
  assert.equal(new Set(deletedKeys).size, 1200);
});

test("DELETE /api/mailboxes/:id returns 500 and keeps D1 rows when R2 delete fails", async () => {
  const env = await setupMailboxEnv();
  const aliceId = await seedUser(env, "alice");
  const m1 = await seedMailbox(env, "m1@example.com", { ownerId: aliceId });
  await env.TEMP_MAIL_DB.prepare("INSERT INTO messages (mailbox_id, sender, subject, r2_object_key, received_at) VALUES (?, ?, ?, ?, ?)").bind(m1, "s@example.com", "hi", "eml/k.eml", Date.now()).run();
  await env.MAIL_EML.put("eml/k.eml", "raw");
  env.MAIL_EML.delete = async () => {
    throw new Error("r2 boom");
  };
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const response = await apiRequest(alice, "DELETE", `/api/mailboxes/${m1}`);
  assert.deepEqual([response.status, response.body], [500, { ok: false, error: { code: "INTERNAL_ERROR", message: "服务器内部错误" } }]);
  for (const table of ["mailboxes WHERE id = ?", "messages WHERE mailbox_id = ?", "user_mailboxes WHERE mailbox_id = ?"]) {
    assert.equal(await env.TEMP_MAIL_DB.prepare(`SELECT COUNT(*) AS total FROM ${table}`).bind(m1).first<number>("total"), 1, table);
  }
  assert.equal(env.MAIL_EML.has("eml/k.eml"), true);
});

test("getMailboxAccess enforces owner, admin, and mailbox boundaries with view windows", async () => {
  const env = await setupMailboxEnv();
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  const bobId = await seedUser(env, "bob");
  const mAlice = await seedMailbox(env, "a@example.com", { ownerId: aliceId });
  const mBob = await seedMailbox(env, "b@example.com", { ownerId: bobId, viewWindowHours: 48 });
  const mUnowned = await seedMailbox(env, "u@example.com", { viewWindowHours: 0 });
  const mAdmin = await seedMailbox(env, "root@example.com", { ownerId: adminId });
  const aliceSession = { role: "user" as const, userId: aliceId, username: "alice", canSend: false, mailboxLimit: 10, authVersion: 0 };
  const adminSession = { role: "admin" as const, userId: adminId, username: "admin", canSend: true, mailboxLimit: 9999, authVersion: 0 };
  const mailboxSession = { role: "mailbox" as const, mailboxId: mAlice, mailboxAddress: "a@example.com", authVersion: 0, viewWindowHours: null, passwordIsDefault: true };
  const db = env.TEMP_MAIL_DB;

  const access = await getMailboxAccess(db, aliceSession, "A@Example.com");
  assert.deepEqual([access.mailbox.id, access.viewWindowHours], [mAlice, null]);
  assert.equal((await getMailboxAccess(db, aliceSession, mAlice)).mailbox.address, "a@example.com");
  const adminAccess = await getMailboxAccess(db, adminSession, mAdmin);
  assert.deepEqual([adminAccess.mailbox.id, adminAccess.viewWindowHours], [mAdmin, null]);
  // 无权访问与不存在统一 404：不能借状态码或 message 确认他人邮箱是否存在。
  const notFound = { status: 404, code: "NOT_FOUND", message: "邮箱不存在" };
  await assert.rejects(getMailboxAccess(db, aliceSession, mBob), notFound);
  await assert.rejects(getMailboxAccess(db, aliceSession, mUnowned), notFound);
  await assert.rejects(getMailboxAccess(db, aliceSession, mAdmin), notFound);
  await assert.rejects(getMailboxAccess(db, adminSession, mBob), notFound);
  await assert.rejects(getMailboxAccess(db, adminSession, mUnowned), notFound);
  await assert.rejects(getMailboxAccess(db, aliceSession, "missing@example.com"), notFound);

  assert.equal((await getMailboxAccess(db, mailboxSession, mAlice)).viewWindowHours, 24);
  const bobMailboxSession = { ...mailboxSession, mailboxId: mBob, mailboxAddress: "b@example.com" };
  assert.equal((await getMailboxAccess(db, bobMailboxSession, "b@example.com")).viewWindowHours, 48);
  const unownedMailboxSession = { ...mailboxSession, mailboxId: mUnowned, mailboxAddress: "u@example.com" };
  assert.equal((await getMailboxAccess(db, unownedMailboxSession, mUnowned)).viewWindowHours, 0);
  await assert.rejects(getMailboxAccess(db, bobMailboxSession, mAlice), notFound);
  await rejectsWithCode(getMailboxAccess(db, mailboxSession, 99999), "NOT_FOUND");
  await db.prepare("UPDATE settings SET value = 0 WHERE key = ?").bind("default_view_window_hours").run();
  assert.equal((await getMailboxAccess(db, mailboxSession, mAlice)).viewWindowHours, 0);

  const now = 1_000_000_000_000;
  assert.deepEqual(
    [viewWindowCutoff(null, now), viewWindowCutoff(0, now), viewWindowCutoff(24, now), viewWindowCutoff(48, now)],
    [null, null, now - 86_400_000, now - 172_800_000],
  );
});
