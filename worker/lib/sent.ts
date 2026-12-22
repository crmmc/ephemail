import type { ProviderName } from "../email/providers/shared.ts";
import type { SessionContext } from "../types.ts";
import { ApiError } from "./errors.ts";
import { htmlToText } from "./html-text.ts";
import { getMailboxAccess } from "./mailboxes.ts";
import type { SentListQuery } from "./send-input.ts";

export type SentStatus = "queued" | "delivered" | "canceled";

export interface SentSummary {
  id: number;
  mailbox: string;
  fromName: string | null;
  to: string;
  subject: string;
  preview: string;
  status: SentStatus;
  provider: ProviderName;
  createdAt: number;
  scheduledAt: number | null;
}

export interface SentDetail extends SentSummary {
  text: string;
  html: string;
  providerMessageId: string | null;
}

export interface SentRow {
  id: number;
  user_id: number | null;
  mailbox_id: number | null;
  provider: string;
  provider_message_id: string | null;
  from_name: string | null;
  from_addr: string;
  to_addrs: string;
  subject: string;
  preview: string | null;
  html_content: string | null;
  text_content: string | null;
  status: string;
  scheduled_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface InsertSentInput {
  userId: number;
  mailboxId: number | null;
  provider: ProviderName;
  providerMessageId: string | null;
  fromName: string | null;
  fromAddr: string;
  toAddrs: string;
  subject: string;
  preview: string;
  html: string | null;
  text: string | null;
  status: SentStatus;
  scheduledAt: number | null;
  createdAt: number;
}

export interface SentRecordPatch {
  status?: SentStatus;
  scheduledAt?: number;
}

export const SENT_COLUMNS =
  "id, user_id, mailbox_id, provider, provider_message_id, from_name, from_addr, to_addrs, " +
  "subject, preview, html_content, text_content, status, scheduled_at, created_at, updated_at";

const PREVIEW_MAX_LENGTH = 200;

function mapStatus(value: string): SentStatus {
  if (value === "queued" || value === "canceled") return value;
  return "delivered";
}

function mapProvider(value: string): ProviderName {
  if (value === "sendflare" || value === "cyberpersons") return value;
  return "resend";
}

export function buildSentPreview(text: string | null, html: string | null): string {
  const source = text !== null && text.trim() !== "" ? text : htmlToText(html ?? "");
  const normalized = source.replace(/\s+/g, " ").trim();
  return normalized.length > PREVIEW_MAX_LENGTH ? normalized.slice(0, PREVIEW_MAX_LENGTH) : normalized;
}

export function mapSentSummary(row: SentRow): SentSummary {
  return {
    id: row.id,
    mailbox: row.from_addr,
    fromName: row.from_name,
    to: row.to_addrs,
    subject: row.subject,
    preview: row.preview ?? "",
    status: mapStatus(row.status),
    provider: mapProvider(row.provider),
    createdAt: row.created_at,
    scheduledAt: row.scheduled_at,
  };
}

export function mapSentDetail(row: SentRow): SentDetail {
  return {
    ...mapSentSummary(row),
    text: row.text_content ?? "",
    html: row.html_content ?? "",
    providerMessageId: row.provider_message_id,
  };
}

export async function findSentRow(db: D1Database, sentId: number): Promise<SentRow | null> {
  return db.prepare(`SELECT ${SENT_COLUMNS} FROM sent_emails WHERE id = ?`).bind(sentId).first<SentRow>();
}

/**
 * 发件记录访问规则：
 * - mailbox 会话无发件箱；
 * - mailbox_id 非空时按当前用户对该邮箱的绑定判断（管理员也只能看自己名下邮箱记录）；
 * - mailbox_id 为空（管理员任意外部发件）时按 user_id === 当前用户判断。
 */
export async function loadAccessibleSent(
  db: D1Database,
  session: SessionContext,
  sentId: number,
): Promise<SentRow> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问该发件记录", 403);
  const row = await findSentRow(db, sentId);
  if (row === null) throw new ApiError("NOT_FOUND", "发件记录不存在", 404);
  if (row.mailbox_id !== null) {
    const binding = await db
      .prepare("SELECT id FROM user_mailboxes WHERE mailbox_id = ? AND user_id = ?")
      .bind(row.mailbox_id, session.userId)
      .first<{ id: number }>();
    if (binding === null) throw new ApiError("FORBIDDEN", "无权访问该发件记录", 403);
    return row;
  }
  if (row.user_id !== session.userId) throw new ApiError("FORBIDDEN", "无权访问该发件记录", 403);
  return row;
}

export async function listSentEmails(
  db: D1Database,
  session: SessionContext,
  query: SentListQuery,
): Promise<{ items: SentSummary[]; nextCursor: number | null }> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问发件箱", 403);
  const access = await getMailboxAccess(db, session, query.mailbox);
  const conditions = ["mailbox_id = ?"];
  const params: unknown[] = [access.mailbox.id];
  if (query.cursor !== null) {
    conditions.push("id < ?");
    params.push(query.cursor);
  }
  const { results } = await db
    .prepare(`SELECT ${SENT_COLUMNS} FROM sent_emails WHERE ${conditions.join(" AND ")} ORDER BY id DESC LIMIT ?`)
    .bind(...params, query.limit + 1)
    .all<SentRow>();
  const hasMore = results.length > query.limit;
  const pageRows = hasMore ? results.slice(0, query.limit) : results;
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last !== undefined ? last.id : null;
  return { items: pageRows.map(mapSentSummary), nextCursor };
}

export async function getSentDetail(
  db: D1Database,
  session: SessionContext,
  sentId: number,
): Promise<SentDetail> {
  const row = await loadAccessibleSent(db, session, sentId);
  return mapSentDetail(row);
}

export async function deleteSentEmail(
  db: D1Database,
  session: SessionContext,
  sentId: number,
): Promise<void> {
  const row = await loadAccessibleSent(db, session, sentId);
  await db.prepare("DELETE FROM sent_emails WHERE id = ?").bind(row.id).run();
}

export async function insertSentEmail(db: D1Database, input: InsertSentInput): Promise<SentDetail> {
  const result = await db
    .prepare(
      "INSERT INTO sent_emails (user_id, mailbox_id, provider, provider_message_id, from_name, from_addr, " +
        "to_addrs, subject, preview, html_content, text_content, status, scheduled_at, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      input.userId,
      input.mailboxId,
      input.provider,
      input.providerMessageId,
      input.fromName,
      input.fromAddr,
      input.toAddrs,
      input.subject,
      input.preview,
      input.html,
      input.text,
      input.status,
      input.scheduledAt,
      input.createdAt,
      input.createdAt,
    )
    .run();
  return {
    id: result.meta.last_row_id,
    mailbox: input.fromAddr,
    fromName: input.fromName,
    to: input.toAddrs,
    subject: input.subject,
    preview: input.preview,
    status: input.status,
    provider: input.provider,
    createdAt: input.createdAt,
    scheduledAt: input.scheduledAt,
    text: input.text ?? "",
    html: input.html ?? "",
    providerMessageId: input.providerMessageId,
  };
}

export async function updateSentRecord(
  db: D1Database,
  sentId: number,
  patch: SentRecordPatch,
  nowMs: number = Date.now(),
): Promise<SentDetail> {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.status !== undefined) {
    sets.push("status = ?");
    params.push(patch.status);
  }
  if (patch.scheduledAt !== undefined) {
    sets.push("scheduled_at = ?");
    params.push(patch.scheduledAt);
  }
  if (sets.length > 0) {
    sets.push("updated_at = ?");
    params.push(nowMs);
    await db.prepare(`UPDATE sent_emails SET ${sets.join(", ")} WHERE id = ?`).bind(...params, sentId).run();
  }
  const row = await findSentRow(db, sentId);
  if (row === null) throw new ApiError("NOT_FOUND", "发件记录不存在", 404);
  return mapSentDetail(row);
}
