import { Hono, type Context } from "hono";
import { ApiError } from "../lib/errors.ts";
import { ok } from "../lib/response.ts";
import { parseSentListQuery } from "../lib/send-input.ts";
import { deleteSentEmail, getSentDetail, listSentEmails } from "../lib/sent.ts";
import { parseIdParam } from "../lib/validation.ts";
import { getSession, requireRole } from "../middleware/session.ts";
import type { AppEnv, SessionContext } from "../types.ts";

export const sentRoutes = new Hono<AppEnv>();

function currentSession(c: Context<AppEnv>): SessionContext {
  const session = getSession(c);
  if (session === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  return session;
}

sentRoutes.get("/sent", requireRole("admin", "user"), async (c) => {
  const query = parseSentListQuery(c.req.query());
  return ok(c, await listSentEmails(c.env.TEMP_MAIL_DB, currentSession(c), query));
});

sentRoutes.get("/sent/:id", requireRole("admin", "user"), async (c) => {
  const id = parseIdParam(c.req.param("id"), "发件记录 id");
  return ok(c, await getSentDetail(c.env.TEMP_MAIL_DB, currentSession(c), id));
});

sentRoutes.delete("/sent/:id", requireRole("admin", "user"), async (c) => {
  const id = parseIdParam(c.req.param("id"), "发件记录 id");
  await deleteSentEmail(c.env.TEMP_MAIL_DB, currentSession(c), id);
  return ok(c, { deleted: true });
});
