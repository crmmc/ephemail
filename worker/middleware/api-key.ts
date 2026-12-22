import type { MiddlewareHandler } from "hono";
import { hashApiKey } from "../lib/crypto.ts";
import { ApiError } from "../lib/errors.ts";
import { FixedWindowRateLimiter } from "../lib/rate-limit.ts";
import { getSettings } from "../lib/settings.ts";
import type { AppEnv, UserSession } from "../types.ts";

const LAST_USED_WRITE_INTERVAL_MS = 60_000;
const LAST_USED_PRUNE_THRESHOLD = 1024;

interface ApiKeyAuthRow {
  key_id: number;
  last_used_at: number | null;
  user_id: number;
  username: string;
  role: "admin" | "user";
  can_send: number;
  mailbox_limit: number;
  auth_version: number;
}

const apiKeyRateLimiter = new FixedWindowRateLimiter();
// 以 key hash 为键：内存记录上次写入时间，避免每次请求都写 D1。
const lastUsedWrites = new Map<string, number>();

function extractApiKey(headers: Headers): string | null {
  const authorization = headers.get("authorization");
  if (authorization !== null) {
    const match = authorization.trim().match(/^Bearer\s+(.+)$/i);
    if (match !== null) {
      const key = match[1].trim();
      if (key !== "") return key;
    }
  }
  const xApiKey = headers.get("x-api-key");
  if (xApiKey !== null) {
    const key = xApiKey.trim();
    if (key !== "") return key;
  }
  return null;
}

function pruneLastUsedWrites(now: number): void {
  if (lastUsedWrites.size < LAST_USED_PRUNE_THRESHOLD) return;
  for (const [keyHash, writtenAt] of lastUsedWrites) {
    if (now - writtenAt >= LAST_USED_WRITE_INTERVAL_MS) lastUsedWrites.delete(keyHash);
  }
}

async function touchLastUsedAt(
  db: D1Database,
  keyHash: string,
  keyId: number,
  dbLastUsedAt: number | null,
): Promise<void> {
  const now = Date.now();
  pruneLastUsedWrites(now);
  const memoryLast = lastUsedWrites.get(keyHash);
  if (memoryLast !== undefined && now - memoryLast < LAST_USED_WRITE_INTERVAL_MS) return;
  if (dbLastUsedAt !== null && now - dbLastUsedAt < LAST_USED_WRITE_INTERVAL_MS) {
    lastUsedWrites.set(keyHash, dbLastUsedAt);
    return;
  }
  lastUsedWrites.set(keyHash, now);
  try {
    await db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(now, keyId).run();
  } catch (error) {
    console.warn("api_key_last_used_update_failed", {
      keyId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export const apiKeyMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const fullKey = extractApiKey(c.req.raw.headers);
  if (fullKey === null) throw new ApiError("UNAUTHORIZED", "未提供有效的 API Key", 401);

  const keyHash = await hashApiKey(fullKey);
  const db = c.env.TEMP_MAIL_DB;
  const row = await db
    .prepare(
      "SELECT k.id AS key_id, k.last_used_at, u.id AS user_id, u.username, u.role, " +
        "u.can_send, u.mailbox_limit, u.auth_version " +
        "FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ?",
    )
    .bind(keyHash)
    .first<ApiKeyAuthRow>();
  if (row === null) throw new ApiError("UNAUTHORIZED", "API Key 无效或已吊销", 401);

  const settings = await getSettings(db);
  // 按用户计数：同一用户名下所有 Key 共享一个窗口，多建 Key 不会放大配额。
  const rate = apiKeyRateLimiter.consume(String(row.user_id), settings.apiKeyRateLimitPerMinute);
  if (!rate.allowed) {
    c.header("Retry-After", String(rate.retryAfterSeconds));
    throw new ApiError("RATE_LIMITED", "API Key 调用过于频繁，请稍后再试", 429);
  }

  await touchLastUsedAt(db, keyHash, row.key_id, row.last_used_at);

  const session: UserSession = {
    role: row.role === "admin" ? "admin" : "user",
    userId: row.user_id,
    username: row.username,
    canSend: row.role === "admin" ? true : row.can_send === 1,
    mailboxLimit: row.mailbox_limit,
    authVersion: row.auth_version,
  };
  // Key 身份即所属用户，写入 session 以复用内部内容访问的归属校验。
  c.set("session", session);
  await next();
};
