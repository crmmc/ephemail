import assert from "node:assert/strict";
import { hashPassword } from "../../worker/lib/crypto.ts";
import { ApiError } from "../../worker/lib/errors.ts";
import { createTestApp, createTestEnv, jsonRequest, type TestApp, type TestEnv } from "./app.ts";
import { applyInitSql } from "./d1.ts";
import { resetMailboxCountCache } from "../../worker/email/handler.ts";

export const TEST_PASSWORD = "user-pass-123";
export const TEST_MAILBOX_PASSWORD = "mailbox-rxkq-731";
let attemptIpSequence = 0;

export async function setupMailboxEnv(overrides: Partial<TestEnv> = {}): Promise<TestEnv> {
  // 全站邮箱数缓存是模块级的，每个用例新建数据库前先清空，避免串数。
  resetMailboxCountCache();
  const env = createTestEnv(overrides);
  await applyInitSql(env.TEMP_MAIL_DB);
  return env;
}

export interface SeedUserOptions {
  role?: "admin" | "user";
  mailboxLimit?: number;
}

export async function seedUser(env: TestEnv, username: string, options: SeedUserOptions = {}): Promise<number> {
  const role = options.role ?? "user";
  const result = await env.TEMP_MAIL_DB.prepare(
    "INSERT INTO users (username, password_hash, role, can_send, mailbox_limit, auth_version, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)",
  )
    .bind(
      username,
      await hashPassword(TEST_PASSWORD),
      role,
      role === "admin" ? 1 : 0,
      options.mailboxLimit ?? (role === "admin" ? 9999 : 10),
      Date.now(),
    )
    .run();
  return result.meta.last_row_id;
}

export interface SeedMailboxOptions {
  ownerId?: number;
  /** 给出时写入该密码的哈希；省略则 password_hash 为 NULL（未设置密码，不能登录）。 */
  password?: string;
  canLogin?: boolean;
  forwardTo?: string | null;
  viewWindowHours?: number | null;
  pinned?: boolean;
  favorite?: boolean;
}

export async function seedMailbox(env: TestEnv, address: string, options: SeedMailboxOptions = {}): Promise<number> {
  const at = address.indexOf("@");
  const passwordHash = options.password === undefined ? null : await hashPassword(options.password);
  const result = await env.TEMP_MAIL_DB.prepare(
    "INSERT INTO mailboxes (address, local_part, domain, password_hash, can_login, forward_to, view_window_hours, auth_version, message_count, unread_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)",
  )
    .bind(
      address,
      address.slice(0, at),
      address.slice(at + 1),
      passwordHash,
      options.canLogin === true ? 1 : 0,
      options.forwardTo ?? null,
      options.viewWindowHours ?? null,
      Date.now(),
    )
    .run();
  const mailboxId = result.meta.last_row_id;
  if (options.ownerId !== undefined) {
    await env.TEMP_MAIL_DB.prepare(
      "INSERT INTO user_mailboxes (user_id, mailbox_id, is_pinned, is_favorite, created_at) VALUES (?, ?, ?, ?, ?)",
    )
      .bind(options.ownerId, mailboxId, options.pinned === true ? 1 : 0, options.favorite === true ? 1 : 0, Date.now())
      .run();
  }
  return mailboxId;
}

export function dbFirst<T = unknown>(env: TestEnv, sql: string, ...params: unknown[]): Promise<T | null> {
  return env.TEMP_MAIL_DB.prepare(sql).bind(...params).first<T>();
}

export async function dbValue<T = unknown>(env: TestEnv, sql: string, ...params: unknown[]): Promise<T | null> {
  const row = await env.TEMP_MAIL_DB.prepare(sql).bind(...params).first<Record<string, unknown>>();
  if (row === null) return null;
  const values = Object.values(row);
  return (values[0] ?? null) as T | null;
}

export function dbAll<T = Record<string, unknown>>(env: TestEnv, sql: string, ...params: unknown[]) {
  return env.TEMP_MAIL_DB.prepare(sql).bind(...params).all<T>();
}

export function apiRequest(app: TestApp, method: string, path: string, json?: unknown) {
  return jsonRequest(app, path, { method, json });
}

export async function apiOk<T = any>(app: TestApp, method: string, path: string, json?: unknown): Promise<T> {
  const response = await apiRequest(app, method, path, json);
  assert.equal(response.status, 200, `${method} ${path}`);
  assert.ok(response.body.ok, `${method} ${path}: expected ok envelope`);
  return response.body.ok ? (response.body.data as T) : (null as T);
}

export function errCode(response: { body: { ok: boolean; error?: { code: string } } }): string {
  return response.body.ok ? "" : (response.body.error?.code ?? "");
}

export function assertError(response: { status: number; body: { ok: boolean; error?: { code: string } } }, status: number, code: string): void {
  assert.deepEqual([response.status, errCode(response)], [status, code]);
}

export async function attemptLogin(env: TestEnv, username: string, password: string) {
  attemptIpSequence += 1;
  const ip = `198.18.${Math.floor(attemptIpSequence / 250)}.${attemptIpSequence % 250}`;
  return jsonRequest(createTestApp(env), "/api/login", {
    method: "POST",
    json: { username, password },
    headers: { "cf-connecting-ip": ip },
  });
}

export async function rejectsWithCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => error instanceof ApiError && error.code === code);
}
