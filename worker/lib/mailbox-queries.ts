import type { SessionContext } from "../types.ts";
import type { ManagedMailboxesQuery, MyMailboxesQuery } from "./mailbox-input.ts";
import {
  MAILBOX_COLUMNS,
  mapMailboxOwn,
  mapManagedMailbox,
  type MailboxOwn,
  type MailboxOwnRow,
  type ManagedMailbox,
  type ManagedMailboxRow,
} from "./mailboxes.ts";
import { ApiError } from "./errors.ts";

const MANAGED_MAILBOX_SELECT =
  "SELECT m.id, m.address, m.created_at, m.can_login, m.forward_to, m.password_hash, m.view_window_hours, " +
  "um.user_id AS owner_id, u.username AS owner_username, " +
  "my_um.id AS my_binding_id, my_um.is_pinned AS my_pinned, my_um.is_favorite AS my_favorite " +
  "FROM mailboxes m " +
  "LEFT JOIN user_mailboxes um ON um.mailbox_id = m.id " +
  "LEFT JOIN users u ON u.id = um.user_id " +
  "LEFT JOIN user_mailboxes my_um ON my_um.mailbox_id = m.id AND my_um.user_id = ? ";

function likePattern(value: string): string {
  const escaped = value.toLowerCase().replace(/[!%_]/g, (char) => `!${char}`);
  return `%${escaped}%`;
}

export async function listMyMailboxes(
  db: D1Database,
  session: SessionContext,
  query: MyMailboxesQuery,
): Promise<{ items: MailboxOwn[]; nextCursor: string | null }> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问该资源", 403);

  const conditions: string[] = ["um.user_id = ?"];
  const params: unknown[] = [session.userId];
  if (query.query !== "") {
    conditions.push("LOWER(m.address) LIKE ? ESCAPE '!'");
    params.push(likePattern(query.query));
  }
  if (query.cursor !== null) {
    conditions.push("(um.is_pinned < ? OR (um.is_pinned = ? AND um.id < ?))");
    params.push(query.cursor.isPinned, query.cursor.isPinned, query.cursor.bindingId);
  }

  const { results } = await db
    .prepare(
      `SELECT ${MAILBOX_COLUMNS}, um.id AS binding_id, um.is_pinned, um.is_favorite ` +
        "FROM user_mailboxes um JOIN mailboxes m ON m.id = um.mailbox_id " +
        `WHERE ${conditions.join(" AND ")} ` +
        "ORDER BY um.is_pinned DESC, um.id DESC LIMIT ?",
    )
    .bind(...params, query.limit + 1)
    .all<MailboxOwnRow>();

  const hasMore = results.length > query.limit;
  const pageRows = hasMore ? results.slice(0, query.limit) : results;
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last !== undefined ? `${last.is_pinned}:${last.binding_id}` : null;
  return { items: pageRows.map(mapMailboxOwn), nextCursor };
}

export async function listManagedMailboxes(
  db: D1Database,
  session: SessionContext,
  filters: ManagedMailboxesQuery,
): Promise<{ items: ManagedMailbox[]; nextCursor: number | null }> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问该资源", 403);

  const conditions: string[] = [];
  const params: unknown[] = [session.userId];

  if (session.role !== "admin") {
    conditions.push("um.user_id = ?");
    params.push(session.userId);
  } else if (filters.userFilter.kind === "unowned") {
    conditions.push("um.id IS NULL");
  } else if (filters.userFilter.kind === "user") {
    conditions.push("um.user_id = ?");
    params.push(filters.userFilter.userId);
  }

  if (filters.query !== "") {
    conditions.push("LOWER(m.address) LIKE ? ESCAPE '!'");
    params.push(likePattern(filters.query));
  }
  if (filters.domain !== null) {
    conditions.push("m.domain = ?");
    params.push(filters.domain);
  }
  if (filters.loginFilter !== null) {
    conditions.push("m.can_login = ?");
    params.push(filters.loginFilter ? 1 : 0);
  }
  if (filters.favoriteFilter !== null) {
    conditions.push(`COALESCE(my_um.is_favorite, 0) = ${filters.favoriteFilter ? 1 : 0}`);
  }
  if (filters.forwardFilter !== null) {
    conditions.push(
      filters.forwardFilter
        ? "(m.forward_to IS NOT NULL AND m.forward_to <> '')"
        : "(m.forward_to IS NULL OR m.forward_to = '')",
    );
  }
  if (filters.cursor !== null) {
    conditions.push("m.id < ?");
    params.push(filters.cursor);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")} ` : "";
  const { results } = await db
    .prepare(`${MANAGED_MAILBOX_SELECT}${whereSql}ORDER BY m.id DESC LIMIT ?`)
    .bind(...params, filters.limit + 1)
    .all<ManagedMailboxRow>();

  const hasMore = results.length > filters.limit;
  const pageRows = hasMore ? results.slice(0, filters.limit) : results;
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last !== undefined ? last.id : null;
  return { items: pageRows.map(mapManagedMailbox), nextCursor };
}

export async function loadManagedMailbox(
  db: D1Database,
  mailboxId: number,
  viewerUserId: number,
): Promise<ManagedMailbox | null> {
  const row = await db
    .prepare(`${MANAGED_MAILBOX_SELECT}WHERE m.id = ?`)
    .bind(viewerUserId, mailboxId)
    .first<ManagedMailboxRow>();
  return row === null ? null : mapManagedMailbox(row);
}
