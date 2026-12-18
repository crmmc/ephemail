import { extractEmail, getEmailDomain, normalizeEmailAlias, parseMailDomains } from "../lib/email-address.ts";
import { findMailboxByAddress, type MailboxRow } from "../lib/mailboxes.ts";
import { buildEmlObjectKey, putEmlObject } from "../lib/r2.ts";
import { getSettings } from "../lib/settings.ts";
import { forwardInboundEmail, resolveInboundForwardTarget } from "./forwarder.ts";
import { fallbackInboundMetadata, parseInboundEmail, type InboundEmailMetadata } from "./parser.ts";

const RATE_WINDOW_MS = 60_000;

const REJECT_DOMAIN = "Domain not allowed";
const REJECT_TOO_LARGE = "Message too large";
const REJECT_MAILBOX_FULL = "Mailbox full";
const REJECT_RATE_LIMITED = "Rate limit exceeded";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function rejectMessage(
  message: ForwardableEmailMessage,
  reason: string,
  fields: Record<string, unknown> = {},
): void {
  console.warn("inbound_email_rejected", { reason, ...fields });
  message.setReject(reason);
}

function splitAddress(address: string): { localPart: string; domain: string } {
  const atIndex = address.indexOf("@");
  if (atIndex <= 0) return { localPart: address, domain: "" };
  return { localPart: address.slice(0, atIndex), domain: address.slice(atIndex + 1) };
}

async function findOrCreateMailbox(
  db: D1Database,
  address: string,
  localPart: string,
  domain: string,
  now: number,
): Promise<MailboxRow> {
  const existing = await findMailboxByAddress(db, address);
  if (existing !== null) return existing;

  await db
    .prepare(
      "INSERT OR IGNORE INTO mailboxes " +
        "(address, local_part, domain, password_hash, can_login, forward_to, view_window_hours, " +
        "auth_version, message_count, unread_count, created_at) " +
        "VALUES (?, ?, ?, NULL, 0, NULL, NULL, 0, 0, 0, ?)",
    )
    .bind(address, localPart, domain, now)
    .run();

  const created = await findMailboxByAddress(db, address);
  if (created === null) throw new Error("邮箱自动创建失败");
  return created;
}

async function storeInboundEmail(
  message: ForwardableEmailMessage,
  env: Env,
  mailbox: MailboxRow,
  recipient: string,
  now: number,
): Promise<void> {
  const db = env.TEMP_MAIL_DB;
  const headerSubject = message.headers.get("subject");
  const headerFrom = message.headers.get("from");

  let rawBytes: ArrayBuffer | null = null;
  try {
    rawBytes = await new Response(message.raw).arrayBuffer();
  } catch (error) {
    console.error("inbound_email_failed", {
      mailboxId: mailbox.id,
      stage: "raw_read",
      message: errorMessage(error),
    });
  }

  let metadata: InboundEmailMetadata;
  try {
    metadata = await parseInboundEmail(rawBytes ?? new ArrayBuffer(0), {
      subject: headerSubject,
      from: headerFrom,
    });
  } catch (error) {
    console.error("inbound_email_failed", {
      mailboxId: mailbox.id,
      stage: "parse",
      message: errorMessage(error),
    });
    metadata = fallbackInboundMetadata(rawBytes ?? new ArrayBuffer(0), {
      subject: headerSubject,
      from: headerFrom,
    });
  }

  let r2ObjectKey = "";
  if (rawBytes !== null) {
    try {
      const objectKey = buildEmlObjectKey(mailbox.address, now);
      await putEmlObject(env.MAIL_EML, objectKey, rawBytes);
      r2ObjectKey = objectKey;
    } catch (error) {
      console.error("inbound_email_failed", {
        mailboxId: mailbox.id,
        stage: "r2_put",
        message: errorMessage(error),
      });
    }
  }

  const sizeBytes = rawBytes !== null ? rawBytes.byteLength : message.rawSize;
  try {
    const [insertResult] = await db.batch([
      db
        .prepare(
          "INSERT INTO messages " +
            "(mailbox_id, sender, sender_name, to_addrs, subject, verification_code, preview, " +
            "r2_object_key, size_bytes, received_at, is_read) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)",
        )
        .bind(
          mailbox.id,
          metadata.sender,
          metadata.senderName,
          recipient,
          metadata.subject,
          metadata.verificationCode,
          metadata.preview === "" ? null : metadata.preview,
          r2ObjectKey,
          sizeBytes,
          now,
        ),
      db
        .prepare("UPDATE mailboxes SET message_count = message_count + 1, unread_count = unread_count + 1 WHERE id = ?")
        .bind(mailbox.id),
    ]);
    console.warn("inbound_email_stored", {
      mailboxId: mailbox.id,
      messageId: insertResult?.meta.last_row_id ?? null,
      hasRaw: r2ObjectKey !== "",
    });
  } catch (error) {
    console.error("inbound_email_failed", {
      mailboxId: mailbox.id,
      stage: "persist",
      message: errorMessage(error),
    });
  }
}

async function forwardStoredEmail(
  message: ForwardableEmailMessage,
  env: Env,
  mailbox: MailboxRow,
  localPart: string,
): Promise<void> {
  try {
    const target = resolveInboundForwardTarget(mailbox.forward_to, localPart, env.FORWARD_RULES);
    if (target === null) return;
    await forwardInboundEmail(message, mailbox.id, target);
  } catch (error) {
    console.warn("forward_failed", { mailboxId: mailbox.id, message: errorMessage(error) });
  }
}

async function processInboundEmail(message: ForwardableEmailMessage, env: Env): Promise<void> {
  const db = env.TEMP_MAIL_DB;
  const headerTo = message.headers.get("to") ?? "";
  const envelopeTo = typeof message.to === "string" ? message.to.trim() : "";
  const recipient = extractEmail(envelopeTo !== "" ? envelopeTo : headerTo).toLowerCase();

  const domain = getEmailDomain(recipient);
  if (domain === "" || !parseMailDomains(env.MAIL_DOMAIN).includes(domain)) {
    rejectMessage(message, REJECT_DOMAIN, { domain });
    return;
  }

  const normalizedAddress = normalizeEmailAlias(recipient);
  const { localPart, domain: mailboxDomain } = splitAddress(normalizedAddress);
  const settings = await getSettings(db);

  if (message.rawSize > settings.maxMessageSizeKb * 1024) {
    rejectMessage(message, REJECT_TOO_LARGE, { mailboxDomain });
    return;
  }

  const now = Date.now();
  const mailbox = await findOrCreateMailbox(db, normalizedAddress, localPart, mailboxDomain, now);

  if (mailbox.message_count >= settings.maxMessagesPerMailbox) {
    rejectMessage(message, REJECT_MAILBOX_FULL, { mailboxId: mailbox.id });
    return;
  }

  const recent = await db
    .prepare("SELECT COUNT(*) AS count FROM messages WHERE mailbox_id = ? AND received_at >= ?")
    .bind(mailbox.id, now - RATE_WINDOW_MS)
    .first<{ count: number }>();
  if ((recent?.count ?? 0) >= settings.maxInboundPerMinute) {
    rejectMessage(message, REJECT_RATE_LIMITED, { mailboxId: mailbox.id });
    return;
  }

  await storeInboundEmail(message, env, mailbox, recipient, now);
  await forwardStoredEmail(message, env, mailbox, localPart);
}

export async function handleIncomingEmail(
  message: ForwardableEmailMessage,
  env: Env,
  _ctx?: ExecutionContext,
): Promise<void> {
  try {
    await processInboundEmail(message, env);
  } catch (error) {
    console.error("inbound_email_failed", { stage: "unhandled", message: errorMessage(error) });
  }
}
