import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestApp, loginAs } from "./harness/app.ts";
import {
  TEST_PASSWORD,
  apiOk,
  apiRequest,
  assertError,
  dbValue,
} from "./harness/mailboxes.ts";
import { jsonResponse, seedSent, setupSending, withGlobalFetch } from "./harness/send.ts";

test("Resend status/update/cancel endpoints enforce access and provider support", async () => {
  const { env, aliceId, bobId, aliceMailboxId, bobMailboxId } = await setupSending({ RESEND_API_KEY: "re_ops_key" });
  const base = Date.now() - 5000;
  const resendSent = await seedSent(env, {
    userId: aliceId, mailboxId: aliceMailboxId, provider: "resend", providerMessageId: "re_ops_1",
    subject: "Scheduled", status: "queued", scheduledAt: base + 60_000, text: "body", html: "<p>body</p>",
  });
  const sfSent = await seedSent(env, {
    userId: aliceId, mailboxId: aliceMailboxId, provider: "sendflare", providerMessageId: "sf_1",
  });
  const cpSent = await seedSent(env, {
    userId: aliceId, mailboxId: aliceMailboxId, provider: "cyberpersons", providerMessageId: "cp_1",
  });
  const bobResend = await seedSent(env, {
    userId: bobId, mailboxId: bobMailboxId, provider: "resend", providerMessageId: "re_bob",
  });
  const alice = await loginAs(env, "alice", TEST_PASSWORD);
  const bob = await loginAs(env, "bob", TEST_PASSWORD);
  const admin = await loginAs(env, "admin", TEST_PASSWORD);
  const newSchedule = 1_900_000_000_000;

  await withGlobalFetch(
    (call) => {
      assert.equal(call.headers.authorization, "Bearer re_ops_key");
      if (call.method === "GET") return jsonResponse({ id: "re_ops_1", status: "queued" });
      if (call.method === "PATCH") return jsonResponse({ id: "re_ops_1", object: "email" });
      return jsonResponse({ id: "re_ops_1", status: "canceled" });
    },
    async (calls) => {
      const got = await apiOk<any>(alice, "GET", `/api/send/${resendSent}`);
      assert.equal(got.sent.id, resendSent);
      assert.equal(got.sent.providerMessageId, "re_ops_1");
      assert.equal(got.sent.text, "body");
      assert.deepEqual(got.providerResponse, { id: "re_ops_1", status: "queued" });
      assert.deepEqual([calls[0].method, calls[0].url], ["GET", "https://api.resend.com/emails/re_ops_1"]);

      const patched = await apiOk<any>(alice, "PATCH", `/api/send/${resendSent}`, { scheduledAt: newSchedule });
      assert.deepEqual([patched.sent.status, patched.sent.scheduledAt], ["queued", newSchedule]);
      assert.deepEqual(calls[1].body, { scheduled_at: new Date(newSchedule).toISOString() });
      assert.equal(await dbValue(env, "SELECT scheduled_at FROM sent_emails WHERE id = ?", resendSent), newSchedule);

      const canceled = await apiOk<any>(alice, "POST", `/api/send/${resendSent}/cancel`);
      assert.equal(canceled.sent.status, "canceled");
      assert.deepEqual([calls[2].method, calls[2].url], ["POST", "https://api.resend.com/emails/re_ops_1/cancel"]);
      assert.equal(await dbValue(env, "SELECT status FROM sent_emails WHERE id = ?", resendSent), "canceled");

      assertError(await apiRequest(alice, "GET", `/api/send/${sfSent}`), 400, "UNSUPPORTED_PROVIDER");
      const sfResp = await apiRequest(alice, "PATCH", `/api/send/${sfSent}`, { scheduledAt: newSchedule });
      assertError(sfResp, 400, "UNSUPPORTED_PROVIDER");
      assert.match(sfResp.body.error.message, /SendFlare 渠道暂不支持此操作/);
      const cpResp = await apiRequest(alice, "POST", `/api/send/${cpSent}/cancel`);
      assertError(cpResp, 400, "UNSUPPORTED_PROVIDER");
      assert.match(cpResp.body.error.message, /Cyberpersons 渠道暂不支持此操作/);

      assertError(await apiRequest(bob, "GET", `/api/send/${resendSent}`), 403, "FORBIDDEN");
      assertError(await apiRequest(bob, "PATCH", `/api/send/${resendSent}`, { scheduledAt: newSchedule }), 403, "FORBIDDEN");
      assertError(await apiRequest(bob, "POST", `/api/send/${resendSent}/cancel`), 403, "FORBIDDEN");
      assertError(await apiRequest(admin, "GET", `/api/send/${resendSent}`), 403, "FORBIDDEN");
      assertError(await apiRequest(alice, "GET", `/api/send/${bobResend}`), 403, "FORBIDDEN");
      assertError(await apiRequest(alice, "GET", "/api/send/99999"), 404, "NOT_FOUND");
      assertError(await apiRequest(alice, "GET", "/api/send/abc"), 400, "VALIDATION_ERROR");
      assertError(await apiRequest(alice, "GET", "/api/send/0"), 400, "VALIDATION_ERROR");
      assertError(await apiRequest(createTestApp(env), "GET", `/api/send/${resendSent}`), 401, "UNAUTHORIZED");
      for (const body of [{}, { scheduledAt: "x" }, { scheduledAt: 0 }, { scheduledAt: newSchedule, extra: 1 }]) {
        assertError(await apiRequest(alice, "PATCH", `/api/send/${resendSent}`, body), 400, "VALIDATION_ERROR");
      }
      assert.equal(calls.length, 3);
    },
  );
});
