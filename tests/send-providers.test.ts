import assert from "node:assert/strict";
import { test } from "node:test";
import {
  sendBatchAuto,
  sendEmailAuto,
} from "../worker/email/providers/index.ts";
import {
  cancelEmailInResend,
  getEmailFromResend,
  sendBatchWithResend,
  sendEmailWithResend,
  updateEmailInResend,
} from "../worker/email/providers/resend.ts";
import { sendEmailWithSendflare } from "../worker/email/providers/sendflare.ts";
import { sendEmailWithCyberpersons } from "../worker/email/providers/cyberpersons.ts";
import { jsonResponse, makeFakeFetch } from "./harness/send.ts";

test("Resend adapter normalizes payload, converts scheduledAt to ISO and parses id", async () => {
  const scheduledMs = 1_800_000_000_000;
  const { calls, fetchImpl } = makeFakeFetch(() => jsonResponse({ id: "re_123" }));
  const result = await sendEmailWithResend(
    "re_key",
    {
      from: "alice@example.com",
      fromName: "Alice",
      to: "friend@example.net",
      subject: "Hello",
      text: "Hi",
      scheduledAt: scheduledMs,
    },
    fetchImpl,
  );
  assert.deepEqual(result, { id: "re_123", raw: { id: "re_123" } });
  assert.equal(calls.length, 1);
  assert.deepEqual(
    [calls[0].url, calls[0].method, calls[0].headers.authorization, calls[0].headers["content-type"]],
    ["https://api.resend.com/emails", "POST", "Bearer re_key", "application/json"],
  );
  assert.deepEqual(calls[0].body, {
    from: "Alice <alice@example.com>",
    to: ["friend@example.net"],
    subject: "Hello",
    text: "Hi",
    scheduled_at: new Date(scheduledMs).toISOString(),
  });

  const failing = makeFakeFetch(() => jsonResponse({ message: "Invalid from" }, 422));
  await assert.rejects(
    sendEmailWithResend("re_key", { from: "a@b.com", to: "c@d.com", subject: "s", text: "t" }, failing.fetchImpl),
    /Invalid from/,
  );
});

test("Resend batch, get, update and cancel use expected endpoints and bodies", async () => {
  const ms = 1_800_000_100_000;
  const batch = makeFakeFetch(() => jsonResponse({ data: [{ id: "b1" }, { id: "b2" }] }));
  const batchResult = await sendBatchWithResend(
    "re_key",
    [
      { from: "a@example.com", to: ["to@example.net"], subject: "one", text: "1" },
      { from: "a@example.com", to: ["to@example.net"], subject: "two", html: "<p>2</p>", scheduledAt: ms },
    ],
    batch.fetchImpl,
  );
  assert.deepEqual(batchResult.map((item) => item.id), ["b1", "b2"]);
  assert.equal(batch.calls[0].url, "https://api.resend.com/emails/batch");
  const batchBody = batch.calls[0].body as Array<Record<string, unknown>>;
  assert.equal(batchBody.length, 2);
  assert.equal(batchBody[1].scheduled_at, new Date(ms).toISOString());

  const op = makeFakeFetch((call) => {
    if (call.method === "GET") return jsonResponse({ id: "re_9", status: "delivered" });
    if (call.method === "PATCH") return jsonResponse({ id: "re_9", object: "email" });
    return jsonResponse({ id: "re_9", status: "canceled" });
  });
  assert.deepEqual(await getEmailFromResend("re_key", "re_9", op.fetchImpl), { id: "re_9", status: "delivered" });
  assert.deepEqual(
    await updateEmailInResend("re_key", { id: "re_9", scheduledAt: ms }, op.fetchImpl),
    { id: "re_9", object: "email" },
  );
  assert.deepEqual(await cancelEmailInResend("re_key", "re_9", op.fetchImpl), { id: "re_9", status: "canceled" });
  assert.deepEqual(op.calls.map((call) => [call.method, call.url]), [
    ["GET", "https://api.resend.com/emails/re_9"],
    ["PATCH", "https://api.resend.com/emails/re_9"],
    ["POST", "https://api.resend.com/emails/re_9/cancel"],
  ]);
  assert.deepEqual(op.calls[1].body, { scheduled_at: new Date(ms).toISOString() });
  assert.equal(op.calls[2].headers.authorization, "Bearer re_key");
});

test("SendFlare adapter maps SendEmailReq fields, extracts id and surfaces failures", async () => {
  const { calls, fetchImpl } = makeFakeFetch(() =>
    jsonResponse({ requestId: "req_1", code: 0, success: true, message: "ok", ts: 1, data: { id: "sf_1" } }),
  );
  const result = await sendEmailWithSendflare(
    "sf_key",
    {
      from: "alice@example.com",
      fromName: "Alice",
      to: ["a@example.net", "b@example.net"],
      subject: "Hello",
      html: "<p>hi</p>",
      text: "plain",
      cc: "cc@example.net",
      bcc: ["bcc@example.net"],
      replyTo: "reply@example.net",
    },
    fetchImpl,
  );
  assert.equal(result.id, "sf_1");
  assert.equal(result.raw.success, true);
  assert.equal(calls[0].url, "https://api.sendflare.com/v1/send");
  assert.equal(calls[0].headers.authorization, "Bearer sf_key");
  assert.deepEqual(calls[0].body, {
    from: "Alice <alice@example.com>",
    to: "a@example.net",
    subject: "Hello",
    body: "<p>hi</p>",
    cc: ["cc@example.net"],
    bcc: ["bcc@example.net"],
    replyTo: ["reply@example.net"],
  });

  const fallback = makeFakeFetch(() => jsonResponse({ requestId: "req_2", success: true }));
  const byRequestId = await sendEmailWithSendflare(
    "sf_key",
    { from: "a@example.com", to: "b@example.net", subject: "s", text: "t" },
    fallback.fetchImpl,
  );
  assert.equal(byRequestId.id, "req_2");

  const failed = makeFakeFetch(() => jsonResponse({ requestId: "req_3", success: false, message: "额度不足" }));
  await assert.rejects(
    sendEmailWithSendflare("sf_key", { from: "a@example.com", to: "b@example.net", subject: "s", text: "t" }, failed.fetchImpl),
    /额度不足/,
  );
  await assert.rejects(
    sendEmailWithSendflare("sf_key", { from: "a@example.com", to: [], subject: "s", text: "t" }, fetchImpl),
    /至少需要一个收件人/,
  );
});

test("Cyberpersons adapter maps bare from/from_name/scalar recipients and parses 202", async () => {
  const { calls, fetchImpl } = makeFakeFetch(() =>
    jsonResponse({ success: true, data: { message_id: "cp_1" } }, 202),
  );
  const result = await sendEmailWithCyberpersons(
    "cp_key",
    {
      from: "alice@example.com",
      fromName: "Alice",
      to: ["a@example.net", "b@example.net"],
      subject: "Hi",
      html: "<p>hi</p>",
      text: "plain",
      cc: ["cc@example.net", "cc2@example.net"],
      bcc: "bcc@example.net",
      replyTo: ["r1@example.net", "r2@example.net"],
      headers: { "X-Test": "1" },
    },
    fetchImpl,
  );
  assert.equal(result.id, "cp_1");
  assert.equal(calls[0].url, "https://platform.cyberpersons.com/email/v1/send");
  assert.equal(calls[0].headers.authorization, "Bearer cp_key");
  assert.deepEqual(calls[0].body, {
    from: "alice@example.com",
    from_name: "Alice",
    to: "a@example.net",
    subject: "Hi",
    html: "<p>hi</p>",
    text: "plain",
    cc: "cc@example.net",
    bcc: "bcc@example.net",
    reply_to: "r1@example.net",
    headers: { "X-Test": "1" },
  });

  const failed = makeFakeFetch(() =>
    jsonResponse({ success: false, error: { type: "invalid_request", message: "bad from" } }, 400),
  );
  await assert.rejects(
    sendEmailWithCyberpersons("cp_key", { from: "a@example.com", to: "b@example.net", subject: "s", text: "t" }, failed.fetchImpl),
    /Cyberpersons send failed: invalid_request: bad from/,
  );
  const failedWith200 = makeFakeFetch(() =>
    jsonResponse({ success: false, error: { message: "blocked" } }, 200),
  );
  await assert.rejects(
    sendEmailWithCyberpersons("cp_key", { from: "a@example.com", to: "b@example.net", subject: "s", text: "t" }, failedWith200.fetchImpl),
    /blocked/,
  );
});

test("sendEmailAuto routes by domain and sendBatchAuto groups by provider and api key", async () => {
  const payloadFor = (subject: string, domain = "example.com") => ({
    from: `a@${domain}`,
    to: "to@example.net",
    subject,
    text: "body",
  });
  const single = makeFakeFetch(() => jsonResponse({ id: "re_single" }));
  const singleResult = await sendEmailAuto(
    { resendApiKey: "example.com=r1", sendflareApiKey: "sf-bare" },
    payloadFor("one"),
    single.fetchImpl,
  );
  assert.deepEqual([singleResult.provider, singleResult.id], ["resend", "re_single"]);
  assert.deepEqual([single.calls[0].url, single.calls[0].headers.authorization], [
    "https://api.resend.com/emails",
    "Bearer r1",
  ]);

  const batch = makeFakeFetch((call) => {
    if (call.url === "https://api.resend.com/emails/batch") {
      const items = call.body as Array<{ subject: string }>;
      return jsonResponse({ data: items.map((item) => ({ id: `batch-${item.subject}` })) });
    }
    return jsonResponse({ success: true, data: { id: "sf_batch" } });
  });
  const keys = { resendApiKey: "example.com=r1,other.com=r2", sendflareApiKey: "sf.com=sf_key" };
  const outcomes = await sendBatchAuto(
    keys,
    [payloadFor("a"), payloadFor("b", "other.com"), payloadFor("c", "sf.com"), payloadFor("d", "missing.com")],
    batch.fetchImpl,
  );
  assert.deepEqual(
    outcomes.map((outcome) => (outcome.ok ? [outcome.provider, outcome.id] : ["fail", outcome.error])),
    [
      ["resend", "batch-a"],
      ["resend", "batch-b"],
      ["sendflare", "sf_batch"],
      ["fail", "未找到域名对应的发件 API Key: missing.com"],
    ],
  );
  const resendCalls = batch.calls.filter((call) => call.url === "https://api.resend.com/emails/batch");
  assert.equal(resendCalls.length, 2);
  assert.deepEqual(resendCalls.map((call) => call.headers.authorization).sort(), ["Bearer r1", "Bearer r2"]);
  const sfCalls = batch.calls.filter((call) => call.url === "https://api.sendflare.com/v1/send");
  assert.equal(sfCalls.length, 1);
  assert.equal(sfCalls[0].headers.authorization, "Bearer sf_key");
});
