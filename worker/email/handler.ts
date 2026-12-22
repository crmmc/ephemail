import { extractEmail, getEmailDomain, normalizeEmailAlias, parseMailDomains } from "../lib/email-address.ts";
import { findMailboxByAddress, type MailboxRow } from "../lib/mailboxes.ts";
import { buildEmlObjectKey, putEmlObject } from "../lib/r2.ts";
import { getSettings } from "../lib/settings.ts";
import { consumeUsage, isMinuteUsageExhausted, isUsageTableMissing } from "../lib/usage.ts";
import { forwardInboundEmail, resolveInboundForwardTarget } from "./forwarder.ts";
import { fallbackInboundMetadata, parseInboundEmail, type InboundEmailMetadata } from "./parser.ts";

const RATE_WINDOW_MS = 60_000;
const MAILBOX_COUNT_CACHE_MS = 30_000;
const INBOUND_USAGE_SCOPE = "inbound";

const REJECT_DOMAIN = "Domain not allowed";
const REJECT_TOO_LARGE = "Message too large";
const REJECT_MAILBOX_FULL = "Mailbox full";
const REJECT_MAILBOX_LIMIT = "Mailbox limit reached";
const REJECT_RATE_LIMITED = "Rate limit exceeded";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 升级后未重跑 d1-init.sql 时 usage_counters 不存在：收信照常放行，拒收会让邮件既不入库也不重试。
async function usageOr<T>(query: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await query();
  } catch (error) {
    if (isUsageTableMissing(error)) return fallback;
    throw error;
  }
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

interface MailboxCountCacheEntry {
  count: number;
  cachedAt: number;
}

// 全站邮箱数缓存 30 秒，避免每封寄给新地址的邮件都全表计数。Worker 只有一个 D1 绑定，所以每个运行实例缓存一份；
// 不以绑定对象为键，因为运行时每次请求拿到的对象引用不保证相同。
let mailboxCountCache: MailboxCountCacheEntry | null = null;

/** 仅供测试夹具调用：每个用例使用独立的数据库，开始前清掉上一个用例留下的计数。 */
export function resetMailboxCountCache(): void {
  mailboxCountCache = null;
}

async function isMailboxLimitReached(db: D1Database, limit: number, now: number): Promise<boolean> {
  if (mailboxCountCache !== null && now - mailboxCountCache.cachedAt < MAILBOX_COUNT_CACHE_MS) {
    return mailboxCountCache.count >= limit;
  }
  const row = await db.prepare("SELECT COUNT(*) AS count FROM mailboxes").first<{ count: number }>();
  mailboxCountCache = { count: row?.count ?? 0, cachedAt: now };
  return mailboxCountCache.count >= limit;
}

// 全站邮箱数达到上限且需要新建时返回 null，由调用方拒收。
async function findOrCreateMailbox(
  db: D1Database,
  recipient: string,
  now: number,
  mailboxLimit: number,
): Promise<MailboxRow | null> {
  const address = normalizeEmailAlias(recipient);
  const existing = await findMailboxByAddress(db, address);
  if (existing !== null) return existing;
  if (await isMailboxLimitReached(db, mailboxLimit, now)) return null;

  const { localPart, domain } = splitAddress(address);
  const inserted = await db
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
  // 并发建同一地址时 INSERT OR IGNORE 不生效（changes 为 0），总数不应重复加 1。
  if (inserted.meta.changes === 1 && mailboxCountCache !== null) mailboxCountCache.count += 1;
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

  const settings = await getSettings(db);

  if (message.rawSize > settings.maxMessageSizeKb * 1024) {
    rejectMessage(message, REJECT_TOO_LARGE, { mailboxDomain: domain });
    return;
  }

  const now = Date.now();
  // 全站限流已经触发时先拒收，不再查找或创建邮箱；真正的计数仍在入库前原子完成。
  const exhausted = await usageOr(
    () => isMinuteUsageExhausted(db, INBOUND_USAGE_SCOPE, now, settings.maxInboundPerMinuteGlobal),
    false,
  );
  if (exhausted) {
    rejectMessage(message, REJECT_RATE_LIMITED, { global: true });
    return;
  }

  // 精确优先：用户显式创建的邮箱按原地址投递；未命中才按别名归一化兜底（查找或自动建箱）。
  const exact = await findMailboxByAddress(db, recipient);
  const mailbox = exact !== null ? exact : await findOrCreateMailbox(db, recipient, now, settings.maxMailboxes);
  if (mailbox === null) {
    rejectMessage(message, REJECT_MAILBOX_LIMIT, { mailboxDomain: domain });
    return;
  }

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

  // 全站每分钟收信上限：单邮箱维度的检查全部通过后才计数，被拒收的邮件不消耗全站额度。
  const inbound = await usageOr(
    () =>
      consumeUsage(db, {
        scope: INBOUND_USAGE_SCOPE,
        amount: 1,
        now,
        minuteLimit: settings.maxInboundPerMinuteGlobal,
        label: "收信",
      }),
    { allowed: true, retryAfterSeconds: 0, message: "" },
  );
  if (!inbound.allowed) {
    rejectMessage(message, REJECT_RATE_LIMITED, { global: true });
    return;
  }

  await storeInboundEmail(message, env, mailbox, recipient, now);
  // 转发规则按实际命中或创建的邮箱本地部分匹配，不用归一化地址的本地部分。
  await forwardStoredEmail(message, env, mailbox, mailbox.local_part);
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
