import PostalMime from "postal-mime";
import type { SessionContext } from "../types.ts";
import { ApiError } from "./errors.ts";
import { getMailboxAccess, viewWindowCutoff, type MailboxRow } from "./mailboxes.ts";
import type { EmailListQuery } from "./messages-input.ts";
import { deleteEmlObjects, getEmlObject, type EmlBucket } from "./r2.ts";

export interface MessageRow {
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

export interface EmailSummary {
  id: number;
  mailbox: string;
  sender: string;
  senderName: string | null;
  subject: string;
  preview: string;
  code: string | null;
  receivedAt: number;
  isRead: boolean;
}

export interface EmailDetail extends EmailSummary {
  to: string;
  text: string;
  html: string;
  hasRaw: boolean;
}

export interface EmailListResult {
  items: EmailSummary[];
  nextAfterId: number;
  nextBeforeId: number | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

const MESSAGE_COLUMNS =
  "id, mailbox_id, sender, sender_name, to_addrs, subject, verification_code, preview, " +
  "r2_object_key, size_bytes, received_at, is_read";

function mapEmailSummary(row: MessageRow, mailbox: string): EmailSummary {
  return {
    id: row.id,
    mailbox,
    sender: row.sender,
    senderName: row.sender_name ?? null,
    subject: row.subject,
    preview: row.preview ?? "",
    code: row.verification_code ?? null,
    receivedAt: row.received_at,
    isRead: row.is_read === 1,
  };
}

async function loadAccessibleMessage(
  db: D1Database,
  session: SessionContext,
  messageId: number,
  nowMs: number,
): Promise<{ message: MessageRow; mailbox: MailboxRow }> {
  const message = await db
    .prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`)
    .bind(messageId)
    .first<MessageRow>();
  if (message === null) throw new ApiError("NOT_FOUND", "邮件不存在", 404);

  // 邮箱不可访问时也报「邮件不存在」，与邮件 id 不存在的响应完全一致。
  const access = await getMailboxAccess(db, session, message.mailbox_id, "邮件不存在");
  const cutoff = viewWindowCutoff(access.viewWindowHours, nowMs);
  if (cutoff !== null && message.received_at < cutoff) {
    throw new ApiError("NOT_FOUND", "邮件不存在", 404);
  }
  return { message, mailbox: access.mailbox };
}

export async function listEmails(
  db: D1Database,
  session: SessionContext,
  query: EmailListQuery,
  nowMs: number = Date.now(),
): Promise<EmailListResult> {
  const access = await getMailboxAccess(db, session, query.mailbox);
  const cutoff = viewWindowCutoff(access.viewWindowHours, nowMs);
  const conditions = ["mailbox_id = ?"];
  const params: unknown[] = [access.mailbox.id];
  if (cutoff !== null) {
    conditions.push("received_at >= ?");
    params.push(cutoff);
  }
  const baseWhere = conditions.join(" AND ");

  if (query.afterId > 0) {
    const { results } = await db
      .prepare(
        `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE ${baseWhere} AND id > ? ORDER BY id ASC LIMIT ?`,
      )
      .bind(...params, query.afterId, query.limit + 1)
      .all<MessageRow>();
    const hasMoreAfter = results.length > query.limit;
    const pageRows = results.slice(0, query.limit);
    const items = pageRows.map((row) => mapEmailSummary(row, access.mailbox.address));
    const last = items[items.length - 1];
    const first = items[0];
    return {
      items,
      nextAfterId: last?.id ?? query.afterId,
      nextBeforeId: first?.id ?? null,
      hasMoreBefore: false,
      hasMoreAfter,
    };
  }

  const beforeClause = query.beforeId === null ? "" : " AND id < ?";
  const { results } = await db
    .prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE ${baseWhere}${beforeClause} ORDER BY id DESC LIMIT ?`)
    .bind(...params, ...(query.beforeId === null ? [] : [query.beforeId]), query.limit + 1)
    .all<MessageRow>();
  const hasMoreBefore = results.length > query.limit;
  const pageRows = (hasMoreBefore ? results.slice(0, query.limit) : results).reverse();
  const items = pageRows.map((row) => mapEmailSummary(row, access.mailbox.address));
  const last = items[items.length - 1];
  const first = items[0];
  return {
    items,
    nextAfterId: last?.id ?? 0,
    nextBeforeId: first?.id ?? null,
    hasMoreBefore,
    hasMoreAfter: false,
  };
}

export async function getEmailDetail(
  db: D1Database,
  bucket: EmlBucket,
  session: SessionContext,
  messageId: number,
  nowMs: number = Date.now(),
): Promise<EmailDetail> {
  const { message, mailbox } = await loadAccessibleMessage(db, session, messageId, nowMs);
  const summary = mapEmailSummary(message, mailbox.address);
  const bytes = message.r2_object_key === "" ? null : await getEmlObject(bucket, message.r2_object_key);
  if (bytes === null) {
    return { ...summary, to: message.to_addrs, text: "", html: "", hasRaw: false };
  }
  try {
    const parsed = await PostalMime.parse(bytes);
    return {
      ...summary,
      to: message.to_addrs,
      text: parsed.text ?? "",
      html: parsed.html ?? "",
      hasRaw: true,
    };
  } catch (error) {
    console.warn("email_parse_failed", {
      messageId,
      message: error instanceof Error ? error.message : String(error),
    });
    return { ...summary, to: message.to_addrs, text: "", html: "", hasRaw: true };
  }
}

export async function getEmailRawBytes(
  db: D1Database,
  bucket: EmlBucket,
  session: SessionContext,
  messageId: number,
  nowMs: number = Date.now(),
): Promise<ArrayBuffer> {
  const { message } = await loadAccessibleMessage(db, session, messageId, nowMs);
  const bytes = await getEmlObject(bucket, message.r2_object_key);
  if (bytes === null) throw new ApiError("NOT_FOUND", "原始邮件不存在", 404);
  return bytes;
}

export async function markEmailRead(
  db: D1Database,
  session: SessionContext,
  messageId: number,
  nowMs: number = Date.now(),
): Promise<{ id: number; isRead: true }> {
  const { message } = await loadAccessibleMessage(db, session, messageId, nowMs);
  await db.batch([
    db
      .prepare(
        "UPDATE mailboxes SET unread_count = " +
          "CASE WHEN EXISTS (SELECT 1 FROM messages WHERE id = ? AND is_read = 0) " +
          "THEN MAX(unread_count - 1, 0) ELSE unread_count END WHERE id = ?",
      )
      .bind(message.id, message.mailbox_id),
    db.prepare("UPDATE messages SET is_read = 1 WHERE id = ?").bind(message.id),
  ]);
  return { id: message.id, isRead: true };
}

export async function deleteEmail(
  db: D1Database,
  bucket: EmlBucket,
  session: SessionContext,
  messageId: number,
  nowMs: number = Date.now(),
): Promise<{ deleted: true }> {
  const { message, mailbox } = await loadAccessibleMessage(db, session, messageId, nowMs);
  try {
    await deleteEmlObjects(bucket, [message.r2_object_key]);
  } catch (error) {
    console.error("email_delete_failed", {
      messageId,
      mailboxId: mailbox.id,
      stage: "r2",
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  await db.batch([
    db
      .prepare(
        "UPDATE mailboxes SET message_count = MAX(message_count - 1, 0), " +
          "unread_count = CASE WHEN EXISTS (SELECT 1 FROM messages WHERE id = ? AND is_read = 0) " +
          "THEN MAX(unread_count - 1, 0) ELSE unread_count END " +
          "WHERE id = ? AND EXISTS (SELECT 1 FROM messages WHERE id = ?)",
      )
      .bind(message.id, message.mailbox_id, message.id),
    db.prepare("DELETE FROM messages WHERE id = ?").bind(message.id),
  ]);
  return { deleted: true };
}

export async function clearMailboxEmails(
  db: D1Database,
  bucket: EmlBucket,
  session: SessionContext,
  mailboxAddress: string,
): Promise<{ deletedCount: number }> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问该资源", 403);
  const access = await getMailboxAccess(db, session, mailboxAddress);
  const { results } = await db
    .prepare("SELECT r2_object_key FROM messages WHERE mailbox_id = ?")
    .bind(access.mailbox.id)
    .all<{ r2_object_key: string }>();
  try {
    await deleteEmlObjects(
      bucket,
      results.map((row) => row.r2_object_key),
    );
  } catch (error) {
    console.error("mailbox_clear_failed", {
      mailboxId: access.mailbox.id,
      stage: "r2",
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  await db.batch([
    db.prepare("DELETE FROM messages WHERE mailbox_id = ?").bind(access.mailbox.id),
    db.prepare("UPDATE mailboxes SET message_count = 0, unread_count = 0 WHERE id = ?").bind(access.mailbox.id),
  ]);
  return { deletedCount: results.length };
}
