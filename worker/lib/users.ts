import { hashPassword } from "./crypto.ts";
import { ApiError } from "./errors.ts";
import { revokeMailboxAccessStatements } from "./mailbox-admin.ts";
import type { CreateUserInput, UpdateUserPatch, UsersListQuery } from "./users-input.ts";
import { ValidationError } from "./validation.ts";

export type UserRole = "admin" | "user";

export interface UserDto {
  id: number;
  username: string;
  role: UserRole;
  canSend: boolean;
  mailboxLimit: number;
  mailboxCount: number;
  createdAt: number;
}

export interface AdminStats {
  users: number;
  admins: number;
  canSendUsers: number;
  mailboxes: number;
}

interface UserRow {
  id: number;
  username: string;
  role: string;
  can_send: number;
  mailbox_limit: number;
  mailbox_count: number;
  created_at: number;
}

const USER_SELECT =
  "SELECT u.id, u.username, u.role, u.can_send, u.mailbox_limit, u.created_at, " +
  "(SELECT COUNT(*) FROM user_mailboxes um WHERE um.user_id = u.id) AS mailbox_count FROM users u ";

function likePattern(value: string): string {
  const escaped = value.toLowerCase().replace(/[!%_]/g, (char) => `!${char}`);
  return `%${escaped}%`;
}

function mapUser(row: UserRow): UserDto {
  return {
    id: row.id,
    username: row.username,
    role: row.role === "admin" ? "admin" : "user",
    canSend: row.can_send === 1,
    mailboxLimit: row.mailbox_limit,
    mailboxCount: row.mailbox_count,
    createdAt: row.created_at,
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

async function loadUserRow(db: D1Database, userId: number): Promise<UserRow | null> {
  return db.prepare(`${USER_SELECT}WHERE u.id = ?`).bind(userId).first<UserRow>();
}

async function loadReservedAdminNames(db: D1Database, envAdminName: string): Promise<string[]> {
  const names: string[] = [];
  const normalizedEnv = envAdminName.trim().toLowerCase();
  if (normalizedEnv !== "") names.push(normalizedEnv);
  const adminRow = await db
    .prepare("SELECT username FROM users WHERE role = 'admin' LIMIT 1")
    .first<{ username: string }>();
  if (adminRow !== null) {
    const adminUsername = adminRow.username.trim().toLowerCase();
    if (adminUsername !== "" && !names.includes(adminUsername)) names.push(adminUsername);
  }
  return names;
}

async function ensureUsernameAllowed(db: D1Database, envAdminName: string, username: string): Promise<void> {
  const reservedNames = await loadReservedAdminNames(db, envAdminName);
  if (reservedNames.includes(username)) throw new ValidationError("用户名不能与管理员相同");
}

async function ensureUsernameUnique(
  db: D1Database,
  username: string,
  excludeUserId?: number,
): Promise<void> {
  const row =
    excludeUserId === undefined
      ? await db.prepare("SELECT id FROM users WHERE username = ?").bind(username).first<{ id: number }>()
      : await db
          .prepare("SELECT id FROM users WHERE username = ? AND id <> ?")
          .bind(username, excludeUserId)
          .first<{ id: number }>();
  if (row !== null) throw new ApiError("CONFLICT", "用户名已存在", 409);
}

export async function listUsers(
  db: D1Database,
  query: UsersListQuery,
): Promise<{ items: UserDto[]; nextCursor: number | null }> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (query.query !== "") {
    conditions.push("LOWER(u.username) LIKE ? ESCAPE '!'");
    params.push(likePattern(query.query));
  }
  if (query.cursor !== null) {
    conditions.push("u.id < ?");
    params.push(query.cursor);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")} ` : "";
  const { results } = await db
    .prepare(`${USER_SELECT}${whereSql}ORDER BY u.id DESC LIMIT ?`)
    .bind(...params, query.limit + 1)
    .all<UserRow>();

  const hasMore = results.length > query.limit;
  const pageRows = hasMore ? results.slice(0, query.limit) : results;
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last !== undefined ? last.id : null;
  return { items: pageRows.map(mapUser), nextCursor };
}

export async function createUser(
  db: D1Database,
  envAdminName: string,
  input: CreateUserInput,
): Promise<UserDto> {
  await ensureUsernameAllowed(db, envAdminName, input.username);
  await ensureUsernameUnique(db, input.username);
  const passwordHash = await hashPassword(input.password);
  const now = Date.now();
  let userId: number;
  try {
    const result = await db
      .prepare(
        "INSERT INTO users (username, password_hash, role, can_send, mailbox_limit, auth_version, created_at) " +
          "VALUES (?, ?, 'user', ?, ?, 0, ?)",
      )
      .bind(input.username, passwordHash, input.canSend ? 1 : 0, input.mailboxLimit, now)
      .run();
    userId = result.meta.last_row_id;
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ApiError("CONFLICT", "用户名已存在", 409);
    throw error;
  }
  return {
    id: userId,
    username: input.username,
    role: "user",
    canSend: input.canSend,
    mailboxLimit: input.mailboxLimit,
    mailboxCount: 0,
    createdAt: now,
  };
}

export async function updateUser(
  db: D1Database,
  envAdminName: string,
  userId: number,
  patch: UpdateUserPatch,
): Promise<UserDto> {
  const existing = await loadUserRow(db, userId);
  if (existing === null) throw new ApiError("NOT_FOUND", "用户不存在", 404);
  if (
    existing.role === "admin" &&
    (patch.username !== undefined || patch.mailboxLimit !== undefined || patch.canSend !== undefined)
  ) {
    throw new ApiError("FORBIDDEN", "管理员账号仅可修改密码", 403);
  }
  if (patch.username !== undefined) {
    await ensureUsernameAllowed(db, envAdminName, patch.username);
    if (patch.username !== existing.username) await ensureUsernameUnique(db, patch.username, userId);
  }

  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.username !== undefined) {
    sets.push("username = ?");
    params.push(patch.username);
  }
  if (patch.password !== undefined) {
    sets.push("password_hash = ?");
    params.push(await hashPassword(patch.password));
    sets.push("auth_version = auth_version + 1");
  }
  if (patch.mailboxLimit !== undefined) {
    sets.push("mailbox_limit = ?");
    params.push(patch.mailboxLimit);
  }
  if (patch.canSend !== undefined) {
    sets.push("can_send = ?");
    params.push(patch.canSend ? 1 : 0);
  }
  if (sets.length > 0) {
    const update = db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(...params, userId);
    try {
      // API Key 没有版本号可校验：改密后旧会话靠 auth_version 失效，Key 只能同批删除。
      if (patch.password === undefined) await update.run();
      else await db.batch([update, db.prepare("DELETE FROM api_keys WHERE user_id = ?").bind(userId)]);
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new ApiError("CONFLICT", "用户名已存在", 409);
      throw error;
    }
  }
  const updated = await loadUserRow(db, userId);
  if (updated === null) throw new ApiError("NOT_FOUND", "用户不存在", 404);
  return mapUser(updated);
}

export async function deleteUser(db: D1Database, userId: number): Promise<void> {
  const existing = await db
    .prepare("SELECT id, role FROM users WHERE id = ?")
    .bind(userId)
    .first<{ id: number; role: string }>();
  if (existing === null) throw new ApiError("NOT_FOUND", "用户不存在", 404);
  if (existing.role === "admin") throw new ApiError("FORBIDDEN", "管理员账号不可删除", 403);
  const { results } = await db
    .prepare("SELECT mailbox_id FROM user_mailboxes WHERE user_id = ?")
    .bind(userId)
    .all<{ mailbox_id: number }>();
  await db.batch([
    db.prepare("DELETE FROM api_keys WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM user_mailboxes WHERE user_id = ?").bind(userId),
    // 删除用户即移除归属：与解绑同一批撤销名下邮箱的密码、会话与转发。
    ...revokeMailboxAccessStatements(db, results.map((row) => row.mailbox_id)),
    db.prepare("UPDATE sent_emails SET user_id = NULL WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM users WHERE id = ?").bind(userId),
  ]);
}

export async function getUserStats(db: D1Database): Promise<AdminStats> {
  const row = await db
    .prepare(
      "SELECT (SELECT COUNT(*) FROM users) AS users, " +
        "(SELECT COUNT(*) FROM users WHERE role = 'admin') AS admins, " +
        "(SELECT COUNT(*) FROM users WHERE can_send = 1) AS can_send_users, " +
        "(SELECT COUNT(*) FROM mailboxes) AS mailboxes",
    )
    .first<{ users: number; admins: number; can_send_users: number; mailboxes: number }>();
  return {
    users: row?.users ?? 0,
    admins: row?.admins ?? 0,
    canSendUsers: row?.can_send_users ?? 0,
    mailboxes: row?.mailboxes ?? 0,
  };
}
