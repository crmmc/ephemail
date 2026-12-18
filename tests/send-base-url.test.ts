import assert from "node:assert/strict";
import { test } from "node:test";
import { sendBatchAuto, sendEmailAuto } from "../worker/email/providers/index.ts";
import { resolveProviderBaseUrl } from "../worker/email/providers/shared.ts";
import {
  cancelEmailInResend,
  getEmailFromResend,
  sendBatchWithResend,
  sendEmailWithResend,
  updateEmailInResend,
} from "../worker/email/providers/resend.ts";
import { sendEmailWithSendflare } from "../worker/email/providers/sendflare.ts";
import { sendEmailWithCyberpersons } from "../worker/email/providers/cyberpersons.ts";
import {
  cancelResendSent,
  getResendSentStatus,
  rescheduleResendSent,
  sendBatchEmails,
  sendSingleEmail,
  type SendEnv,
} from "../worker/lib/send.ts";
import type { UserSession } from "../worker/types.ts";
import { jsonResponse, makeFakeFetch, seedSent, setupSending, withGlobalFetch } from "./harness/send.ts";

const BASE_PAYLOAD = { from: "a@example.com", to: "b@example.net", subject: "s", text: "t" };

test("resolveProviderBaseUrl falls back when blank and trims trailing slashes", () => {
  assert.equal(resolveProviderBaseUrl(undefined, "https://fallback.test"), "https://fallback.test");
  assert.equal(resolveProviderBaseUrl("", "https://fallback.test"), "https://fallback.test");
  assert.equal(resolveProviderBaseUrl("   ", "https://fallback.test"), "https://fallback.test");
  assert.equal(
    resolveProviderBaseUrl(" http://127.0.0.1:8787/ ", "https://fallback.test"),
    "http://127.0.0.1:8787",
  );
});

test("Resend adapters use the base URL override for every endpoint", async () => {
  const { calls, fetchImpl } = makeFakeFetch((call) =>
    call.url.endsWith("/emails/batch")
      ? jsonResponse({ data: [{ id: "re_batch" }] })
      : jsonResponse({ id: "re_base", status: "ok" }),
  );
  await sendEmailWithResend("re_key", BASE_PAYLOAD, fetchImpl, "http://127.0.0.1:8787/resend/");
  await sendBatchWithResend("re_key", [BASE_PAYLOAD], fetchImpl, "http://127.0.0.1:8787/resend/");
  await getEmailFromResend("re_key", "re_9", fetchImpl, "http://127.0.0.1:8787/resend");
  await updateEmailInResend(
    "re_key",
    { id: "re_9", scheduledAt: 1_800_000_000_000 },
    fetchImpl,
    "http://127.0.0.1:8787/resend",
  );
  await cancelEmailInResend("re_key", "re_9", fetchImpl, "http://127.0.0.1:8787/resend");
  await sendEmailWithResend("re_key", BASE_PAYLOAD, fetchImpl, "  ");
  assert.deepEqual(calls.map((call) => call.url), [
    "http://127.0.0.1:8787/resend/emails",
    "http://127.0.0.1:8787/resend/emails/batch",
    "http://127.0.0.1:8787/resend/emails/re_9",
    "http://127.0.0.1:8787/resend/emails/re_9",
    "http://127.0.0.1:8787/resend/emails/re_9/cancel",
    "https://api.resend.com/emails",
  ]);
});

test("SendFlare uses custom base via fetchImpl and global fetch when fetchImpl is omitted", async () => {
  const { calls, fetchImpl } = makeFakeFetch(() => jsonResponse({ requestId: "sf_base", success: true }));
  const result = await sendEmailWithSendflare("sf_key", BASE_PAYLOAD, fetchImpl, "http://127.0.0.1:8787/sendflare/");
  assert.equal(result.id, "sf_base");
  assert.deepEqual(
    [calls[0].url, calls[0].method, calls[0].headers.authorization],
    ["http://127.0.0.1:8787/sendflare/v1/send", "POST", "Bearer sf_key"],
  );
  await sendEmailWithSendflare("sf_key", BASE_PAYLOAD, fetchImpl, "  ");
  assert.equal(calls[1].url, "https://api.sendflare.com/v1/send");

  await withGlobalFetch(
    () => jsonResponse({ requestId: "sf_global", success: true }),
    async (globalCalls) => {
      const globalResult = await sendEmailWithSendflare(
        "sf_key",
        BASE_PAYLOAD,
        undefined,
        "http://127.0.0.1:8787/sendflare",
      );
      assert.equal(globalResult.id, "sf_global");
      assert.equal(globalCalls[0].url, "http://127.0.0.1:8787/sendflare/v1/send");
      assert.equal(globalCalls[0].headers.authorization, "Bearer sf_key");
    },
  );
});

test("Cyberpersons adapter uses the base URL override", async () => {
  const { calls, fetchImpl } = makeFakeFetch(() =>
    jsonResponse({ success: true, data: { message_id: "cp_base" } }, 202),
  );
  const result = await sendEmailWithCyberpersons(
    "cp_key",
    BASE_PAYLOAD,
    fetchImpl,
    "http://127.0.0.1:8787/cyberpersons/",
  );
  assert.equal(result.id, "cp_base");
  assert.equal(calls[0].url, "http://127.0.0.1:8787/cyberpersons/email/v1/send");
  await sendEmailWithCyberpersons("cp_key", BASE_PAYLOAD, fetchImpl, "");
  assert.equal(calls[1].url, "https://platform.cyberpersons.com/email/v1/send");
});

test("sendEmailAuto and sendBatchAuto forward provider base URLs", async () => {
  const bases = {
    resendBaseUrl: "http://mock.test/resend",
    sendflareBaseUrl: "http://mock.test/sendflare/",
    cyberpersonsBaseUrl: "http://mock.test/cyberpersons",
  };
  const payload = (domain: string) => ({
    from: `a@${domain}`,
    to: "to@example.net",
    subject: "s",
    text: "t",
  });
  const fakeHandler = (call: { url: string }) => {
    if (call.url.startsWith("http://mock.test/resend")) {
      return call.url.endsWith("/emails/batch")
        ? jsonResponse({ data: [{ id: "re_auto" }] })
        : jsonResponse({ id: "re_auto" });
    }
    if (call.url.startsWith("http://mock.test/sendflare")) {
      return jsonResponse({ requestId: "sf_auto", success: true });
    }
    return jsonResponse({ success: true, data: { message_id: "cp_auto" } }, 202);
  };

  const single = makeFakeFetch(fakeHandler);
  assert.equal((await sendEmailAuto({ resendApiKey: "re_key" }, payload("a.test"), single.fetchImpl, bases)).id, "re_auto");
  assert.equal((await sendEmailAuto({ sendflareApiKey: "sf_key" }, payload("b.test"), single.fetchImpl, bases)).id, "sf_auto");
  assert.equal(
    (await sendEmailAuto({ cyberpersonsApiKey: "cp_key" }, payload("c.test"), single.fetchImpl, bases)).id,
    "cp_auto",
  );
  assert.deepEqual(single.calls.map((call) => call.url), [
    "http://mock.test/resend/emails",
    "http://mock.test/sendflare/v1/send",
    "http://mock.test/cyberpersons/email/v1/send",
  ]);

  const batch = makeFakeFetch(fakeHandler);
  const outcomes = await sendBatchAuto(
    {
      resendApiKey: "a.test=re_key",
      sendflareApiKey: "b.test=sf_key",
      cyberpersonsApiKey: "c.test=cp_key",
    },
    [payload("a.test"), payload("b.test"), payload("c.test")],
    batch.fetchImpl,
    bases,
  );
  assert.deepEqual(
    outcomes.map((outcome) => (outcome.ok ? [outcome.provider, outcome.id] : ["fail", outcome.error])),
    [
      ["resend", "re_auto"],
      ["sendflare", "sf_auto"],
      ["cyberpersons", "cp_auto"],
    ],
  );
  assert.deepEqual(batch.calls.map((call) => call.url).sort(), [
    "http://mock.test/cyberpersons/email/v1/send",
    "http://mock.test/resend/emails/batch",
    "http://mock.test/sendflare/v1/send",
  ]);
});

test("sendSingleEmail and sendBatchEmails read base URL overrides from env", async () => {
  const { env, adminId } = await setupSending();
  const session: UserSession = {
    role: "admin",
    userId: adminId,
    username: "admin",
    canSend: true,
    mailboxLimit: 0,
    authVersion: 1,
  };
  const sendEnv: SendEnv = {
    RESEND_API_KEY: "a.test=re_key",
    SENDFLARE_API_KEY: "b.test=sf_key",
    CYBERPERSONS_API_KEY: "c.test=cp_key",
    RESEND_API_BASE_URL: "http://mock.test/resend",
    SENDFLARE_API_BASE_URL: "http://mock.test/sendflare",
    CYBERPERSONS_API_BASE_URL: "http://mock.test/cyberpersons",
  };
  const input = (domain: string) => ({
    from: `sender@${domain}`,
    fromName: null,
    to: ["to@example.net"],
    subject: "Hi",
    text: "body",
    html: null,
    scheduledAt: null,
  });
  const { calls, fetchImpl } = makeFakeFetch((call) => {
    if (call.url.startsWith("http://mock.test/resend")) {
      return call.url.endsWith("/emails/batch")
        ? jsonResponse({ data: [{ id: "re_env" }] })
        : jsonResponse({ id: "re_env" });
    }
    if (call.url.startsWith("http://mock.test/sendflare")) {
      return jsonResponse({ requestId: "sf_env", success: true });
    }
    return jsonResponse({ success: true, data: { message_id: "cp_env" } }, 202);
  });

  const single = await sendSingleEmail(env.TEMP_MAIL_DB, sendEnv, session, input("b.test"), fetchImpl);
  assert.deepEqual([single.providerMessageId, single.sent.provider], ["sf_env", "sendflare"]);
  const batch = await sendBatchEmails(
    env.TEMP_MAIL_DB,
    sendEnv,
    session,
    [input("a.test"), input("c.test")],
    fetchImpl,
  );
  assert.deepEqual(
    batch.results.map((item) =>
      item.success ? [item.sent?.provider, item.providerMessageId] : ["fail", item.error],
    ),
    [
      ["resend", "re_env"],
      ["cyberpersons", "cp_env"],
    ],
  );
  assert.equal(calls[0].url, "http://mock.test/sendflare/v1/send");
  assert.deepEqual(calls.slice(1).map((call) => call.url).sort(), [
    "http://mock.test/cyberpersons/email/v1/send",
    "http://mock.test/resend/emails/batch",
  ]);
});

test("Resend sent operations read RESEND_API_BASE_URL from env", async () => {
  const { env, adminId } = await setupSending();
  const session: UserSession = {
    role: "admin",
    userId: adminId,
    username: "admin",
    canSend: true,
    mailboxLimit: 0,
    authVersion: 1,
  };
  const rowId = await seedSent(env, {
    userId: adminId,
    mailboxId: null,
    provider: "resend",
    providerMessageId: "re_ops_env",
  });
  const sendEnv: SendEnv = {
    RESEND_API_KEY: "re_key",
    RESEND_API_BASE_URL: "http://mock.test/resend/",
  };
  const { calls, fetchImpl } = makeFakeFetch((call) =>
    call.method === "PATCH"
      ? jsonResponse({ id: "re_ops_env", object: "email" })
      : jsonResponse({ id: "re_ops_env", status: "queued" }),
  );
  const status = await getResendSentStatus(env.TEMP_MAIL_DB, sendEnv, session, rowId, fetchImpl);
  assert.deepEqual(status.providerResponse, { id: "re_ops_env", status: "queued" });
  await rescheduleResendSent(env.TEMP_MAIL_DB, sendEnv, session, rowId, 1_900_000_000_000, fetchImpl);
  await cancelResendSent(env.TEMP_MAIL_DB, sendEnv, session, rowId, fetchImpl);
  assert.deepEqual(calls.map((call) => [call.method, call.url]), [
    ["GET", "http://mock.test/resend/emails/re_ops_env"],
    ["PATCH", "http://mock.test/resend/emails/re_ops_env"],
    ["POST", "http://mock.test/resend/emails/re_ops_env/cancel"],
  ]);
});
