import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApp, loginAs } from "./harness/app.ts";
import { TEST_MAILBOX_PASSWORD, TEST_PASSWORD, apiOk, apiRequest, assertError, dbFirst, dbValue, seedMailbox } from "./harness/mailboxes.ts";
import { jsonResponse, seedSent, setupSending, withGlobalFetch } from "./harness/send.ts";

test("POST /api/send enforces permissions, sender ownership and input validation", async () => {
  const { env } = await setupSending({ RESEND_API_KEY: "re_single" });
  assertError(await apiRequest(createTestApp(env), "POST", "/api/send", {}), 401, "UNAUTHORIZED");
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  assertError(await apiRequest(bob, "POST", "/api/send", {}), 403, "FORBIDDEN");
  const valid = { from: "bob@example.com", to: "to@example.net", subject: "Hi", text: "body" };
  assertError(await apiRequest(bob, "POST", "/api/send", valid), 403, "FORBIDDEN");
  const mailboxUser = await loginAs(env, "alice@example.com", TEST_MAILBOX_PASSWORD);
  assertError(await apiRequest(mailboxUser, "POST", "/api/send", { ...valid, from: "alice@example.com" }), 403, "FORBIDDEN");
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  // 以他人邮箱为发件人与以不存在的邮箱为发件人返回同一个 404。
  const foreignSender = await apiRequest(alice, "POST", "/api/send", { ...valid, from: "bob@example.com" });
  const missingSender = await apiRequest(alice, "POST", "/api/send", { ...valid, from: "none@example.com" });
  assertError(foreignSender, 404, "NOT_FOUND");
  assertError(missingSender, 404, "NOT_FOUND");
  assert.deepEqual(foreignSender.body, missingSender.body);
  assertError(await apiRequest(alice, "POST", "/api/send", []), 400, "VALIDATION_ERROR");
  const invalidBodies = [
    {}, { ...valid, from: "bad" }, { ...valid, from: 1 }, { ...valid, to: "" }, { ...valid, to: [] }, { ...valid, to: "bad" },
    { ...valid, to: [1] }, { ...valid, fromName: 12 }, { ...valid, subject: "  " }, { ...valid, subject: 1 },
    { ...valid, text: "", html: "" }, { ...valid, text: 1 }, { ...valid, scheduledAt: "soon" },
    { ...valid, scheduledAt: 0 }, { ...valid, scheduledAt: 1.5 }, { ...valid, extra: true },
  ];
  for (const body of invalidBodies) assertError(await apiRequest(alice, "POST", "/api/send", body), 400, "VALIDATION_ERROR");
});

test("POST /api/send calls the resolved provider and persists scheduling and failures", async () => {
  const { env, aliceId, aliceMailboxId } = await setupSending({ RESEND_API_KEY: "re_single" });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const before = Date.now();
  const scheduledMs = 1_800_000_000_000;
  await withGlobalFetch(
    (call) => {
      const body = call.body as { subject?: string };
      if (body.subject === "fail") return jsonResponse({ message: "upstream boom" }, 500);
      return jsonResponse({ id: body.subject === "scheduled" ? "re_sched" : "re_msg_1" });
    },
    async (calls) => {
      const sentResult = await apiOk<any>(alice, "POST", "/api/send", {
        from: "Alice@Example.com", fromName: " Alice ", to: "Friend@Example.net",
        subject: " Hello ", text: "Hi there", html: "<p>Hello</p>",
      });
      assert.deepEqual(Object.keys(sentResult).sort(), ["providerMessageId", "sent"]);
      assert.equal(sentResult.providerMessageId, "re_msg_1");
      const sent = sentResult.sent;
      assert.deepEqual(Object.keys(sent).sort(), [
        "createdAt", "fromName", "html", "id", "mailbox", "preview", "provider",
        "providerMessageId", "scheduledAt", "status", "subject", "text", "to",
      ]);
      assert.deepEqual(
        [sent.mailbox, sent.fromName, sent.to, sent.subject, sent.preview, sent.status, sent.provider, sent.scheduledAt, sent.text, sent.html, sent.providerMessageId],
        ["alice@example.com", "Alice", "friend@example.net", "Hello", "Hi there", "delivered", "resend", null, "Hi there", "<p>Hello</p>", "re_msg_1"],
      );
      assert.ok(Number.isSafeInteger(sent.createdAt) && sent.createdAt >= before && sent.createdAt <= Date.now());
      assert.equal(calls.length, 1);
      assert.deepEqual([calls[0].url, calls[0].headers.authorization], ["https://api.resend.com/emails", "Bearer re_single"]);
      assert.deepEqual(calls[0].body, {
        from: "Alice <alice@example.com>", to: ["friend@example.net"], subject: "Hello", text: "Hi there", html: "<p>Hello</p>",
      });
      const row = await dbFirst<any>(env, "SELECT * FROM sent_emails WHERE id = ?", sent.id);
      assert.ok(row);
      assert.deepEqual(
        [
          row.user_id, row.mailbox_id, row.provider, row.provider_message_id, row.from_name, row.from_addr, row.to_addrs,
          row.subject, row.preview, row.html_content, row.text_content, row.status, row.scheduled_at, row.created_at, row.updated_at,
        ],
        [
          aliceId, aliceMailboxId, "resend", "re_msg_1", "Alice", "alice@example.com", "friend@example.net", "Hello",
          "Hi there", "<p>Hello</p>", "Hi there", "delivered", null, sent.createdAt, sent.createdAt,
        ],
      );
      const scheduled = await apiOk<any>(alice, "POST", "/api/send", {
        from: "alice@example.com", to: "friend@example.net", subject: "scheduled", text: "later", scheduledAt: scheduledMs,
      });
      assert.deepEqual([scheduled.sent.status, scheduled.sent.scheduledAt, scheduled.providerMessageId], ["queued", scheduledMs, "re_sched"]);
      assert.equal((calls[1].body as Record<string, unknown>).scheduled_at, new Date(scheduledMs).toISOString());
      assert.equal(await dbValue(env, "SELECT scheduled_at FROM sent_emails WHERE id = ?", scheduled.sent.id), scheduledMs);
      assert.equal(await dbValue(env, "SELECT status FROM sent_emails WHERE id = ?", scheduled.sent.id), "queued");
      const countBefore = await dbValue<number>(env, "SELECT COUNT(*) AS total FROM sent_emails");
      const failed = await apiRequest(alice, "POST", "/api/send", {
        from: "alice@example.com", to: "friend@example.net", subject: "fail", text: "x",
      });
      assertError(failed, 500, "INTERNAL_ERROR");
      assert.equal(JSON.stringify(failed.body).includes("re_single"), false);
      assert.equal(await dbValue<number>(env, "SELECT COUNT(*) AS total FROM sent_emails"), countBefore);
    },
  );
});

test("POST /api/send lets admin send from an external address with null mailbox_id", async () => {
  const { env, adminId } = await setupSending({ RESEND_API_KEY: "re_single" });
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  await withGlobalFetch(
    () => jsonResponse({ id: "re_ext" }),
    async (calls) => {
      const result = await apiOk<any>(admin, "POST", "/api/send", {
        from: "external@outside.org", fromName: "External", to: "to@example.net", subject: "Hi", text: "body",
      });
      assert.deepEqual([result.sent.mailbox, result.sent.provider, result.providerMessageId], ["external@outside.org", "resend", "re_ext"]);
      const row = await dbFirst<any>(env, "SELECT user_id, mailbox_id FROM sent_emails WHERE id = ?", result.sent.id);
      assert.deepEqual([row.user_id, row.mailbox_id], [adminId, null]);
      assert.deepEqual(calls[0].body, { from: "External <external@outside.org>", to: ["to@example.net"], subject: "Hi", text: "body" });
    },
  );
});

test("POST /api/send returns 503 PROVIDER_NOT_CONFIGURED when no provider matches", async () => {
  const { env } = await setupSending({
    RESEND_API_KEY: "", SENDFLARE_API_KEY: "other.org=sf", CYBERPERSONS_API_KEY: '{"third.org":"cp"}',
  });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch(
    () => {
      throw new Error("fetch must not be called");
    },
    async (calls) => {
      const response = await apiRequest(alice, "POST", "/api/send", {
        from: "alice@example.com", to: "to@example.net", subject: "Hi", text: "body",
      });
      assertError(response, 503, "PROVIDER_NOT_CONFIGURED");
      assert.equal(calls.length, 0);
    },
  );
});

test("POST /api/send/batch validates count/from and returns per-item results", async () => {
  const { env, aliceId, aliceMailboxId } = await setupSending({
    RESEND_API_KEY: "example.com=re_key", SENDFLARE_API_KEY: "other.com=sf_key",
  });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const otherMailboxId = await seedMailbox(env, "alice@other.com", { ownerId: aliceId });
  const item = (from: string, subject: string) => ({ from, to: `to-${subject}@example.net`, subject, text: "body" });
  for (const body of [
    {}, { items: [] }, { items: "x" },
    { items: Array.from({ length: 51 }, (_, index) => item("alice@example.com", `s${index}`)) },
    { items: [item("alice@example.com", "ok")], extra: 1 },
  ]) assertError(await apiRequest(alice, "POST", "/api/send/batch", body), 400, "VALIDATION_ERROR");

  await withGlobalFetch(
    (call) => {
      if (call.url === "https://api.resend.com/emails/batch") {
        const items = call.body as Array<{ subject: string }>;
        return jsonResponse({ data: items.map((entry) => ({ id: `re-${entry.subject}` })) });
      }
      const body = call.body as { subject: string };
      if (body.subject.startsWith("fail")) {
        return jsonResponse({ requestId: "req_fail", success: false, message: "sendflare failure" });
      }
      return jsonResponse({ requestId: `req-${body.subject}`, success: true, data: { id: `sf-${body.subject}` } });
    },
    async (calls) => {
      const denied = await apiRequest(alice, "POST", "/api/send/batch", {
        items: [item("alice@example.com", "one"), item("bob@example.com", "two")],
      });
      assertError(denied, 404, "NOT_FOUND");
      assert.equal(calls.length, 0);

      const response = await apiOk<any>(alice, "POST", "/api/send/batch", {
        items: [
          item("alice@example.com", "resend-ok"), item("alice@other.com", "sf-ok"),
          item("alice@other.com", "fail-one"), item("alice@example.com", "resend-ok-2"),
        ],
      });
      assert.equal(response.results.length, 4);
      assert.deepEqual(response.results.map((entry: any) => [entry.index, entry.success]), [[0, true], [1, true], [2, false], [3, true]]);
      assert.deepEqual(
        [response.results[0].sent.provider, response.results[0].providerMessageId, response.results[1].sent.provider, response.results[1].providerMessageId],
        ["resend", "re-resend-ok", "sendflare", "sf-sf-ok"],
      );
      assert.equal(response.results[2].error, "sendflare failure");
      assert.equal("sent" in response.results[2], false);
      assert.equal(response.results[0].sent.mailbox, "alice@example.com");
      assert.equal(response.results[1].sent.mailbox, "alice@other.com");

      const rows = await env.TEMP_MAIL_DB.prepare(
        "SELECT user_id, mailbox_id, provider, provider_message_id, subject FROM sent_emails ORDER BY id ASC",
      ).all<any>();
      assert.deepEqual(
        rows.results.map((row: any) => [row.user_id, row.mailbox_id, row.provider, row.provider_message_id, row.subject]),
        [
          [aliceId, aliceMailboxId, "resend", "re-resend-ok", "resend-ok"],
          [aliceId, otherMailboxId, "sendflare", "sf-sf-ok", "sf-ok"],
          [aliceId, aliceMailboxId, "resend", "re-resend-ok-2", "resend-ok-2"],
        ],
      );
      const resendCalls = calls.filter((call) => call.url === "https://api.resend.com/emails/batch");
      assert.equal(resendCalls.length, 1);
      assert.equal(resendCalls[0].headers.authorization, "Bearer re_key");
      assert.deepEqual((resendCalls[0].body as Array<{ subject: string }>).map((entry) => entry.subject), ["resend-ok", "resend-ok-2"]);
      const sfCalls = calls.filter((call) => call.url === "https://api.sendflare.com/v1/send");
      assert.equal(sfCalls.length, 2);
      assert.deepEqual(sfCalls.map((call) => call.headers.authorization), ["Bearer sf_key", "Bearer sf_key"]);
    },
  );
});

test("GET/DELETE /api/sent paginate by cursor and isolate mailbox owners", async () => {
  const { env, adminId, aliceId, bobId, aliceMailboxId, bobMailboxId } = await setupSending();
  const base = Date.now() - 10_000;
  const s1 = await seedSent(env, { userId: aliceId, mailboxId: aliceMailboxId, createdAt: base + 1000, subject: "S1", preview: "p1", html: "<p>h1</p>", text: "t1", providerMessageId: "re_1" });
  const s2 = await seedSent(env, { userId: aliceId, mailboxId: aliceMailboxId, createdAt: base + 2000, subject: "S2", provider: "sendflare" });
  const s3 = await seedSent(env, { userId: aliceId, mailboxId: aliceMailboxId, createdAt: base + 3000, subject: "S3", scheduledAt: base + 9000, status: "queued" });
  const bobSent = await seedSent(env, { userId: bobId, mailboxId: bobMailboxId, fromAddr: "bob@example.com" });
  const adminExternal = await seedSent(env, { userId: adminId, mailboxId: null, fromAddr: "external@outside.org", subject: "External" });
  const adminOwn = await seedSent(env, {
    userId: adminId, mailboxId: (await dbValue<number>(env, "SELECT id FROM mailboxes WHERE address = ?", "admin@example.com")) ?? null,
    fromAddr: "admin@example.com",
  });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const mailboxUser = await loginAs(env, "alice@example.com", TEST_MAILBOX_PASSWORD);

  const pageOne = await apiOk<any>(alice, "GET", "/api/sent?mailbox=alice@example.com&limit=2");
  assert.deepEqual(pageOne.items.map((entry: any) => entry.id), [s3, s2]);
  assert.equal(pageOne.nextCursor, s2);
  assert.deepEqual(pageOne.items[0], {
    id: s3, mailbox: "alice@example.com", fromName: null, to: "friend@example.net", subject: "S3", preview: "preview",
    status: "queued", provider: "resend", createdAt: base + 3000, scheduledAt: base + 9000,
  });
  const pageTwo = await apiOk<any>(alice, "GET", `/api/sent?mailbox=alice@example.com&limit=2&cursor=${s2}`);
  assert.deepEqual(pageTwo.items.map((entry: any) => entry.id), [s1]);
  assert.equal(pageTwo.nextCursor, null);

  for (const query of [
    "", "mailbox=bad", "mailbox=alice@example.com&limit=0", "mailbox=alice@example.com&limit=201",
    "mailbox=alice@example.com&cursor=abc", "mailbox=alice@example.com&cursor=0",
  ]) assertError(await apiRequest(alice, "GET", `/api/sent?${query}`), 400, "VALIDATION_ERROR");
  // 发件箱列表：他人邮箱与不存在的邮箱返回同一个 404；单邮箱会话没有发件箱，角色不足仍是 403。
  const foreignSent = await apiRequest(alice, "GET", "/api/sent?mailbox=bob@example.com");
  const missingSent = await apiRequest(alice, "GET", "/api/sent?mailbox=missing@example.com");
  assertError(foreignSent, 404, "NOT_FOUND");
  assertError(missingSent, 404, "NOT_FOUND");
  assert.deepEqual(foreignSent.body, missingSent.body);
  assertError(await apiRequest(admin, "GET", "/api/sent?mailbox=alice@example.com"), 404, "NOT_FOUND");
  assertError(await apiRequest(createTestApp(env), "GET", "/api/sent?mailbox=alice@example.com"), 401, "UNAUTHORIZED");
  assertError(await apiRequest(mailboxUser, "GET", "/api/sent?mailbox=alice@example.com"), 403, "FORBIDDEN");
  const adminList = await apiOk<any>(admin, "GET", "/api/sent?mailbox=admin@example.com");
  assert.deepEqual(adminList.items.map((entry: any) => entry.id), [adminOwn]);

  const detail = await apiOk<any>(alice, "GET", `/api/sent/${s1}`);
  assert.deepEqual([detail.id, detail.text, detail.html, detail.providerMessageId, detail.mailbox], [s1, "t1", "<p>h1</p>", "re_1", "alice@example.com"]);
  assert.deepEqual(Object.keys(detail).sort(), [
    "createdAt", "fromName", "html", "id", "mailbox", "preview", "provider", "providerMessageId", "scheduledAt", "status", "subject", "text", "to",
  ]);
  assert.equal((await apiOk<any>(admin, "GET", `/api/sent/${adminExternal}`)).subject, "External");
  assertError(await apiRequest(alice, "GET", `/api/sent/${bobSent}`), 403, "FORBIDDEN");
  assertError(await apiRequest(bob, "GET", `/api/sent/${s1}`), 403, "FORBIDDEN");
  assertError(await apiRequest(admin, "GET", `/api/sent/${bobSent}`), 403, "FORBIDDEN");
  assertError(await apiRequest(mailboxUser, "GET", `/api/sent/${s1}`), 403, "FORBIDDEN");
  assertError(await apiRequest(alice, "GET", "/api/sent/99999"), 404, "NOT_FOUND");
  assertError(await apiRequest(alice, "GET", "/api/sent/abc"), 400, "VALIDATION_ERROR");
  assertError(await apiRequest(createTestApp(env), "GET", `/api/sent/${s1}`), 401, "UNAUTHORIZED");

  assertError(await apiRequest(alice, "DELETE", `/api/sent/${bobSent}`), 403, "FORBIDDEN");
  assertError(await apiRequest(admin, "DELETE", `/api/sent/${bobSent}`), 403, "FORBIDDEN");
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) FROM sent_emails WHERE id = ?", bobSent), 1);
  assert.deepEqual(await apiOk<{ deleted: boolean }>(alice, "DELETE", `/api/sent/${s1}`), { deleted: true });
  assert.equal(await dbValue<number>(env, "SELECT COUNT(*) FROM sent_emails WHERE id = ?", s1), 0);
  assertError(await apiRequest(alice, "DELETE", `/api/sent/${s1}`), 404, "NOT_FOUND");
  assert.deepEqual(await apiOk<{ deleted: boolean }>(bob, "DELETE", `/api/sent/${bobSent}`), { deleted: true });
});

test("Resend operations return 503 PROVIDER_NOT_CONFIGURED when the key does not match the record domain", async () => {
  const { env, aliceId, aliceMailboxId } = await setupSending({
    RESEND_API_KEY: "other.org=re_other", SENDFLARE_API_KEY: "", CYBERPERSONS_API_KEY: "",
  });
  const row = await seedSent(env, { userId: aliceId, mailboxId: aliceMailboxId, provider: "resend", providerMessageId: "re_1" });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch(
    () => {
      throw new Error("fetch must not be called");
    },
    async (calls) => {
      assertError(await apiRequest(alice, "GET", `/api/send/${row}`), 503, "PROVIDER_NOT_CONFIGURED");
      assertError(await apiRequest(alice, "PATCH", `/api/send/${row}`, { scheduledAt: 1_800_000_000_000 }), 503, "PROVIDER_NOT_CONFIGURED");
      assertError(await apiRequest(alice, "POST", `/api/send/${row}/cancel`), 503, "PROVIDER_NOT_CONFIGURED");
      assert.equal(calls.length, 0);
    },
  );
});

test("Resend upstream failures map to 500 without mutating local state", async () => {
  const { env, aliceId, aliceMailboxId } = await setupSending({ RESEND_API_KEY: "re_ops_key" });
  const base = Date.now() - 5000;
  const row = await seedSent(env, {
    userId: aliceId, mailboxId: aliceMailboxId, provider: "resend", providerMessageId: "re_fail",
    status: "queued", scheduledAt: base + 60_000,
  });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  await withGlobalFetch(
    () => jsonResponse({ message: "upstream down" }, 502),
    async () => {
      assertError(await apiRequest(alice, "GET", `/api/send/${row}`), 500, "INTERNAL_ERROR");
      assertError(await apiRequest(alice, "PATCH", `/api/send/${row}`, { scheduledAt: 1_900_000_000_000 }), 500, "INTERNAL_ERROR");
      assertError(await apiRequest(alice, "POST", `/api/send/${row}/cancel`), 500, "INTERNAL_ERROR");
      const stored = await dbFirst<any>(env, "SELECT status, scheduled_at FROM sent_emails WHERE id = ?", row);
      assert.deepEqual([stored.status, stored.scheduled_at], ["queued", base + 60_000]);
    },
  );
});
