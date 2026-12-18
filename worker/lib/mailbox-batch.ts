import type { SessionContext } from "../types.ts";
import { ApiError } from "./errors.ts";
import type { MailboxBatchInput } from "./mailbox-input.ts";
import { SQL_IN_CHUNK_SIZE, chunkArray, placeholders } from "./mailboxes.ts";

export type MailboxBatchResult =
  | { updated: number }
  | { bound: number; transferred: number; unowned: number; alreadyOwned: number }
  | { unbound: number };

interface BindTargetRow {
  id: number;
  role: "admin" | "user";
  mailbox_limit: number;
}

async function ensureMailboxesExist(db: D1Database, ids: readonly number[]): Promise<void> {
  const found = new Set<number>();
  for (const chunk of chunkArray(ids, SQL_IN_CHUNK_SIZE)) {
    const { results } = await db
      .prepare(`SELECT id FROM mailboxes WHERE id IN (${placeholders(chunk.length)})`)
      .bind(...chunk)
      .all<{ id: number }>();
    for (const row of results) found.add(row.id);
  }
  if (found.size !== ids.length) throw new ApiError("NOT_FOUND", "部分邮箱不存在", 404);
}

async function ensureAllOwnedBy(db: D1Database, userId: number, ids: readonly number[]): Promise<void> {
  const owned = new Set<number>();
  for (const chunk of chunkArray(ids, SQL_IN_CHUNK_SIZE)) {
    const { results } = await db
      .prepare(
        `SELECT mailbox_id FROM user_mailboxes WHERE user_id = ? AND mailbox_id IN (${placeholders(chunk.length)})`,
      )
      .bind(userId, ...chunk)
      .all<{ mailbox_id: number }>();
    for (const row of results) owned.add(row.mailbox_id);
  }
  if (owned.size !== ids.length) throw new ApiError("FORBIDDEN", "只能操作自己名下的邮箱", 403);
}

async function updateMailboxRows(
  db: D1Database,
  ids: readonly number[],
  setSql: string,
  setParams: readonly unknown[],
): Promise<number> {
  let updated = 0;
  for (const chunk of chunkArray(ids, SQL_IN_CHUNK_SIZE)) {
    const result = await db
      .prepare(`UPDATE mailboxes SET ${setSql} WHERE id IN (${placeholders(chunk.length)})`)
      .bind(...setParams, ...chunk)
      .run();
    updated += result.meta.changes;
  }
  return updated;
}

async function setFavoriteForOwner(
  db: D1Database,
  userId: number,
  ids: readonly number[],
  isFavorite: boolean,
): Promise<number> {
  let updated = 0;
  for (const chunk of chunkArray(ids, SQL_IN_CHUNK_SIZE)) {
    const result = await db
      .prepare(
        `UPDATE user_mailboxes SET is_favorite = ? WHERE user_id = ? AND mailbox_id IN (${placeholders(chunk.length)})`,
      )
      .bind(isFavorite ? 1 : 0, userId, ...chunk)
      .run();
    updated += result.meta.changes;
  }
  return updated;
}

export async function applyMailboxBatch(
  db: D1Database,
  session: SessionContext,
  input: MailboxBatchInput,
): Promise<MailboxBatchResult> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权执行批量操作", 403);
  const { ids, action } = input;

  if (action === "favorite" || action === "unfavorite") {
    await ensureAllOwnedBy(db, session.userId, ids);
    return { updated: await setFavoriteForOwner(db, session.userId, ids, action === "favorite") };
  }

  if (action === "allow" || action === "deny" || action === "forward" || action === "clearForward") {
    await ensureMailboxesExist(db, ids);
    if (session.role !== "admin") await ensureAllOwnedBy(db, session.userId, ids);
    if (action === "allow") return { updated: await updateMailboxRows(db, ids, "can_login = 1", []) };
    if (action === "deny") {
      return { updated: await updateMailboxRows(db, ids, "can_login = 0, auth_version = auth_version + 1", []) };
    }
    if (action === "forward") {
      if (input.forwardTo === undefined) throw new ApiError("VALIDATION_ERROR", "转发邮箱不能为空", 400);
      return { updated: await updateMailboxRows(db, ids, "forward_to = ?", [input.forwardTo]) };
    }
    return { updated: await updateMailboxRows(db, ids, "forward_to = NULL", []) };
  }

  if (action === "bind") {
    if (session.role !== "admin") throw new ApiError("FORBIDDEN", "仅管理员可执行绑定操作", 403);
    const targetUserId = input.targetUserId;
    if (targetUserId === undefined) throw new ApiError("VALIDATION_ERROR", "请选择目标用户", 400);
    const target = await db
      .prepare("SELECT id, role, mailbox_limit FROM users WHERE id = ?")
      .bind(targetUserId)
      .first<BindTargetRow>();
    if (target === null) throw new ApiError("NOT_FOUND", "目标用户不存在", 404);
    await ensureMailboxesExist(db, ids);

    const owners = new Map<number, number>();
    for (const chunk of chunkArray(ids, SQL_IN_CHUNK_SIZE)) {
      const { results } = await db
        .prepare(`SELECT mailbox_id, user_id FROM user_mailboxes WHERE mailbox_id IN (${placeholders(chunk.length)})`)
        .bind(...chunk)
        .all<{ mailbox_id: number; user_id: number }>();
      for (const row of results) owners.set(row.mailbox_id, row.user_id);
    }

    const transferredIds: number[] = [];
    const unownedIds: number[] = [];
    let alreadyOwned = 0;
    for (const id of ids) {
      const ownerId = owners.get(id);
      if (ownerId === target.id) {
        alreadyOwned += 1;
        continue;
      }
      if (ownerId === undefined) unownedIds.push(id);
      else transferredIds.push(id);
    }
    const newlyIds = [...transferredIds, ...unownedIds];

    if (target.role !== "admin") {
      const countRow = await db
        .prepare("SELECT COUNT(*) AS total FROM user_mailboxes WHERE user_id = ?")
        .bind(target.id)
        .first<{ total: number }>();
      const currentCount = countRow?.total ?? 0;
      if (currentCount + newlyIds.length > target.mailbox_limit) {
        throw new ApiError("MAILBOX_LIMIT_EXCEEDED", "目标用户邮箱数量已达上限", 409);
      }
    }

    if (newlyIds.length > 0) {
      const statements: D1PreparedStatement[] = [];
      for (const chunk of chunkArray(transferredIds, SQL_IN_CHUNK_SIZE)) {
        statements.push(
          db.prepare(`DELETE FROM user_mailboxes WHERE mailbox_id IN (${placeholders(chunk.length)})`).bind(...chunk),
        );
      }
      const now = Date.now();
      for (const id of newlyIds) {
        statements.push(
          db
            .prepare(
              "INSERT INTO user_mailboxes (user_id, mailbox_id, is_pinned, is_favorite, created_at) VALUES (?, ?, 0, 0, ?)",
            )
            .bind(target.id, id, now),
        );
      }
      await db.batch(statements);
    }
    return {
      bound: newlyIds.length,
      transferred: transferredIds.length,
      unowned: unownedIds.length,
      alreadyOwned,
    };
  }

  // action === "unbind"
  if (session.role !== "admin") throw new ApiError("FORBIDDEN", "仅管理员可执行解绑操作", 403);
  await ensureMailboxesExist(db, ids);
  let unbound = 0;
  for (const chunk of chunkArray(ids, SQL_IN_CHUNK_SIZE)) {
    const result = await db
      .prepare(`DELETE FROM user_mailboxes WHERE mailbox_id IN (${placeholders(chunk.length)})`)
      .bind(...chunk)
      .run();
    unbound += result.meta.changes;
  }
  return { unbound };
}
