import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../worker/index.ts";
import { seedMessage, setCounts } from "./harness/emails.ts";
import {
  buildDeepNestedEml,
  buildRawEml,
  createFailingRawStream,
  createFakeEmailMessage,
  type FakeEmailMessage,
  type FakeEmailMessageOptions,
} from "./harness/mail.ts";
import { dbAll, dbFirst, dbValue, seedMailbox, setupMailboxEnv } from "./harness/mailboxes.ts";
import type { TestEnv } from "./harness/app.ts";
import type { TestR2PutOptions } from "./harness/r2.ts";

interface MailboxRecord {
  id: number;
  address: string;
  local_part: string;
  domain: string;
  password_hash: string | null;
  can_login: number;
  forward_to: string | null;
  view_window_hours: number | null;
  message_count: number;
  unread_count: number;
}

interface MessageRecord {
  id: number;
  mailbox_id: number;
  sender: string;
  sender_name: string | null;
  to_addrs: string;
  subject: string;
  verification_code: string | null;
  preview: string | null;
  r2_object_key: string;
  size_bytes: number;
  received_at: number;
  is_read: number;
}

const emailHandler = worker.email as unknown as (message: FakeEmailMessage, env: TestEnv) => Promise<void>;

async function deliver(env: TestEnv, options: FakeEmailMessageOptions): Promise<FakeEmailMessage> {
  const message = createFakeEmailMessage(options);
  await emailHandler(message, env);
  return message;
}

test("worker default export exposes both fetch and email handlers", () => {
  assert.equal(typeof worker.fetch, "function");
  assert.equal(typeof worker.email, "function");
});

test("rejects mail from domains outside MAIL_DOMAIN without creating mailboxes", async () => {
  const env = await setupMailboxEnv({ MAIL_DOMAIN: "example.com, other.test" });
  const outOfDomain = await deliver(env, { raw: buildRawEml({ to: "user@not-allowed.test" }) });
  assert.deepEqual(outOfDomain.rejectedReasons, ["Domain not allowed"]);
  assert.deepEqual(outOfDomain.forwardedTargets, []);
  const invalid = await deliver(env, { raw: buildRawEml({ to: "not-an-address" }) });
  assert.deepEqual(invalid.rejectedReasons, ["Domain not allowed"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM mailboxes"), 0);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM messages"), 0);
  assert.deepEqual(env.MAIL_EML.ops, []);
});

test("normalizes aliases across configured domains and stores metadata with R2 EML", async () => {
  const env = await setupMailboxEnv({ MAIL_DOMAIN: "example.com, OTHER.TEST" });
  const raw = buildRawEml({
    from: "Sender Name <sender@example.com>",
    to: "John.Doe+Promo@Other.Test",
    subject: "Your verification code",
    text: "Your verification code is 482913.",
  });
  const startedAt = Date.now();
  const message = await deliver(env, { raw });
  const finishedAt = Date.now();
  assert.deepEqual(message.rejectedReasons, []);
  assert.deepEqual(message.forwardedTargets, []);

  const mailbox = await dbFirst<MailboxRecord>(env, "SELECT * FROM mailboxes WHERE address = ?", "promo@other.test");
  assert.ok(mailbox !== null);
  assert.deepEqual(
    [
      mailbox.address,
      mailbox.local_part,
      mailbox.domain,
      mailbox.password_hash,
      mailbox.can_login,
      mailbox.forward_to,
      mailbox.view_window_hours,
      mailbox.message_count,
      mailbox.unread_count,
    ],
    ["promo@other.test", "promo", "other.test", null, 0, null, null, 1, 1],
  );
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM user_mailboxes"), 0);

  const row = await dbFirst<MessageRecord>(env, "SELECT * FROM messages WHERE mailbox_id = ?", mailbox.id);
  assert.ok(row !== null);
  assert.equal(row.sender, "sender@example.com");
  assert.equal(row.sender_name, "Sender Name");
  assert.equal(row.to_addrs, "john.doe+promo@other.test");
  assert.equal(row.subject, "Your verification code");
  assert.equal(row.verification_code, "482913");
  assert.equal(row.preview, "Your verification code is 482913.");
  assert.equal(row.size_bytes, new TextEncoder().encode(raw).byteLength);
  assert.equal(row.is_read, 0);
  assert.ok(row.received_at >= startedAt && row.received_at <= finishedAt);
  assert.match(row.r2_object_key, /^eml\/\d{4}\/\d{2}\/\d{2}\/promo@other\.test\/\d+-[0-9a-f-]+\.eml$/);
  assert.ok(row.r2_object_key.includes(`/${row.received_at}-`));

  const stored = await env.MAIL_EML.get(row.r2_object_key);
  assert.ok(stored !== null);
  assert.equal(await stored.text(), raw);
  const putOp = env.MAIL_EML.ops.find((op) => op.op === "put");
  assert.equal(putOp?.op === "put" ? putOp.contentType : null, "message/rfc822");
});

test("delivers to the exact mailbox first and matches FORWARD_RULES by its local part", async () => {
  const env = await setupMailboxEnv({ FORWARD_RULES: "mika.x7k=exact@external.test, x7k=alias@external.test" });
  const exactId = await seedMailbox(env, "mika.x7k@example.com");

  const hit = await deliver(env, { raw: buildRawEml({ to: "Mika.X7K@example.com", subject: "Exact hit" }) });
  assert.deepEqual(hit.rejectedReasons, []);
  assert.deepEqual(hit.forwardedTargets, ["exact@external.test"]);
  const hitRow = await dbFirst<MessageRecord>(env, "SELECT * FROM messages WHERE subject = ?", "Exact hit");
  assert.ok(hitRow !== null);
  assert.equal(hitRow.mailbox_id, exactId);
  assert.equal(hitRow.to_addrs, "mika.x7k@example.com");
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM mailboxes"), 1);
  assert.equal(await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", exactId), 1);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM mailboxes WHERE address = ?", "x7k@example.com"), 0);
});

test("falls back to alias normalization only when the exact address has no mailbox", async () => {
  const env = await setupMailboxEnv({ FORWARD_RULES: "x7k=alias@external.test" });
  const miss = await deliver(env, { raw: buildRawEml({ to: "ghost.x7k@example.com", subject: "Alias fallback" }) });
  assert.deepEqual(miss.rejectedReasons, []);
  assert.deepEqual(miss.forwardedTargets, ["alias@external.test"]);
  const aliasMailbox = await dbFirst<MailboxRecord>(env, "SELECT * FROM mailboxes WHERE address = ?", "x7k@example.com");
  assert.ok(aliasMailbox !== null);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM mailboxes"), 1);
  const missRow = await dbFirst<MessageRecord>(env, "SELECT * FROM messages WHERE subject = ?", "Alias fallback");
  assert.ok(missRow !== null);
  assert.equal(missRow.mailbox_id, aliasMailbox.id);
  assert.equal(missRow.to_addrs, "ghost.x7k@example.com");
  assert.equal(await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", aliasMailbox.id), 1);
});

test("extracts OTP and preview from HTML-only mail and defaults empty subject", async () => {
  const env = await setupMailboxEnv();
  await seedMailbox(env, "dest@example.com");
  const html = "<html><body><p>Hello <b>world</b></p><p>验证码：654321</p></body></html>";
  const message = await deliver(env, {
    raw: buildRawEml({ to: "dest@example.com", from: "sender@example.com", subject: "", html }),
  });
  assert.deepEqual(message.rejectedReasons, []);
  const row = await dbFirst<MessageRecord>(env, "SELECT * FROM messages");
  assert.ok(row !== null);
  assert.equal(row.subject, "(无主题)");
  assert.equal(row.sender, "sender@example.com");
  assert.equal(row.sender_name, null);
  assert.equal(row.verification_code, "654321");
  assert.ok(row.preview !== null && row.preview.includes("Hello world") && row.preview.includes("654321"));
  assert.ok((row.preview ?? "").length <= 120);
});

test("rejects when message_count reaches max_messages_per_mailbox and follows settings changes", async () => {
  const env = await setupMailboxEnv();
  const mailboxId = await seedMailbox(env, "full@example.com");
  await env.TEMP_MAIL_DB.prepare("UPDATE mailboxes SET message_count = 2, unread_count = 1 WHERE id = ?")
    .bind(mailboxId)
    .run();
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = 2 WHERE key = 'max_messages_per_mailbox'").run();

  const rejected = await deliver(env, { raw: buildRawEml({ to: "full@example.com" }) });
  assert.deepEqual(rejected.rejectedReasons, ["Mailbox full"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM messages"), 0);
  assert.deepEqual(env.MAIL_EML.ops, []);
  assert.equal(await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", mailboxId), 2);

  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = 3 WHERE key = 'max_messages_per_mailbox'").run();
  const accepted = await deliver(env, { raw: buildRawEml({ to: "full@example.com" }) });
  assert.deepEqual(accepted.rejectedReasons, []);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM messages"), 1);
  assert.equal(await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", mailboxId), 3);
});

test("rejects oversized mail before creating mailboxes or writing R2", async () => {
  const env = await setupMailboxEnv();
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = 1 WHERE key = 'max_message_size_kb'").run();
  const message = await deliver(env, { raw: buildRawEml({ to: "big@example.com", text: "x".repeat(2000) }) });
  assert.deepEqual(message.rejectedReasons, ["Message too large"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM mailboxes"), 0);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM messages"), 0);
  assert.deepEqual(env.MAIL_EML.ops, []);

  const exact = await deliver(env, { raw: buildRawEml({ to: "ok@example.com", text: "small" }), rawSize: 1024 });
  assert.deepEqual(exact.rejectedReasons, []);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM mailboxes"), 1);
});

test("rejects inbound mail above the per-minute limit while ignoring older messages", async () => {
  const env = await setupMailboxEnv();
  const mailboxId = await seedMailbox(env, "rate@example.com");
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = 2 WHERE key = 'max_inbound_per_minute'").run();
  const now = Date.now();
  await seedMessage(env, mailboxId, { receivedAt: now - 5_000 });
  await seedMessage(env, mailboxId, { receivedAt: now - 120_000 });
  await seedMessage(env, mailboxId, { receivedAt: now - 180_000 });
  await setCounts(env, mailboxId, 3, 3);

  const first = await deliver(env, { raw: buildRawEml({ to: "rate@example.com" }) });
  assert.deepEqual(first.rejectedReasons, []);
  assert.deepEqual(
    [
      await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", mailboxId),
      await dbValue(env, "SELECT unread_count FROM mailboxes WHERE id = ?", mailboxId),
    ],
    [4, 4],
  );
  const second = await deliver(env, { raw: buildRawEml({ to: "rate@example.com" }) });
  assert.deepEqual(second.rejectedReasons, ["Rate limit exceeded"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM messages WHERE mailbox_id = ?", mailboxId), 4);
  assert.equal(await dbValue(env, "SELECT message_count FROM mailboxes WHERE id = ?", mailboxId), 4);
});

test("prefers mailbox forward_to over FORWARD_RULES and falls back to prefix and wildcard rules", async () => {
  const env = await setupMailboxEnv({ FORWARD_RULES: "vip=vip-inbox@external.test, *=fallback@external.test" });
  await seedMailbox(env, "vipconfigured@example.com", { forwardTo: "owner@forward.test" });
  await seedMailbox(env, "vipuser@example.com");
  await seedMailbox(env, "other@example.com");

  const configured = await deliver(env, { raw: buildRawEml({ to: "vipconfigured@example.com" }) });
  assert.deepEqual(configured.forwardedTargets, ["owner@forward.test"]);
  const prefixed = await deliver(env, { raw: buildRawEml({ to: "vipuser@example.com" }) });
  assert.deepEqual(prefixed.forwardedTargets, ["vip-inbox@external.test"]);
  const wildcard = await deliver(env, { raw: buildRawEml({ to: "other@example.com" }) });
  assert.deepEqual(wildcard.forwardedTargets, ["fallback@external.test"]);

  env.FORWARD_RULES = JSON.stringify([{ prefix: "vip", email: "json@external.test" }]);
  await seedMailbox(env, "vip2@example.com");
  const jsonMatch = await deliver(env, { raw: buildRawEml({ to: "vip2@example.com" }) });
  assert.deepEqual(jsonMatch.forwardedTargets, ["json@external.test"]);
  const unmatched = await deliver(env, { raw: buildRawEml({ to: "other@example.com" }) });
  assert.deepEqual(unmatched.forwardedTargets, []);
});

test("isolates forwarding failures without rejecting or losing the stored mail", async () => {
  const env = await setupMailboxEnv();
  await seedMailbox(env, "fwd@example.com", { forwardTo: "broken@external.test" });
  const message = await deliver(env, {
    raw: buildRawEml({ to: "fwd@example.com" }),
    forwardImpl: async () => {
      throw new Error("destination not verified");
    },
  });
  assert.deepEqual(message.rejectedReasons, []);
  assert.deepEqual(message.forwardedTargets, ["broken@external.test"]);
  assert.equal(await dbValue(env, "SELECT COUNT(*) FROM messages"), 1);
  assert.equal(await dbValue(env, "SELECT message_count FROM mailboxes WHERE address = ?", "fwd@example.com"), 1);
});

test("isolates R2 put failures, stores an empty object key, and keeps processing later mail", async () => {
  const env = await setupMailboxEnv();
  await seedMailbox(env, "r2fail@example.com");
  const originalPut = env.MAIL_EML.put.bind(env.MAIL_EML);
  let failures = 1;
  env.MAIL_EML.put = async (key: string, value: unknown, options?: TestR2PutOptions) => {
    if (failures > 0) {
      failures -= 1;
      throw new Error("r2 unavailable");
    }
    return originalPut(key, value, options);
  };

  const first = await deliver(env, { raw: buildRawEml({ to: "r2fail@example.com", subject: "First" }) });
  assert.deepEqual(first.rejectedReasons, []);
  const second = await deliver(env, { raw: buildRawEml({ to: "r2fail@example.com", subject: "Second" }) });
  assert.deepEqual(second.rejectedReasons, []);

  const { results } = await dbAll<MessageRecord>(env, "SELECT * FROM messages ORDER BY id ASC");
  assert.equal(results.length, 2);
  assert.equal(results[0].r2_object_key, "");
  assert.notEqual(results[1].r2_object_key, "");
  assert.ok(env.MAIL_EML.has(results[1].r2_object_key));
  assert.equal(await dbValue(env, "SELECT message_count FROM mailboxes WHERE address = ?", "r2fail@example.com"), 2);
});

test("isolates raw stream read failures and still stores header metadata", async () => {
  const env = await setupMailboxEnv();
  await seedMailbox(env, "rawfail@example.com");
  const message = await deliver(env, {
    raw: createFailingRawStream(),
    to: "rawfail@example.com",
    headers: {
      to: "rawfail@example.com",
      from: "Broken Sender <broken@example.com>",
      subject: "Stream broken",
    },
  });
  assert.deepEqual(message.rejectedReasons, []);
  const row = await dbFirst<MessageRecord>(env, "SELECT * FROM messages");
  assert.ok(row !== null);
  assert.equal(row.subject, "Stream broken");
  assert.equal(row.sender, "broken@example.com");
  assert.equal(row.r2_object_key, "");
  assert.equal(row.preview, null);
  assert.equal(row.verification_code, null);
});

test("falls back to raw text when MIME parsing fails", async () => {
  const env = await setupMailboxEnv();
  await seedMailbox(env, "deep@example.com");
  const message = await deliver(env, { raw: buildDeepNestedEml(260) });
  assert.deepEqual(message.rejectedReasons, []);
  const row = await dbFirst<MessageRecord>(env, "SELECT * FROM messages");
  assert.ok(row !== null);
  assert.equal(row.subject, "Plain fallback");
  assert.equal(row.sender, "sender@example.com");
  assert.ok(row.preview !== null && row.preview.startsWith("From: "));
  assert.ok((row.preview ?? "").length <= 120);
  assert.notEqual(row.r2_object_key, "");
  assert.ok(env.MAIL_EML.has(row.r2_object_key));
});
