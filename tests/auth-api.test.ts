import assert from "node:assert/strict";
import { test } from "node:test";
import { hashPassword } from "../worker/lib/crypto.ts";
import { signSessionToken } from "../worker/lib/jwt.ts";
import { authenticateMailbox, authenticateUser } from "../worker/routes/auth.ts";
import { SESSION_COOKIE_NAME, createTestApp, createTestEnv, jsonRequest, type TestApp, type TestEnv } from "./harness/app.ts";
import { applyInitSql } from "./harness/d1.ts";

let ipCounter = 0;
const nextIp = (): string => `198.51.100.${(ipCounter += 1)}`;

async function setupEnv(overrides: Partial<TestEnv> = {}): Promise<TestEnv> {
  const env = createTestEnv(overrides);
  await applyInitSql(env.TEMP_MAIL_DB);
  return env;
}

function login<T = unknown>(app: TestApp, username: string, password: string, ip: string = nextIp()) {
  return jsonRequest<T>(app, "/api/login", { method: "POST", json: { username, password }, headers: { "cf-connecting-ip": ip } });
}

async function loginData(app: TestApp, username: string, password: string): Promise<Record<string, unknown>> {
  const response = await login<Record<string, unknown>>(app, username, password);
  assert.ok(response.status === 200 && response.body.ok, "login failed");
  return response.body.ok ? response.body.data : {};
}

async function sessionData(app: TestApp): Promise<Record<string, unknown>> {
  const response = await jsonRequest<Record<string, unknown>>(app, "/api/session");
  assert.ok(response.status === 200 && response.body.ok, "session request failed");
  return response.body.ok ? response.body.data : {};
}

function sessionCookie(response: Response): string {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(`${SESSION_COOKIE_NAME}=`));
  assert.ok(cookie, "session cookie missing");
  return cookie;
}

async function seedUser(env: TestEnv, username: string, password: string, role: "admin" | "user" = "user", extra: { canSend?: boolean; mailboxLimit?: number } = {}): Promise<number> {
  const result = await env.TEMP_MAIL_DB.prepare("INSERT INTO users (username, password_hash, role, can_send, mailbox_limit, auth_version, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)")
    .bind(username, await hashPassword(password), role, role === "admin" || extra.canSend === true ? 1 : 0, extra.mailboxLimit ?? (role === "admin" ? 9999 : 10), Date.now()).run();
  return result.meta.last_row_id;
}

async function seedMailbox(env: TestEnv, address: string, options: { password?: string; canLogin?: boolean; viewWindowHours?: number | null } = {}): Promise<number> {
  const at = address.indexOf("@");
  const passwordHash = options.password === undefined ? null : await hashPassword(options.password);
  const result = await env.TEMP_MAIL_DB.prepare("INSERT INTO mailboxes (address, local_part, domain, password_hash, can_login, view_window_hours, auth_version, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)")
    .bind(address, address.slice(0, at), address.slice(at + 1), passwordHash, options.canLogin === true ? 1 : 0, options.viewWindowHours ?? null, Date.now()).run();
  return result.meta.last_row_id;
}

test("admin is seeded on first login and later logins use only the DB hash", async () => {
  const env = await setupEnv({ ADMIN_NAME: " RootAdmin ", ADMIN_PASSWORD: "env-admin-initial-9" });
  const app = createTestApp(env);
  const loggedIn = await login(app, "RootAdmin", "env-admin-initial-9");
  assert.deepEqual([loggedIn.status, loggedIn.body], [200, { ok: true, data: { role: "admin", username: "rootadmin", canSend: true, mailboxLimit: 9999, defaultViewWindowHours: 24 } }]);
  const cookie = sessionCookie(loggedIn);
  for (const part of ["HttpOnly", "SameSite=Strict", "Path=/", "Max-Age=604800"]) assert.ok(cookie.includes(part), part);
  assert.equal(cookie.includes("Secure"), false);
  assert.deepEqual(await sessionData(app), { authenticated: true, role: "admin", username: "rootadmin", canSend: true, mailboxLimit: 9999, defaultViewWindowHours: 24 });
  const adminLogout = await jsonRequest(app, "/api/logout", { method: "POST" });
  assert.deepEqual([adminLogout.status, adminLogout.body], [200, { ok: true, data: { loggedOut: true } }]);
  assert.equal(app.cookies.get(SESSION_COOKIE_NAME), undefined);
  const adminRow = await env.TEMP_MAIL_DB
    .prepare("SELECT id, role, can_send, mailbox_limit, password_hash FROM users WHERE username = ?")
    .bind("rootadmin")
    .first<{ id: number; role: string; can_send: number; mailbox_limit: number; password_hash: string }>();
  assert.ok(adminRow);
  assert.deepEqual([adminRow.role, adminRow.can_send, adminRow.mailbox_limit], ["admin", 1, 9999]);
  assert.match(adminRow.password_hash, /^pbkdf2:sha256:/);
  await env.TEMP_MAIL_DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword("changed-in-ui-pass"), adminRow.id).run();
  const stale = await login(createTestApp(env), "rootadmin", "env-admin-initial-9");
  assert.deepEqual([stale.status, stale.body], [401, { ok: false, error: { code: "INVALID_CREDENTIALS", message: "账号或密码错误" } }]);
  assert.equal((await login(createTestApp(env), "rootadmin", "changed-in-ui-pass")).status, 200);
  const otherEnv: TestEnv = { ...env, ADMIN_NAME: "otherroot", ADMIN_PASSWORD: "test-other-pass-9" };
  assert.equal((await login(createTestApp(otherEnv), "otherroot", "test-other-pass-9")).status, 401);
  assert.equal(await env.TEMP_MAIL_DB.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'admin'").first<number>("total"), 1);
});

test("admin seeding requires ADMIN_PASSWORD and keeps a single row under concurrent first logins", async () => {
  const noPasswordEnv = await setupEnv({ ADMIN_PASSWORD: "" });
  assert.equal((await login(createTestApp(noPasswordEnv), "admin", "anything")).status, 401);
  assert.equal(await noPasswordEnv.TEMP_MAIL_DB.prepare("SELECT COUNT(*) AS total FROM users").first<number>("total"), 0);
  const env = await setupEnv({ ADMIN_PASSWORD: "test-admin-pass-2" });
  const [first, second] = await Promise.all([
    login(createTestApp(env), "admin", "test-admin-pass-2"),
    login(createTestApp(env), "admin", "test-admin-pass-2"),
  ]);
  assert.deepEqual([first.status, second.status], [200, 200]);
  assert.equal(await env.TEMP_MAIL_DB.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'admin'").first<number>("total"), 1);
});

test("user login, session, logout, and credential or input errors follow the contract", async () => {
  const env = await setupEnv();
  await seedUser(env, "alice", "alice-pass-1", "user", { canSend: true, mailboxLimit: 3 });
  const app = createTestApp(env);
  const loggedIn = await loginData(app, "  ALICE ", "alice-pass-1");
  assert.deepEqual(loggedIn, { role: "user", username: "alice", canSend: true, mailboxLimit: 3, defaultViewWindowHours: 24 });
  assert.ok(app.cookies.get(SESSION_COOKIE_NAME));
  assert.deepEqual(await sessionData(app), { authenticated: true, ...loggedIn });
  assert.deepEqual(await sessionData(createTestApp(env)), { authenticated: false });
  const wrongPassword = await login(createTestApp(env), "alice", "wrong-pass");
  assert.deepEqual([wrongPassword.status, wrongPassword.body], [401, { ok: false, error: { code: "INVALID_CREDENTIALS", message: "账号或密码错误" } }]);
  assert.equal((await login(createTestApp(env), "nobody", "whatever")).status, 401);
  const malformed = await jsonRequest(createTestApp(env), "/api/login", { method: "POST", body: "{not-json", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() } });
  assert.deepEqual([malformed.status, malformed.body.ok ? "" : malformed.body.error.code], [400, "VALIDATION_ERROR"]);
  assert.equal((await login(createTestApp(env), "alice", "")).status, 400);
  const logout = await jsonRequest(app, "/api/logout", { method: "POST" });
  assert.deepEqual([logout.status, logout.body], [200, { ok: true, data: { loggedOut: true } }]);
  assert.equal(app.cookies.get(SESSION_COOKIE_NAME), undefined);
  assert.deepEqual(await sessionData(app), { authenticated: false });
});

test("mailbox login requires a password, enforces can_login, and resolves the effective view window", async () => {
  const env = await setupEnv();
  const password = "custom-pass-1";
  await seedMailbox(env, "nopass@example.com", { canLogin: true });
  await seedMailbox(env, "custom@example.com", { canLogin: true, password });
  await seedMailbox(env, "locked@example.com", { canLogin: false, password });
  await seedMailbox(env, "override@example.com", { canLogin: true, password, viewWindowHours: 48 });
  await seedMailbox(env, "unlimited@example.com", { canLogin: true, password, viewWindowHours: 0 });
  // 未设密码的邮箱即使 can_login = 1 也不能登录，地址不再等于口令。
  const noPassword = await login(createTestApp(env), "nopass@example.com", "nopass@example.com");
  assert.deepEqual([noPassword.status, noPassword.body], [401, { ok: false, error: { code: "INVALID_CREDENTIALS", message: "账号或密码错误" } }]);
  const app = createTestApp(env);
  const customData = await loginData(app, " Custom@Example.com ", password);
  assert.deepEqual(customData, {
    role: "mailbox", username: "custom@example.com",
    mailbox: { address: "custom@example.com", effectiveViewWindowHours: 24, passwordIsDefault: false },
    defaultViewWindowHours: 24,
  });
  assert.deepEqual(await sessionData(app), { authenticated: true, ...customData });
  const mailboxLogout = await jsonRequest(app, "/api/logout", { method: "POST" });
  assert.deepEqual([mailboxLogout.status, mailboxLogout.body], [200, { ok: true, data: { loggedOut: true } }]);
  assert.equal(app.cookies.get(SESSION_COOKIE_NAME), undefined);
  assert.equal((await login(createTestApp(env), "custom@example.com", "custom@example.com")).status, 401);
  assert.equal((await login(createTestApp(env), "locked@example.com", password)).status, 401);
  assert.equal((await login(createTestApp(env), "nobody@example.com", "nobody@example.com")).status, 401);
  const effectiveWindow = async (address: string): Promise<unknown> => {
    const data = await loginData(createTestApp(env), address, password);
    return (data.mailbox as { effectiveViewWindowHours: number }).effectiveViewWindowHours;
  };
  assert.equal(await effectiveWindow("override@example.com"), 48);
  assert.equal(await effectiveWindow("unlimited@example.com"), 0);
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(0, "default_view_window_hours").run();
  assert.equal(await effectiveWindow("custom@example.com"), 0);
});

test("login verifies exactly one password hash whether or not the account can log in", async () => {
  const env = await setupEnv();
  const password = "custom-pass-1";
  const aliceId = await seedUser(env, "alice", password);
  const customId = await seedMailbox(env, "custom@example.com", { canLogin: true, password });
  await seedMailbox(env, "locked@example.com", { canLogin: false, password });
  await seedMailbox(env, "nopass@example.com", { canLogin: true });
  const db = env.TEMP_MAIL_DB;
  // 账号不存在、密码错误、邮箱不存在、未开启登录、未设密码：每一种都恰好执行一次哈希校验再返回 null。
  const cases = [
    ["user", "nobody", "whatever"], ["user", "alice", "wrong-pass"],
    ["mailbox", "missing@example.com", password], ["mailbox", "locked@example.com", password],
    ["mailbox", "nopass@example.com", "nopass@example.com"], ["mailbox", "custom@example.com", "wrong-pass"],
  ] as const;
  for (const [kind, username, attempt] of cases) {
    let verified = 0;
    const verify = async () => {
      verified += 1;
      return false;
    };
    const session = kind === "user"
      ? await authenticateUser(db, username, attempt, verify)
      : await authenticateMailbox(db, username, attempt, verify);
    assert.deepEqual([session, verified], [null, 1], `${kind} ${username}`);
  }
  let accepted = 0;
  const acceptCorrect = async (attempt: string, stored: string) => {
    accepted += 1;
    return attempt === password && stored.startsWith("pbkdf2:sha256:");
  };
  const userSession = await authenticateUser(db, "alice", password, acceptCorrect);
  const mailboxSession = await authenticateMailbox(db, "custom@example.com", password, acceptCorrect);
  assert.deepEqual([userSession, mailboxSession, accepted], [
    { role: "user", userId: aliceId, username: "alice", canSend: false, mailboxLimit: 10, authVersion: 0 },
    { role: "mailbox", mailboxId: customId, mailboxAddress: "custom@example.com", authVersion: 0, viewWindowHours: null, passwordIsDefault: false },
    2,
  ]);
  // 默认校验器对占位哈希真的跑一次 PBKDF2（而不是因格式不合法直接返回），否则抹平时序的目的落空。
  const originalDeriveBits = crypto.subtle.deriveBits.bind(crypto.subtle);
  let derived = 0;
  crypto.subtle.deriveBits = async (...args: Parameters<typeof crypto.subtle.deriveBits>) => {
    derived += 1;
    return originalDeriveBits(...args);
  };
  try {
    assert.equal((await login(createTestApp(env), "nobody", "whatever")).status, 401);
  } finally {
    crypto.subtle.deriveBits = originalDeriveBits;
  }
  assert.equal(derived, 1);
});

test("session expiry follows token exp, login reads session_expire_days, and existing tokens stay valid", async () => {
  const env = await setupEnv();
  const userId = await seedUser(env, "alice", "alice-pass-1");
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(3, "session_expire_days").run();
  const app = createTestApp(env);
  const response = await login(app, "alice", "alice-pass-1");
  assert.equal(response.status, 200);
  assert.ok(sessionCookie(response).includes("Max-Age=259200"));
  const token = app.cookies.get(SESSION_COOKIE_NAME);
  assert.ok(token);
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { iat: number; exp: number; av: number; role: string };
  assert.deepEqual([payload.exp - payload.iat, payload.av, payload.role], [3 * 86_400, 0, "user"]);
  await env.TEMP_MAIL_DB.prepare("UPDATE settings SET value = ? WHERE key = ?").bind(1, "session_expire_days").run();
  assert.deepEqual(await sessionData(app), { authenticated: true, role: "user", username: "alice", canSend: false, mailboxLimit: 10, defaultViewWindowHours: 24 });
  const expiredToken = await signSessionToken(env.JWT_TOKEN, { sub: String(userId), role: "user", username: "alice", userId, av: 0 }, { expireDays: 1, nowMs: Date.now() - 2 * 86_400_000 });
  const expiredApp = createTestApp(env);
  expiredApp.cookies.set(SESSION_COOKIE_NAME, expiredToken);
  const expired = await jsonRequest(expiredApp, "/api/session");
  assert.deepEqual(expired.body, { ok: true, data: { authenticated: false } });
  assert.equal(expiredApp.cookies.get(SESSION_COOKIE_NAME), undefined);
  assert.ok(expired.headers.getSetCookie().join(";").includes("Max-Age=0"));
});

test("auth_version changes, login disablement, and deletions invalidate existing sessions", async () => {
  const env = await setupEnv();
  const mailboxPassword = "box-ssqj-vht-181";
  const userId = await seedUser(env, "alice", "alice-pass-1");
  const mailboxId = await seedMailbox(env, "box@example.com", { canLogin: true, password: mailboxPassword });
  const userApp = createTestApp(env);
  assert.equal((await login(userApp, "alice", "alice-pass-1")).status, 200);
  await env.TEMP_MAIL_DB.prepare("UPDATE users SET auth_version = auth_version + 1 WHERE id = ?").bind(userId).run();
  assert.deepEqual(await sessionData(userApp), { authenticated: false });
  assert.equal(userApp.cookies.get(SESSION_COOKIE_NAME), undefined);
  const secondUserApp = createTestApp(env);
  assert.equal((await login(secondUserApp, "alice", "alice-pass-1")).status, 200);
  await env.TEMP_MAIL_DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
  assert.deepEqual(await sessionData(secondUserApp), { authenticated: false });
  const mailboxApp = createTestApp(env);
  assert.equal((await login(mailboxApp, "box@example.com", mailboxPassword)).status, 200);
  const oldMailboxToken = mailboxApp.cookies.get(SESSION_COOKIE_NAME);
  assert.ok(oldMailboxToken);
  await env.TEMP_MAIL_DB.prepare("UPDATE mailboxes SET can_login = 0, auth_version = auth_version + 1 WHERE id = ?").bind(mailboxId).run();
  assert.deepEqual(await sessionData(mailboxApp), { authenticated: false });
  await env.TEMP_MAIL_DB.prepare("UPDATE mailboxes SET can_login = 1 WHERE id = ?").bind(mailboxId).run();
  const replayedApp = createTestApp(env);
  replayedApp.cookies.set(SESSION_COOKIE_NAME, oldMailboxToken);
  assert.deepEqual(await sessionData(replayedApp), { authenticated: false });
  const freshMailboxApp = createTestApp(env);
  assert.equal((await login(freshMailboxApp, "box@example.com", mailboxPassword)).status, 200);
  await env.TEMP_MAIL_DB.prepare("DELETE FROM mailboxes WHERE id = ?").bind(mailboxId).run();
  assert.deepEqual(await sessionData(freshMailboxApp), { authenticated: false });
});

test("mailbox password change reissues a session, revokes old tokens, and enforces roles and input", async () => {
  const env = await setupEnv();
  const mailboxPassword = "box-ssqj-vht-181";
  const mailboxId = await seedMailbox(env, "box@example.com", { canLogin: true, password: mailboxPassword });
  await seedUser(env, "alice", "alice-pass-1");
  await seedUser(env, "admin", "admin-pass-1", "admin");
  const app = createTestApp(env);
  assert.equal((await login(app, "box@example.com", mailboxPassword)).status, 200);
  const oldToken = app.cookies.get(SESSION_COOKIE_NAME);
  assert.ok(oldToken);
  const changed = await jsonRequest(app, "/api/mailbox/password", { method: "POST", json: { currentPassword: mailboxPassword, newPassword: "test-mailbox-pass-7" } });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.body, { ok: true, data: { updated: true, session: { authenticated: true, role: "mailbox", username: "box@example.com", mailbox: { address: "box@example.com", effectiveViewWindowHours: 24, passwordIsDefault: false }, defaultViewWindowHours: 24 } } });
  const newToken = app.cookies.get(SESSION_COOKIE_NAME);
  assert.ok(newToken !== undefined && newToken !== oldToken);
  const row = await env.TEMP_MAIL_DB.prepare("SELECT password_hash, auth_version FROM mailboxes WHERE id = ?").bind(mailboxId).first<{ password_hash: string; auth_version: number }>();
  assert.ok(row !== null && row.password_hash.startsWith("pbkdf2:sha256:") && row.auth_version === 1);
  assert.equal((await sessionData(app)).authenticated, true);
  const oldApp = createTestApp(env);
  oldApp.cookies.set(SESSION_COOKIE_NAME, oldToken);
  assert.deepEqual(await sessionData(oldApp), { authenticated: false });
  const replayApp = createTestApp(env);
  replayApp.cookies.set(SESSION_COOKIE_NAME, oldToken);
  const replayed = await jsonRequest(replayApp, "/api/mailbox/password", { method: "POST", json: { currentPassword: "x", newPassword: "test-mailbox-pass-7" } });
  assert.equal(replayed.status, 401);
  assert.equal(replayed.body.ok ? "" : replayed.body.error.code, "UNAUTHORIZED");
  assert.ok(replayed.headers.getSetCookie().join(";").includes("Max-Age=0"));
  assert.equal((await login(createTestApp(env), "box@example.com", mailboxPassword)).status, 401);
  assert.equal((await login(createTestApp(env), "box@example.com", "box@example.com")).status, 401);
  const nextApp = createTestApp(env);
  assert.equal((await login(nextApp, "box@example.com", "test-mailbox-pass-7")).status, 200);
  const wrongCurrent = await jsonRequest(nextApp, "/api/mailbox/password", { method: "POST", json: { currentPassword: "not-current", newPassword: "test-mailbox-pass-7" } });
  assert.deepEqual([wrongCurrent.status, wrongCurrent.body.ok ? "" : wrongCurrent.body.error.code], [401, "INVALID_CREDENTIALS"]);
  const shortNew = await jsonRequest(nextApp, "/api/mailbox/password", { method: "POST", json: { currentPassword: "test-mailbox-pass-7", newPassword: "12345" } });
  assert.deepEqual([shortNew.status, shortNew.body.ok ? "" : shortNew.body.error.code], [400, "VALIDATION_ERROR"]);
  const anonymous = await jsonRequest(createTestApp(env), "/api/mailbox/password", { method: "POST", json: { currentPassword: "x", newPassword: "test-mailbox-pass-7" } });
  assert.deepEqual([anonymous.status, anonymous.body], [401, { ok: false, error: { code: "UNAUTHORIZED", message: "未登录或会话已失效" } }]);
  // 升级前遗留的「无密码但已登录」会话：地址不能再当作当前密码。
  const legacyId = await seedMailbox(env, "legacy@example.com", { canLogin: true });
  const legacyApp = createTestApp(env);
  legacyApp.cookies.set(SESSION_COOKIE_NAME, await signSessionToken(env.JWT_TOKEN, { sub: String(legacyId), role: "mailbox", username: "legacy@example.com", mailboxId: legacyId, mailboxAddress: "legacy@example.com", av: 0 }, { expireDays: 1 }));
  const legacyChanged = await jsonRequest(legacyApp, "/api/mailbox/password", { method: "POST", json: { currentPassword: "legacy@example.com", newPassword: "test-mailbox-pass-7" } });
  assert.deepEqual([legacyChanged.status, legacyChanged.body.ok ? "" : legacyChanged.body.error.code], [401, "INVALID_CREDENTIALS"]);
  assert.equal(await env.TEMP_MAIL_DB.prepare("SELECT password_hash FROM mailboxes WHERE id = ?").bind(legacyId).first("password_hash"), null);
  for (const [username, password] of [["alice", "alice-pass-1"], ["admin", "admin-pass-1"]] as const) {
    const userApp = createTestApp(env);
    assert.equal((await login(userApp, username, password)).status, 200);
    const forbidden = await jsonRequest(userApp, "/api/mailbox/password", { method: "POST", json: { currentPassword: "x", newPassword: "test-mailbox-pass-7" } });
    assert.deepEqual([forbidden.status, forbidden.body.ok ? "" : forbidden.body.error.code], [403, "FORBIDDEN"], username);
  }
});

test("login is rate limited per IP after ten attempts and other IPs are unaffected", async () => {
  const env = await setupEnv();
  await seedUser(env, "alice", "alice-pass-1");
  const ip = "203.0.113.60";
  const app = createTestApp(env);
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    assert.equal((await login(app, "alice", "wrong-pass", ip)).status, 401, `attempt ${attempt}`);
  }
  const blocked = await login(app, "alice", "alice-pass-1", ip);
  assert.deepEqual([blocked.status, blocked.body], [429, { ok: false, error: { code: "RATE_LIMITED", message: "登录请求过于频繁，请稍后再试" } }]);
  assert.equal(blocked.headers.get("retry-after"), "30");
  assert.equal((await login(createTestApp(env), "alice", "alice-pass-1", "203.0.113.61")).status, 200);
});

test("invalid cookies are cleared, https cookies are secure, and unknown routes return the envelope", async () => {
  const env = await setupEnv();
  await seedUser(env, "alice", "alice-pass-1");
  const badCookieApp = createTestApp(env);
  badCookieApp.cookies.set(SESSION_COOKIE_NAME, "not-a-jwt");
  const session = await jsonRequest(badCookieApp, "/api/session");
  assert.deepEqual(session.body, { ok: true, data: { authenticated: false } });
  assert.equal(badCookieApp.cookies.get(SESSION_COOKIE_NAME), undefined);
  assert.ok(session.headers.getSetCookie().join(";").includes("Max-Age=0"));
  const protectedApp = createTestApp(env);
  protectedApp.cookies.set(SESSION_COOKIE_NAME, "not-a-jwt");
  const unauthorized = await jsonRequest(protectedApp, "/api/mailbox/password", { method: "POST", json: { currentPassword: "x", newPassword: "test-mailbox-pass-7" } });
  assert.deepEqual([unauthorized.status, unauthorized.body], [401, { ok: false, error: { code: "UNAUTHORIZED", message: "未登录或会话已失效" } }]);
  assert.ok(unauthorized.headers.getSetCookie().join(";").includes("Max-Age=0"));
  assert.equal(protectedApp.cookies.get(SESSION_COOKIE_NAME), undefined);
  const httpsLogin = await jsonRequest(createTestApp(env), "https://ephemail.test/api/login", {
    method: "POST",
    json: { username: "alice", password: "alice-pass-1" },
    headers: { "cf-connecting-ip": nextIp() },
  });
  assert.equal(httpsLogin.status, 200);
  assert.ok(sessionCookie(httpsLogin).includes("; Secure"));
  const notFound = await jsonRequest(createTestApp(env), "/api/does-not-exist");
  assert.deepEqual([notFound.status, notFound.body], [404, { ok: false, error: { code: "NOT_FOUND", message: "接口不存在" } }]);
  const health = await createTestApp(env).request("/api/health");
  assert.deepEqual([health.status, await health.json()], [200, { ok: true, name: "ephemail" }]);
});
