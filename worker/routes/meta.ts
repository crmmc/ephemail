import { Hono } from "hono";
import { parseMailDomains } from "../lib/email-address.ts";
import { ApiError } from "../lib/errors.ts";
import { ok } from "../lib/response.ts";
import { getSession, requireAuth, requireRole } from "../middleware/session.ts";
import type { AppEnv } from "../types.ts";

export const metaRoutes = new Hono<AppEnv>();

metaRoutes.get("/domains", requireAuth, (c) => ok(c, { domains: parseMailDomains(c.env.MAIL_DOMAIN) }));

metaRoutes.get("/me/quota", requireRole("admin", "user"), async (c) => {
  const session = getSession(c);
  if (session === null || session.role === "mailbox") {
    throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  }
  const row = await c.env.TEMP_MAIL_DB.prepare("SELECT COUNT(*) AS total FROM user_mailboxes WHERE user_id = ?")
    .bind(session.userId)
    .first<{ total: number }>();
  return ok(c, {
    used: row?.total ?? 0,
    limit: session.role === "admin" ? null : session.mailboxLimit,
  });
});
