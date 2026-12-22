import { Hono, type Context } from "hono";
import { ApiError } from "../lib/errors.ts";
import {
  clearMailboxEmails,
  deleteEmail,
  getEmailDetail,
  getEmailRawBytes,
  listEmails,
  markEmailRead,
} from "../lib/messages.ts";
import { parseEmailListQuery, parseMailboxQuery } from "../lib/messages-input.ts";
import { FixedWindowRateLimiter } from "../lib/rate-limit.ts";
import { ok } from "../lib/response.ts";
import { parseIdParam } from "../lib/validation.ts";
import { getSession } from "../middleware/session.ts";
import type { AppEnv, SessionContext } from "../types.ts";

export const emailRoutes = new Hono<AppEnv>();

export const EMAIL_DETAIL_RATE_LIMIT_PER_MINUTE = 120;
const emailDetailRateLimiter = new FixedWindowRateLimiter();

function requireSession(c: Context<AppEnv>): SessionContext {
  const session = getSession(c);
  if (session === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  return session;
}

function messageIdParam(c: Context<AppEnv>): number {
  return parseIdParam(c.req.param("id"), "邮件 id");
}

function consumeEmailDetailQuota(c: Context<AppEnv>, session: SessionContext): void {
  const subject = session.role === "mailbox" ? `mailbox:${session.mailboxId}` : `user:${session.userId}`;
  const rate = emailDetailRateLimiter.consume(subject, EMAIL_DETAIL_RATE_LIMIT_PER_MINUTE);
  if (!rate.allowed) {
    c.header("Retry-After", String(rate.retryAfterSeconds));
    throw new ApiError("RATE_LIMITED", "邮件详情请求过于频繁，请稍后再试", 429);
  }
}

emailRoutes.get("/emails", async (c) => {
  const session = requireSession(c);
  const query = parseEmailListQuery(c.req.query());
  return ok(c, await listEmails(c.env.TEMP_MAIL_DB, session, query));
});

emailRoutes.delete("/emails", async (c) => {
  const session = requireSession(c);
  const mailbox = parseMailboxQuery(c.req.query());
  return ok(c, await clearMailboxEmails(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, session, mailbox));
});

emailRoutes.get("/emails/:id/raw", async (c) => {
  const session = requireSession(c);
  const id = messageIdParam(c);
  const bytes = await getEmailRawBytes(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, session, id);
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": "message/rfc822",
      "Content-Disposition": `attachment; filename="${id}.eml"`,
      "Cache-Control": "private, no-store",
    },
  });
});

emailRoutes.post("/emails/:id/read", async (c) => {
  const session = requireSession(c);
  return ok(c, await markEmailRead(c.env.TEMP_MAIL_DB, session, messageIdParam(c)));
});

emailRoutes.get("/emails/:id", async (c) => {
  const session = requireSession(c);
  consumeEmailDetailQuota(c, session);
  return ok(c, await getEmailDetail(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, session, messageIdParam(c)));
});

emailRoutes.delete("/emails/:id", async (c) => {
  const session = requireSession(c);
  return ok(c, await deleteEmail(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, session, messageIdParam(c)));
});
