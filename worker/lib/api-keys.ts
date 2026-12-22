import type { SessionContext } from "../types.ts";
import { apiKeyPrefix, generateApiKey, hashApiKey } from "./crypto.ts";
import { ApiError } from "./errors.ts";
import { ValidationError } from "./validation.ts";

export interface ApiKeyDto {
  id: number;
  name: string;
  prefix: string;
  ownerUsername: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface CreatedApiKey {
  id: number;
  name: string;
  prefix: string;
  key: string;
  createdAt: number;
}

interface ApiKeyRow {
  id: number;
  name: string;
  key_prefix: string;
  created_at: number;
  last_used_at: number | null;
  owner_username: string;
}

const MAX_API_KEY_NAME_LENGTH = 100;
export const MAX_API_KEYS_PER_USER = 10;
const API_KEY_SELECT =
  "SELECT k.id, k.name, k.key_prefix, k.created_at, k.last_used_at, u.username AS owner_username " +
  "FROM api_keys k JOIN users u ON u.id = k.user_id ";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseApiKeyName(body: unknown): string {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  for (const key of Object.keys(body)) {
    if (key !== "name") throw new ValidationError(`存在未知字段：${key}`);
  }
  if (typeof body.name !== "string") throw new ValidationError("密钥名称必须为字符串");
  const name = body.name.trim();
  if (name === "") throw new ValidationError("密钥名称不能为空");
  if (name.length > MAX_API_KEY_NAME_LENGTH) {
    throw new ValidationError(`密钥名称不能超过 ${MAX_API_KEY_NAME_LENGTH} 个字符`);
  }
  return name;
}

export async function listApiKeys(db: D1Database, session: SessionContext): Promise<ApiKeyDto[]> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问该资源", 403);
  const query =
    session.role === "admin"
      ? db.prepare(`${API_KEY_SELECT}ORDER BY k.id DESC`)
      : db.prepare(`${API_KEY_SELECT}WHERE k.user_id = ? ORDER BY k.id DESC`).bind(session.userId);
  const { results } = await query.all<ApiKeyRow>();
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    ownerUsername: row.owner_username,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  }));
}

export async function createApiKey(
  db: D1Database,
  session: SessionContext,
  body: unknown,
): Promise<CreatedApiKey> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问该资源", 403);
  const name = parseApiKeyName(body);
  const fullKey = generateApiKey();
  const keyHash = await hashApiKey(fullKey);
  const prefix = apiKeyPrefix(fullKey);
  const now = Date.now();
  // 数量判断放进同一条 INSERT，避免并发请求绕过上限。
  const result = await db
    .prepare(
      "INSERT INTO api_keys (user_id, name, key_prefix, key_hash, created_at, last_used_at) " +
        "SELECT ?, ?, ?, ?, ?, NULL WHERE (SELECT COUNT(*) FROM api_keys WHERE user_id = ?) < ?",
    )
    .bind(session.userId, name, prefix, keyHash, now, session.userId, MAX_API_KEYS_PER_USER)
    .run();
  if (result.meta.changes === 0) {
    throw new ApiError("CONFLICT", `每个用户最多创建 ${MAX_API_KEYS_PER_USER} 个 API 密钥`, 409);
  }
  return { id: result.meta.last_row_id, name, prefix, key: fullKey, createdAt: now };
}

export async function deleteApiKey(
  db: D1Database,
  session: SessionContext,
  keyId: number,
): Promise<void> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问该资源", 403);
  const row = await db
    .prepare("SELECT id, user_id FROM api_keys WHERE id = ?")
    .bind(keyId)
    .first<{ id: number; user_id: number }>();
  if (row === null) throw new ApiError("NOT_FOUND", "API 密钥不存在", 404);
  if (session.role !== "admin" && row.user_id !== session.userId) {
    throw new ApiError("FORBIDDEN", "无权操作该 API 密钥", 403);
  }
  await db.prepare("DELETE FROM api_keys WHERE id = ?").bind(keyId).run();
}
