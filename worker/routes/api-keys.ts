import { Hono } from "hono";
import { createApiKey, deleteApiKey, listApiKeys } from "../lib/api-keys.ts";
import { ApiError } from "../lib/errors.ts";
import { ok, readJsonBody } from "../lib/response.ts";
import { parseIdParam } from "../lib/validation.ts";
import { getSession, requireRole } from "../middleware/session.ts";
import type { AppEnv } from "../types.ts";

export const apiKeyRoutes = new Hono<AppEnv>();

apiKeyRoutes.get("/api-keys", requireRole("admin", "user"), async (c) => {
  const session = getSession(c);
  if (session === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  return ok(c, { items: await listApiKeys(c.env.TEMP_MAIL_DB, session) });
});

apiKeyRoutes.post("/api-keys", requireRole("admin", "user"), async (c) => {
  const session = getSession(c);
  if (session === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  const created = await createApiKey(c.env.TEMP_MAIL_DB, session, await readJsonBody(c.req.raw));
  return ok(c, created);
});

apiKeyRoutes.delete("/api-keys/:id", requireRole("admin", "user"), async (c) => {
  const session = getSession(c);
  if (session === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  const keyId = parseIdParam(c.req.param("id"), "API 密钥 id");
  await deleteApiKey(c.env.TEMP_MAIL_DB, session, keyId);
  return ok(c, { deleted: true });
});
