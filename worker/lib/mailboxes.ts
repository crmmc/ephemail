import type { SessionContext } from "../types.ts";
import { ApiError } from "./errors.ts";
import { deleteEmlObjects, type EmlBucket } from "./r2.ts";
import { getSettings } from "./settings.ts";

export interface MailboxRow {
  id: number;
  address: string;
  local_part: string;
  domain: string;
  password_hash: string | null;
  can_login: number;
  forward_to: string | null;
  view_window_hours: number | null;
  auth_version: number;
  message_count: number;
  unread_count: number;
  created_at: number;
}

export interface MailboxOwn {
  id: number;
  address: string;
  localPart: string;
  domain: string;
  createdAt: number;
  isPinned: boolean;
  isFavorite: boolean;
  canLogin: boolean;
  forwardTo: string | null;
  passwordIsDefault: boolean;
  viewWindowHours: number | null;
  messageCount: number;
  unreadCount: number;
}

export interface ManagedMailbox {
  id: number;
  address: string;
  createdAt: number;
  owner: { id: number; username: string } | null;
  canLogin: boolean;
  forwardTo: string | null;
  passwordIsDefault: boolean;
  viewWindowHours: number | null;
  isPinned: boolean;
  isFavorite: boolean;
}

export interface MailboxAccess {
  mailbox: MailboxRow;
  /** mailbox 会话的有效查看窗口小时数（0 表示不限制）；admin/user 会话为 null（不受窗口限制）。 */
  viewWindowHours: number | null;
}

export interface MailboxOwnRow extends MailboxRow {
  binding_id: number;
  is_pinned: number;
  is_favorite: number;
}

export interface ManagedMailboxRow {
  id: number;
  address: string;
  created_at: number;
  can_login: number;
  forward_to: string | null;
  password_hash: string | null;
  view_window_hours: number | null;
  owner_id: number | null;
  owner_username: string | null;
  my_binding_id: number | null;
  my_pinned: number | null;
  my_favorite: number | null;
}

export interface OwnMailboxBinding {
  mailbox: MailboxRow;
  bindingId: number;
  isPinned: boolean;
  isFavorite: boolean;
}

export const MAILBOX_COLUMNS =
  "m.id, m.address, m.local_part, m.domain, m.password_hash, m.can_login, m.forward_to, " +
  "m.view_window_hours, m.auth_version, m.message_count, m.unread_count, m.created_at";

export const SQL_IN_CHUNK_SIZE = 50;

export function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

export function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

export function mapMailboxOwn(row: MailboxOwnRow): MailboxOwn {
  return {
    id: row.id,
    address: row.address,
    localPart: row.local_part,
    domain: row.domain,
    createdAt: row.created_at,
    isPinned: row.is_pinned === 1,
    isFavorite: row.is_favorite === 1,
    canLogin: row.can_login === 1,
    forwardTo: row.forward_to,
    passwordIsDefault: row.password_hash === null,
    viewWindowHours: row.view_window_hours,
    messageCount: row.message_count,
    unreadCount: row.unread_count,
  };
}

export function mapManagedMailbox(row: ManagedMailboxRow): ManagedMailbox {
  return {
    id: row.id,
    address: row.address,
    createdAt: row.created_at,
    owner:
      row.owner_id !== null && row.owner_username !== null
        ? { id: row.owner_id, username: row.owner_username }
        : null,
    canLogin: row.can_login === 1,
    forwardTo: row.forward_to,
    passwordIsDefault: row.password_hash === null,
    viewWindowHours: row.view_window_hours,
    isPinned: row.my_binding_id !== null && row.my_pinned === 1,
    isFavorite: row.my_binding_id !== null && row.my_favorite === 1,
  };
}

export async function findMailboxById(db: D1Database, mailboxId: number): Promise<MailboxRow | null> {
  return db.prepare(`SELECT ${MAILBOX_COLUMNS} FROM mailboxes m WHERE m.id = ?`).bind(mailboxId).first<MailboxRow>();
}

export async function findMailboxByAddress(db: D1Database, address: string): Promise<MailboxRow | null> {
  return db
    .prepare(`SELECT ${MAILBOX_COLUMNS} FROM mailboxes m WHERE m.address = ?`)
    .bind(address)
    .first<MailboxRow>();
}

/**
 * 邮箱内容访问的统一入口：admin/user 必须绑定该邮箱（管理员也不例外），
 * mailbox 会话只能访问自己的邮箱并返回生效的查看窗口。
 * 不存在与无权返回同一个 404，避免借此探测他人邮箱地址。
 */
export async function getMailboxAccess(
  db: D1Database,
  session: SessionContext,
  addressOrId: string | number,
  notFoundMessage = "邮箱不存在",
): Promise<MailboxAccess> {
  const mailbox =
    typeof addressOrId === "number"
      ? await findMailboxById(db, addressOrId)
      : await findMailboxByAddress(db, addressOrId.trim().toLowerCase());
  if (mailbox === null) throw new ApiError("NOT_FOUND", notFoundMessage, 404);

  if (session.role === "mailbox") {
    if (mailbox.id !== session.mailboxId) throw new ApiError("NOT_FOUND", notFoundMessage, 404);
    const settings = await getSettings(db);
    return { mailbox, viewWindowHours: mailbox.view_window_hours ?? settings.defaultViewWindowHours };
  }

  const binding = await db
    .prepare("SELECT id FROM user_mailboxes WHERE mailbox_id = ? AND user_id = ?")
    .bind(mailbox.id, session.userId)
    .first<{ id: number }>();
  if (binding === null) throw new ApiError("NOT_FOUND", notFoundMessage, 404);
  return { mailbox, viewWindowHours: null };
}

/** 查看窗口对应的最早 received_at（毫秒）；null 表示不限制。 */
export function viewWindowCutoff(viewWindowHours: number | null, nowMs: number): number | null {
  if (viewWindowHours === null || viewWindowHours === 0) return null;
  return nowMs - viewWindowHours * 3_600_000;
}

/** 邮箱元数据管理权限：admin 可管理任意邮箱，user 仅可管理自己名下的邮箱。 */
export async function resolveMailboxManageAccess(
  db: D1Database,
  session: SessionContext,
  mailboxId: number,
): Promise<MailboxRow> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权管理邮箱", 403);
  const mailbox = await findMailboxById(db, mailboxId);
  if (mailbox === null) throw new ApiError("NOT_FOUND", "邮箱不存在", 404);
  if (session.role === "admin") return mailbox;

  const binding = await db
    .prepare("SELECT id FROM user_mailboxes WHERE mailbox_id = ? AND user_id = ?")
    .bind(mailbox.id, session.userId)
    .first<{ id: number }>();
  if (binding === null) throw new ApiError("FORBIDDEN", "无权操作该邮箱", 403);
  return mailbox;
}

/** 置顶/收藏等个人绑定操作：只能操作当前用户名下的邮箱（管理员对他人邮箱返回 403）。 */
export async function resolveOwnMailboxBinding(
  db: D1Database,
  session: SessionContext,
  mailboxId: number,
): Promise<OwnMailboxBinding> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权操作该邮箱", 403);
  const mailbox = await findMailboxById(db, mailboxId);
  if (mailbox === null) throw new ApiError("NOT_FOUND", "邮箱不存在", 404);

  const binding = await db
    .prepare("SELECT id, is_pinned, is_favorite FROM user_mailboxes WHERE mailbox_id = ? AND user_id = ?")
    .bind(mailbox.id, session.userId)
    .first<{ id: number; is_pinned: number; is_favorite: number }>();
  if (binding === null) throw new ApiError("FORBIDDEN", "只能操作自己名下的邮箱", 403);
  return {
    mailbox,
    bindingId: binding.id,
    isPinned: binding.is_pinned === 1,
    isFavorite: binding.is_favorite === 1,
  };
}

/** 先删 R2 再删 D1；任一层失败抛错（由全局错误处理转为 500），不继续后续删除。 */
export async function deleteMailbox(db: D1Database, bucket: EmlBucket, mailboxId: number): Promise<void> {
  const { results } = await db
    .prepare("SELECT r2_object_key FROM messages WHERE mailbox_id = ?")
    .bind(mailboxId)
    .all<{ r2_object_key: string }>();
  try {
    await deleteEmlObjects(
      bucket,
      results.map((row) => row.r2_object_key),
    );
  } catch (error) {
    console.error("mailbox_delete_failed", {
      mailboxId,
      stage: "r2",
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  try {
    await db.batch([
      db.prepare("DELETE FROM messages WHERE mailbox_id = ?").bind(mailboxId),
      db.prepare("DELETE FROM user_mailboxes WHERE mailbox_id = ?").bind(mailboxId),
      db.prepare("DELETE FROM sent_emails WHERE mailbox_id = ?").bind(mailboxId),
      db.prepare("DELETE FROM mailboxes WHERE id = ?").bind(mailboxId),
    ]);
  } catch (error) {
    console.error("mailbox_delete_failed", {
      mailboxId,
      stage: "d1",
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}
