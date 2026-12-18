import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ApiError } from "../lib/errors.ts";
import { type SessionClaims, type SessionRole, verifySessionToken } from "../lib/jwt.ts";
import type { AppEnv, SessionContext } from "../types.ts";

export const SESSION_COOKIE_NAME = "ephemail_session";
const SECONDS_PER_DAY = 86_400;

function isHttpsRequest(c: Context<AppEnv>): boolean {
  return new URL(c.req.url).protocol === "https:";
}

export function setSessionCookie(c: Context<AppEnv>, token: string, expireDays: number): void {
  setCookie(c, SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "Strict",
    path: "/",
    maxAge: Math.floor(expireDays * SECONDS_PER_DAY),
    secure: isHttpsRequest(c),
  });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: "Strict",
    path: "/",
    secure: isHttpsRequest(c),
  });
}

interface UserSessionRow {
  id: number;
  username: string;
  role: "admin" | "user";
  can_send: number;
  mailbox_limit: number;
  auth_version: number;
}

interface MailboxSessionRow {
  id: number;
  address: string;
  can_login: number;
  auth_version: number;
  view_window_hours: number | null;
  password_hash: string | null;
}

async function loadSessionContext(db: D1Database, claims: SessionClaims): Promise<SessionContext | null> {
  if (claims.role === "mailbox") {
    const mailboxId = claims.mailboxId ?? Number(claims.sub);
    if (!Number.isSafeInteger(mailboxId) || mailboxId < 1) return null;
    const row = await db
      .prepare(
        "SELECT id, address, can_login, auth_version, view_window_hours, password_hash FROM mailboxes WHERE id = ?",
      )
      .bind(mailboxId)
      .first<MailboxSessionRow>();
    if (row === null || row.can_login !== 1 || row.auth_version !== claims.av) return null;
    return {
      role: "mailbox",
      mailboxId: row.id,
      mailboxAddress: row.address,
      authVersion: row.auth_version,
      viewWindowHours: row.view_window_hours,
      passwordIsDefault: row.password_hash === null,
    };
  }

  const userId = claims.userId ?? Number(claims.sub);
  if (!Number.isSafeInteger(userId) || userId < 1) return null;
  const row = await db
    .prepare("SELECT id, username, role, can_send, mailbox_limit, auth_version FROM users WHERE id = ?")
    .bind(userId)
    .first<UserSessionRow>();
  if (row === null || row.role !== claims.role || row.auth_version !== claims.av) return null;
  return {
    role: row.role,
    userId: row.id,
    username: row.username,
    canSend: row.role === "admin" ? true : row.can_send === 1,
    mailboxLimit: row.mailbox_limit,
    authVersion: row.auth_version,
  };
}

export const sessionMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  if (token === undefined) {
    c.set("session", null);
    await next();
    return;
  }
  const claims = token === "" ? null : await verifySessionToken(c.env.JWT_TOKEN, token);
  const session = claims === null ? null : await loadSessionContext(c.env.TEMP_MAIL_DB, claims);
  if (session === null) clearSessionCookie(c);
  c.set("session", session);
  await next();
};

export function getSession(c: Context<AppEnv>): SessionContext | null {
  return c.get("session") ?? null;
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (getSession(c) === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  await next();
};

export function requireRole(...roles: SessionRole[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const session = getSession(c);
    if (session === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
    if (!roles.includes(session.role)) throw new ApiError("FORBIDDEN", "无权访问该资源", 403);
    await next();
  };
}
