import { Hono, type Context } from "hono";
import { ApiError } from "../lib/errors.ts";
import { ok, readJsonBody } from "../lib/response.ts";
import {
  cancelResendSent,
  getResendSentStatus,
  requireSendPermission,
  rescheduleResendSent,
  sendBatchEmails,
  sendSingleEmail,
} from "../lib/send.ts";
import { parseBatchSendBody, parseScheduledAtPatch, parseSendInput } from "../lib/send-input.ts";
import { parseIdParam } from "../lib/validation.ts";
import { getSession, requireRole } from "../middleware/session.ts";
import type { AppEnv, SessionContext } from "../types.ts";

export const sendRoutes = new Hono<AppEnv>();

function currentSession(c: Context<AppEnv>): SessionContext {
  const session = getSession(c);
  if (session === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  return session;
}

sendRoutes.post("/send", requireRole("admin", "user"), async (c) => {
  const session = currentSession(c);
  requireSendPermission(session);
  const input = parseSendInput(await readJsonBody(c.req.raw));
  return ok(c, await sendSingleEmail(c.env.TEMP_MAIL_DB, c.env, session, input));
});

sendRoutes.post("/send/batch", requireRole("admin", "user"), async (c) => {
  const session = currentSession(c);
  requireSendPermission(session);
  const inputs = parseBatchSendBody(await readJsonBody(c.req.raw));
  return ok(c, await sendBatchEmails(c.env.TEMP_MAIL_DB, c.env, session, inputs));
});

sendRoutes.get("/send/:id", requireRole("admin", "user"), async (c) => {
  const id = parseIdParam(c.req.param("id"), "发件记录 id");
  return ok(c, await getResendSentStatus(c.env.TEMP_MAIL_DB, c.env, currentSession(c), id));
});

sendRoutes.patch("/send/:id", requireRole("admin", "user"), async (c) => {
  const id = parseIdParam(c.req.param("id"), "发件记录 id");
  const scheduledAt = parseScheduledAtPatch(await readJsonBody(c.req.raw));
  return ok(c, await rescheduleResendSent(c.env.TEMP_MAIL_DB, c.env, currentSession(c), id, scheduledAt));
});

sendRoutes.post("/send/:id/cancel", requireRole("admin", "user"), async (c) => {
  const id = parseIdParam(c.req.param("id"), "发件记录 id");
  return ok(c, await cancelResendSent(c.env.TEMP_MAIL_DB, c.env, currentSession(c), id));
});
