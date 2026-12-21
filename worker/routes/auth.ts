import { Hono, type Context } from "hono";
import { hashPassword, verifyPassword } from "../lib/crypto.ts";
import { ApiError } from "../lib/errors.ts";
import { type SessionClaims, type SessionRole, signSessionToken } from "../lib/jwt.ts";
import { getClientIp, LoginRateLimiter } from "../lib/rate-limit.ts";
import { ok, readJsonBody } from "../lib/response.ts";
import { getSettings, type Settings } from "../lib/settings.ts";
import { validatePassword } from "../lib/validation.ts";
import { clearSessionCookie, getSession, requireRole, setSessionCookie } from "../middleware/session.ts";
import type { AppEnv, SessionContext } from "../types.ts";

export const authRoutes = new Hono<AppEnv>();
const loginRateLimiter = new LoginRateLimiter();

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: "admin" | "user";
  can_send: number;
  mailbox_limit: number;
  auth_version: number;
}

interface MailboxRow {
  id: number;
  address: string;
  password_hash: string | null;
  can_login: number;
  auth_version: number;
  view_window_hours: number | null;
}

interface SessionData {
  role: SessionRole;
  username?: string;
  mailbox?: { address: string; effectiveViewWindowHours: number; passwordIsDefault: boolean };
  canSend?: boolean;
  mailboxLimit?: number;
  defaultViewWindowHours: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLoginBody(body: unknown): { username: string; password: string } {
  if (!isRecord(body)) throw new ApiError("VALIDATION_ERROR", "请求体格式错误", 400);
  const { username, password } = body;
  if (typeof username !== "string" || typeof password !== "string" || username.trim() === "" || password === "") {
    throw new ApiError("VALIDATION_ERROR", "用户名和密码不能为空", 400);
  }
  return { username: username.trim().toLowerCase(), password };
}

async function seedAdminIfNeeded(env: Env, db: D1Database, username: string): Promise<void> {
  const adminName = (env.ADMIN_NAME ?? "").trim().toLowerCase();
  const adminPassword = env.ADMIN_PASSWORD ?? "";
  if (adminName === "" || adminPassword === "" || username !== adminName) return;

  const existing = await db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").first<{ id: number }>();
  if (existing !== null) return;

  const passwordHash = await hashPassword(adminPassword);
  try {
    await db
      .prepare(
        "INSERT INTO users (username, password_hash, role, can_send, mailbox_limit, auth_version, created_at) " +
          "VALUES (?, ?, 'admin', 1, 9999, 0, ?)",
      )
      .bind(adminName, passwordHash, Date.now())
      .run();
  } catch (error) {
    // 并发首登由 idx_users_single_admin 兜底：另一请求已创建 admin，后续按 DB 行校验密码。
    console.warn("admin_seed_skipped", { message: error instanceof Error ? error.message : String(error) });
  }
}

// 账号不存在、未开放登录或未设密码时也用它跑一次 PBKDF2，让响应耗时与密码错误一致，避免枚举账号。
const DUMMY_PASSWORD_HASH = "pbkdf2:sha256:mfPOcn9+9OfTQ9mvRbw0DQ==:Tin6mzgMNl4DOG90zunB2J5lkT/bL7ULDfGKgCP+p4s=";

export async function authenticateUser(
  db: D1Database,
  username: string,
  password: string,
  verify: typeof verifyPassword = verifyPassword,
): Promise<SessionContext | null> {
  const row = await db
    .prepare(
      "SELECT id, username, password_hash, role, can_send, mailbox_limit, auth_version FROM users WHERE username = ?",
    )
    .bind(username)
    .first<UserRow>();
  if (row === null) {
    await verify(password, DUMMY_PASSWORD_HASH);
    return null;
  }
  if (!(await verify(password, row.password_hash))) return null;
  const role = row.role === "admin" ? "admin" : "user";
  return {
    role,
    userId: row.id,
    username: row.username,
    canSend: role === "admin" ? true : row.can_send === 1,
    mailboxLimit: row.mailbox_limit,
    authVersion: row.auth_version,
  };
}

export async function authenticateMailbox(
  db: D1Database,
  address: string,
  password: string,
  verify: typeof verifyPassword = verifyPassword,
): Promise<SessionContext | null> {
  const row = await db
    .prepare(
      "SELECT id, address, password_hash, can_login, auth_version, view_window_hours FROM mailboxes WHERE address = ?",
    )
    .bind(address)
    .first<MailboxRow>();
  // password_hash 为 NULL 表示未设置密码：无论 can_login 取值如何都不允许登录。
  if (row === null || row.can_login !== 1 || row.password_hash === null) {
    await verify(password, DUMMY_PASSWORD_HASH);
    return null;
  }
  if (!(await verify(password, row.password_hash))) return null;
  return {
    role: "mailbox",
    mailboxId: row.id,
    mailboxAddress: row.address,
    authVersion: row.auth_version,
    viewWindowHours: row.view_window_hours,
    passwordIsDefault: false,
  };
}

function claimsFromSession(session: SessionContext): SessionClaims {
  if (session.role === "mailbox") {
    return {
      sub: String(session.mailboxId),
      role: "mailbox",
      username: session.mailboxAddress,
      mailboxId: session.mailboxId,
      mailboxAddress: session.mailboxAddress,
      av: session.authVersion,
    };
  }
  return {
    sub: String(session.userId),
    role: session.role,
    username: session.username,
    userId: session.userId,
    av: session.authVersion,
  };
}

function buildSessionData(session: SessionContext, settings: Settings): SessionData {
  if (session.role === "mailbox") {
    return {
      role: "mailbox",
      username: session.mailboxAddress,
      mailbox: {
        address: session.mailboxAddress,
        effectiveViewWindowHours: session.viewWindowHours ?? settings.defaultViewWindowHours,
        passwordIsDefault: session.passwordIsDefault,
      },
      defaultViewWindowHours: settings.defaultViewWindowHours,
    };
  }
  return {
    role: session.role,
    username: session.username,
    canSend: session.canSend,
    mailboxLimit: session.mailboxLimit,
    defaultViewWindowHours: settings.defaultViewWindowHours,
  };
}

async function issueSessionCookie(c: Context<AppEnv>, session: SessionContext, settings: Settings): Promise<void> {
  const token = await signSessionToken(c.env.JWT_TOKEN, claimsFromSession(session), {
    expireDays: settings.sessionExpireDays,
  });
  setSessionCookie(c, token, settings.sessionExpireDays);
}

authRoutes.post("/login", async (c) => {
  const rate = loginRateLimiter.consume(getClientIp(c.req.raw.headers));
  if (!rate.allowed) {
    c.header("Retry-After", String(rate.retryAfterSeconds));
    throw new ApiError("RATE_LIMITED", "登录请求过于频繁，请稍后再试", 429);
  }

  const { username, password } = parseLoginBody(await readJsonBody(c.req.raw));
  const db = c.env.TEMP_MAIL_DB;
  await seedAdminIfNeeded(c.env, db, username);

  const session = username.includes("@")
    ? await authenticateMailbox(db, username, password)
    : await authenticateUser(db, username, password);
  if (session === null) throw new ApiError("INVALID_CREDENTIALS", "账号或密码错误", 401);

  const settings = await getSettings(db);
  await issueSessionCookie(c, session, settings);
  return ok(c, buildSessionData(session, settings));
});

authRoutes.post("/logout", (c) => {
  clearSessionCookie(c);
  return ok(c, { loggedOut: true });
});

authRoutes.get("/session", async (c) => {
  const session = getSession(c);
  if (session === null) return ok(c, { authenticated: false });
  const settings = await getSettings(c.env.TEMP_MAIL_DB);
  return ok(c, { authenticated: true, ...buildSessionData(session, settings) });
});

authRoutes.post("/mailbox/password", requireRole("mailbox"), async (c) => {
  const session = getSession(c);
  if (session === null || session.role !== "mailbox") {
    throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  }

  const body = await readJsonBody(c.req.raw);
  if (!isRecord(body)) throw new ApiError("VALIDATION_ERROR", "请求体格式错误", 400);
  if (typeof body.currentPassword !== "string" || body.currentPassword === "") {
    throw new ApiError("VALIDATION_ERROR", "当前密码不能为空", 400);
  }
  const newPassword = validatePassword(body.newPassword, "新密码");
  const db = c.env.TEMP_MAIL_DB;

  const row = await db
    .prepare("SELECT id, password_hash FROM mailboxes WHERE id = ?")
    .bind(session.mailboxId)
    .first<{ id: number; password_hash: string | null }>();
  if (row === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);

  const passwordValid =
    row.password_hash !== null && (await verifyPassword(body.currentPassword, row.password_hash));
  if (!passwordValid) throw new ApiError("INVALID_CREDENTIALS", "当前密码不正确", 401);

  const passwordHash = await hashPassword(newPassword);
  await db
    .prepare("UPDATE mailboxes SET password_hash = ?, auth_version = auth_version + 1 WHERE id = ?")
    .bind(passwordHash, row.id)
    .run();

  const updated = await db
    .prepare(
      "SELECT id, address, password_hash, can_login, auth_version, view_window_hours FROM mailboxes WHERE id = ?",
    )
    .bind(row.id)
    .first<MailboxRow>();
  if (updated === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);

  const nextSession: SessionContext = {
    role: "mailbox",
    mailboxId: updated.id,
    mailboxAddress: updated.address,
    authVersion: updated.auth_version,
    viewWindowHours: updated.view_window_hours,
    passwordIsDefault: updated.password_hash === null,
  };
  const settings = await getSettings(db);
  await issueSessionCookie(c, nextSession, settings);
  return ok(c, {
    updated: true,
    session: { authenticated: true, ...buildSessionData(nextSession, settings) },
  });
});
