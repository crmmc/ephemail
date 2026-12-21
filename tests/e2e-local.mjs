#!/usr/bin/env node
/**
 * 本地 cf dev 端到端联调脚本。
 * 用法：node tests/e2e-local.mjs --base-url http://localhost:5173
 * 凭据来自仓库根目录 .dev.vars（ADMIN_PASSWORD / 可选 ADMIN_NAME），绝不输出任何敏感值。
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SESSION_COOKIE = "ephemail_session";
const MAX_BATCH = 50;
const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function parseArgs(argv) {
  let baseUrl = "http://localhost:5173";
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--base-url") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error("--base-url 缺少取值");
      baseUrl = value;
      index += 1;
    } else if (arg.startsWith("--base-url=")) {
      baseUrl = arg.slice("--base-url=".length);
    }
  }
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(trimmed)) throw new Error(`--base-url 不合法：${baseUrl}`);
  return trimmed;
}

function parseEnvFile(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  capture(response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";");
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      const isDeletion =
        value === "" ||
        attributes.some((attribute) => {
          const [key, rawValue] = attribute.split("=");
          return key.trim().toLowerCase() === "max-age" && rawValue !== undefined && Number(rawValue.trim()) <= 0;
        });
      if (isDeletion) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  header() {
    if (this.cookies.size === 0) return undefined;
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  get(name) {
    return this.cookies.get(name);
  }

  has(name) {
    return this.cookies.has(name);
  }

  set(name, value) {
    this.cookies.set(name, value);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message}：期望 ${String(expected)}，实际 ${String(actual)}`);
}

function describeError(res) {
  if (res.body !== null && typeof res.body === "object" && res.body.ok === false && res.body.error) {
    return `HTTP ${res.status} ${res.body.error.code}: ${res.body.error.message}`;
  }
  return `HTTP ${res.status}`;
}

function okData(res, label) {
  if (res.body === null || typeof res.body !== "object" || typeof res.body.ok !== "boolean") {
    throw new Error(`${label}：响应不是统一信封（HTTP ${res.status}）`);
  }
  if (res.body.ok !== true || !Object.hasOwn(res.body, "data")) {
    throw new Error(`${label}：期望成功信封，实际 ${describeError(res)}`);
  }
  if (res.status !== 200) throw new Error(`${label}：期望 HTTP 200，实际 HTTP ${res.status}`);
  return res.body.data;
}

function expectError(res, status, code, label) {
  if (res.status !== status) throw new Error(`${label}：期望 HTTP ${status}，实际 ${describeError(res)}`);
  if (res.body === null || typeof res.body !== "object" || res.body.ok !== false || typeof res.body.error?.code !== "string") {
    throw new Error(`${label}：错误响应不是统一失败信封`);
  }
  if (res.body.error.code !== code) {
    throw new Error(`${label}：期望错误码 ${code}，实际 ${res.body.error.code}`);
  }
  if (typeof res.body.error.message !== "string" || res.body.error.message.trim() === "") {
    throw new Error(`${label}：错误响应缺少 message`);
  }
  return res.body.error;
}

function parsePastedAddresses(text, allowedDomains) {
  const tokens = text
    .split(/[\s,，]+/)
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token !== "");
  const unique = [];
  const seen = new Set();
  for (const token of tokens) {
    if (!EMAIL_PATTERN.test(token)) throw new Error(`粘贴地址格式不合法：${token}`);
    const domain = token.slice(token.lastIndexOf("@") + 1);
    if (!allowedDomains.includes(domain)) throw new Error(`粘贴地址域名不在 MAIL_DOMAIN 中：${token}`);
    if (seen.has(token)) continue;
    seen.add(token);
    unique.push(token);
  }
  if (unique.length === 0) throw new Error("粘贴内容中没有有效邮箱地址");
  if (unique.length > MAX_BATCH) throw new Error(`单次最多创建 ${MAX_BATCH} 个邮箱`);
  return unique;
}

let baseUrl;
let adminName;
let adminPassword;
try {
  baseUrl = parseArgs(process.argv.slice(2));
  const envFile = parseEnvFile(readFileSync(resolve(ROOT, ".dev.vars"), "utf8"));
  adminName = (envFile.ADMIN_NAME ?? "").trim().toLowerCase() || "admin";
  adminPassword = envFile.ADMIN_PASSWORD ?? "";
  if (adminPassword === "") throw new Error(".dev.vars 缺少 ADMIN_PASSWORD");
} catch (error) {
  console.log(`FAIL env: ${error instanceof Error ? error.message : "配置读取失败"}`);
  console.log("RESULT pass=0 fail=1");
  process.exit(1);
}

const runId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const loginIpPrefix = `198.18.${Math.floor(Math.random() * 250) + 1}`;
let loginIpCounter = 0;
function nextLoginIp() {
  loginIpCounter += 1;
  return `${loginIpPrefix}.${(loginIpCounter % 250) + 1}`;
}

async function http(jar, method, path, options = {}) {
  const headers = new Headers();
  headers.set("accept", "application/json");
  if (options.json !== undefined) headers.set("content-type", "application/json");
  for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);
  if (options.bearer !== undefined) headers.set("authorization", `Bearer ${options.bearer}`);
  if (options.xApiKey !== undefined) headers.set("x-api-key", options.xApiKey);
  if (jar !== null) {
    const cookie = jar.header();
    if (cookie !== undefined) headers.set("cookie", cookie);
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: options.json === undefined ? undefined : JSON.stringify(options.json),
  });
  if (jar !== null) jar.capture(response);
  const text = await response.text();
  let body = null;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = null;
  }
  return { status: response.status, headers: response.headers, body, text };
}

function fieldCookieHeader(res) {
  return res.headers.getSetCookie().find((header) => header.startsWith(`${SESSION_COOKIE}=`));
}

const state = {
  adminJar: new CookieJar(),
  mailboxJar: new CookieJar(),
  userJar: new CookieJar(),
  adminLoggedIn: false,
  adminLoggedOut: false,
  domains: [],
  domain: "",
  baselineUsed: 0,
  mailboxes: [],
  userIds: [],
  apiKeyIds: [],
  originalSettings: null,
  settingsRestored: false,
  staleMailboxCookie: null,
  apiKey: null,
  apiKeyId: null,
  apiKeyRevoked: false,
  v1Addresses: [],
  userMailboxId: null,
  userMailboxAddress: null,
  mailboxAddress: null,
};

function uniqueAddress(tag) {
  // 本地部分不能含 . + -：创建入口会拒绝会被别名归一化改写的地址。
  return `e2e_${runId}_${tag}@${state.domain}`;
}

function trackMailbox(id, address, owner) {
  const existing = state.mailboxes.find((mailbox) => mailbox.id === id);
  if (existing !== undefined) return existing;
  const mailbox = { id, address, owner, deleted: false };
  state.mailboxes.push(mailbox);
  return mailbox;
}

function requireState(value, label) {
  if (value === null || value === undefined || value === "") throw new Error(`前置状态缺失：${label}`);
  return value;
}

function requireApiKey() {
  return requireState(state.apiKey, "API Key");
}

const results = [];
async function step(name, fn) {
  try {
    await fn();
    results.push(true);
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push(false);
    const reason = error instanceof Error ? error.message : "未知错误";
    console.log(`FAIL ${name}: ${reason}`);
  }
}

async function login(jar, username, password, label) {
  const res = await http(jar, "POST", "/api/login", {
    json: { username, password },
    headers: { "cf-connecting-ip": nextLoginIp() },
  });
  const data = okData(res, label);
  assert(jar.has(SESSION_COOKIE), `${label}：未设置 ${SESSION_COOKIE} Cookie`);
  return { res, data };
}

await step("health", async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  const body = await res.json();
  assertEqual(res.status, 200, "健康检查状态码");
  assert(body.ok === true && body.name === "ephemail", "健康检查响应不符合预期");
});

await step("admin_login", async () => {
  const { res, data } = await login(state.adminJar, adminName, adminPassword, "管理员登录");
  state.adminLoggedIn = true;
  const cookieHeader = fieldCookieHeader(res);
  assert(cookieHeader !== undefined, "登录响应缺少会话 Cookie");
  assert(/;\s*HttpOnly/i.test(cookieHeader), "会话 Cookie 缺少 HttpOnly");
  assert(/;\s*SameSite=Strict/i.test(cookieHeader), "会话 Cookie 缺少 SameSite=Strict");
  assertEqual(data.role, "admin", "登录角色");
  assertEqual(data.username, adminName, "管理员用户名");
  assertEqual(data.canSend, true, "管理员发信权限");
  assertEqual(data.mailboxLimit, 9999, "管理员邮箱配额");
  assert(typeof data.defaultViewWindowHours === "number", "登录响应缺少 defaultViewWindowHours");
});

await step("admin_session", async () => {
  const data = okData(await http(state.adminJar, "GET", "/api/session"), "查询会话");
  assertEqual(data.authenticated, true, "会话认证状态");
  assertEqual(data.role, "admin", "会话角色");
  assertEqual(data.username, adminName, "会话用户名");
});

await step("domains", async () => {
  const data = okData(await http(state.adminJar, "GET", "/api/domains"), "域名列表");
  assert(Array.isArray(data.domains) && data.domains.length > 0, "MAIL_DOMAIN 未配置，/api/domains 为空");
  for (const domain of data.domains) {
    assert(typeof domain === "string" && domain === domain.toLowerCase(), "域名列表应为小写字符串");
  }
  state.domains = [...data.domains];
  state.domain = state.domains.includes("example.test") ? "example.test" : state.domains[0];
});

await step("quota_baseline", async () => {
  const data = okData(await http(state.adminJar, "GET", "/api/me/quota"), "管理员配额");
  assert(typeof data.used === "number" && data.used >= 0, "配额 used 应为非负数字");
  assertEqual(data.limit, null, "管理员配额上限应为 null");
  state.baselineUsed = data.used;
});

await step("mailbox_generate_create", async () => {
  const addresses = [uniqueAddress("r1"), uniqueAddress("r2")];
  for (const address of addresses) {
    assert(EMAIL_PATTERN.test(address), `候选地址格式不正确：${address}`);
    assert(address.endsWith(`@${state.domain}`), "候选地址域名与 MAIL_DOMAIN 不一致");
  }
  const data = okData(
    await http(state.adminJar, "POST", "/api/mailboxes", { json: { addresses } }),
    "创建邮箱（随机候选）",
  );
  assertEqual(data.createdCount, 2, "createdCount");
  assertEqual(data.failedCount, 0, "failedCount");
  assertEqual(data.results.length, 2, "创建结果数量");
  for (const item of data.results) {
    assert(item.success === true, `创建邮箱失败：${item.address}（${item.reason ?? "无原因"}）`);
    assert(typeof item.mailboxId === "number" && item.mailboxId > 0, "创建结果缺少 mailboxId");
    trackMailbox(item.mailboxId, item.address, "admin");
  }
  assertEqual(data.results[0].address, addresses[0], "返回地址应与请求一致");
  state.mailboxAddress = addresses[0];
});

await step("mailbox_paste_batch", async () => {
  const addressC = uniqueAddress("c");
  const addressD = uniqueAddress("d");
  const pasteText = `  ${addressC.toUpperCase()}, ${addressD}\n${addressC}  `;
  const parsed = parsePastedAddresses(pasteText, state.domains);
  assertEqual(parsed.length, 2, "粘贴批量解析应去重为 2 个地址");
  assertEqual(parsed[0], addressC, "粘贴解析应归一化为小写");
  const data = okData(
    await http(state.adminJar, "POST", "/api/mailboxes", { json: { addresses: parsed } }),
    "创建邮箱（粘贴批量）",
  );
  assertEqual(data.createdCount, 2, "createdCount");
  assertEqual(data.failedCount, 0, "failedCount");
  for (const item of data.results) {
    assert(item.success === true, `创建邮箱失败：${item.address}（${item.reason ?? "无原因"}）`);
    trackMailbox(item.mailboxId, item.address, "admin");
  }
});

await step("mailbox_create_validation", async () => {
  const invalidFormat = okData(
    await http(state.adminJar, "POST", "/api/mailboxes", { json: { addresses: ["not-an-email"] } }),
    "创建非法地址",
  );
  assertEqual(invalidFormat.createdCount, 0, "非法地址不应创建成功");
  assertEqual(invalidFormat.failedCount, 1, "非法地址应失败 1 项");
  assert(invalidFormat.results[0].success === false && typeof invalidFormat.results[0].reason === "string", "非法地址应返回失败原因");

  const wrongDomain = okData(
    await http(state.adminJar, "POST", "/api/mailboxes", { json: { addresses: [`bad${runId}@not-allowed.invalid`] } }),
    "创建域外地址",
  );
  assertEqual(wrongDomain.createdCount, 0, "域外地址不应创建成功");
  assertEqual(wrongDomain.failedCount, 1, "域外地址应失败 1 项");
  assert(wrongDomain.results[0].success === false && typeof wrongDomain.results[0].reason === "string", "域外地址应返回失败原因");

  const tooMany = Array.from({ length: MAX_BATCH + 1 }, (_, index) => uniqueAddress(`over${index}`));
  expectError(
    await http(state.adminJar, "POST", "/api/mailboxes", { json: { addresses: tooMany } }),
    400,
    "VALIDATION_ERROR",
    "批量创建超过 50 个",
  );
});

await step("my_mailboxes_list", async () => {
  const data = okData(
    await http(state.adminJar, "GET", `/api/my/mailboxes?query=${encodeURIComponent(runId)}&limit=50`),
    "我的邮箱列表",
  );
  assertEqual(data.items.length, 4, "搜索应返回本次创建的 4 个邮箱");
  assertEqual(data.nextCursor, null, "4 条结果不应有下一页");
  const first = data.items.find((item) => item.address === state.mailboxAddress);
  assert(first !== undefined, "我的邮箱列表缺少目标邮箱");
  assertEqual(first.localPart, state.mailboxAddress.slice(0, state.mailboxAddress.lastIndexOf("@")), "localPart");
  assertEqual(first.domain, state.domain, "domain");
  assert(typeof first.createdAt === "number" && first.createdAt > 0, "createdAt 应为毫秒时间戳");
  assertEqual(first.canLogin, false, "新邮箱默认 canLogin");
  assertEqual(first.forwardTo, null, "新邮箱默认 forwardTo");
  assertEqual(first.passwordIsDefault, true, "新邮箱未设密码标记");
  assertEqual(first.viewWindowHours, null, "新邮箱默认 viewWindowHours");
  assertEqual(first.messageCount, 0, "新邮箱默认 messageCount");
  assertEqual(first.unreadCount, 0, "新邮箱默认 unreadCount");
  assertEqual(first.isPinned, false, "新邮箱默认 isPinned");
  assertEqual(first.isFavorite, false, "新邮箱默认 isFavorite");
});

await step("quota_after_create", async () => {
  const data = okData(await http(state.adminJar, "GET", "/api/me/quota"), "管理员配额");
  assertEqual(data.used, state.baselineUsed + 4, "创建 4 个邮箱后配额 used");
});

await step("managed_mailboxes_filters", async () => {
  const owned = new Set([uniqueAddress("r1"), uniqueAddress("r2"), uniqueAddress("c"), uniqueAddress("d")]);
  const all = okData(
    await http(state.adminJar, "GET", `/api/mailboxes?query=${encodeURIComponent(runId)}&userFilter=all&limit=50`),
    "邮箱管理列表",
  );
  assertEqual(all.items.length, 4, "管理列表应返回 4 个本次邮箱");
  for (const item of all.items) {
    assert(owned.has(item.address), "管理列表地址不在本次创建集合中");
    assert(item.owner !== null && item.owner.username === adminName, "管理列表所属用户应为管理员");
  }
  const unowned = okData(
    await http(state.adminJar, "GET", `/api/mailboxes?query=${encodeURIComponent(runId)}&userFilter=unowned&limit=50`),
    "无主邮箱筛选",
  );
  assertEqual(unowned.items.length, 0, "本次创建的邮箱均有归属，不应出现在无主筛选中");
});

await step("mailbox_binding_pin_favorite", async () => {
  const target = state.mailboxes.find((mailbox) => mailbox.address === state.mailboxAddress);
  const id = requireState(target?.id, "目标邮箱 id");
  const patched = okData(
    await http(state.adminJar, "PATCH", `/api/my/mailboxes/${id}/binding`, { json: { isPinned: true, isFavorite: true } }),
    "置顶收藏邮箱",
  );
  assertEqual(patched.isPinned, true, "isPinned");
  assertEqual(patched.isFavorite, true, "isFavorite");
  const list = okData(
    await http(state.adminJar, "GET", `/api/my/mailboxes?query=${encodeURIComponent(runId)}&limit=50`),
    "我的邮箱列表",
  );
  assertEqual(list.items[0].id, id, "置顶邮箱应排在最前");
  assertEqual(list.items[0].isPinned, true, "列表 isPinned");
  assertEqual(list.items[0].isFavorite, true, "列表 isFavorite");
});

await step("mailbox_edit_view_window", async () => {
  const target = state.mailboxes.find((mailbox) => mailbox.address === uniqueAddress("c"));
  const id = requireState(target?.id, "编辑目标邮箱 id");
  const zero = okData(
    await http(state.adminJar, "PATCH", `/api/mailboxes/${id}`, { json: { viewWindowHours: 0 } }),
    "设置查看窗口为 0",
  );
  assertEqual(zero.viewWindowHours, 0, "viewWindowHours 0 表示不限制");
  const cleared = okData(
    await http(state.adminJar, "PATCH", `/api/mailboxes/${id}`, { json: { viewWindowHours: null } }),
    "恢复查看窗口默认",
  );
  assertEqual(cleared.viewWindowHours, null, "viewWindowHours 留空跟随默认");
  expectError(
    await http(state.adminJar, "PATCH", `/api/mailboxes/${id}`, { json: { viewWindowHours: -1 } }),
    400,
    "VALIDATION_ERROR",
    "查看窗口负数校验",
  );
});

const mailboxPassword = `e2e-${runId}-mbx`;

await step("mailbox_enable_login", async () => {
  const target = state.mailboxes.find((mailbox) => mailbox.address === state.mailboxAddress);
  const id = requireState(target?.id, "目标邮箱 id");
  // 未设密码的邮箱不能开启登录
  expectError(
    await http(state.adminJar, "PATCH", `/api/mailboxes/${id}`, { json: { canLogin: true } }),
    400,
    "PASSWORD_REQUIRED",
    "未设密码开启登录应被拒绝",
  );
  okData(
    await http(state.adminJar, "POST", `/api/mailboxes/${id}/password`, { json: { password: mailboxPassword } }),
    "设置邮箱密码",
  );
  const data = okData(
    await http(state.adminJar, "PATCH", `/api/mailboxes/${id}`, { json: { canLogin: true } }),
    "开启邮箱登录",
  );
  assertEqual(data.canLogin, true, "canLogin 应开启");
  assertEqual(data.passwordIsDefault, false, "设密后不再是未设密码状态");
});

await step("mailbox_login", async () => {
  const address = requireState(state.mailboxAddress, "目标邮箱地址");
  const { data } = await login(state.mailboxJar, address, mailboxPassword, "单邮箱登录");
  assertEqual(data.role, "mailbox", "单邮箱登录角色");
  assertEqual(data.username, address, "单邮箱登录用户名");
  assertEqual(data.mailbox.address, address, "单邮箱登录邮箱地址");
  assertEqual(data.mailbox.passwordIsDefault, false, "已设密码标记");
  assert(typeof data.mailbox.effectiveViewWindowHours === "number", "有效查看窗口应为数字");
  state.staleMailboxCookie = state.mailboxJar.get(SESSION_COOKIE) ?? null;
});

await step("mailbox_session_and_emails", async () => {
  const address = requireState(state.mailboxAddress, "目标邮箱地址");
  const session = okData(await http(state.mailboxJar, "GET", "/api/session"), "单邮箱会话");
  assertEqual(session.authenticated, true, "单邮箱会话认证状态");
  assertEqual(session.role, "mailbox", "单邮箱会话角色");
  assertEqual(session.mailbox.address, address, "单邮箱会话邮箱地址");
  assert(typeof session.defaultViewWindowHours === "number", "单邮箱会话 defaultViewWindowHours");
  const emails = okData(
    await http(state.mailboxJar, "GET", `/api/emails?mailbox=${encodeURIComponent(address)}&limit=50`),
    "单邮箱邮件列表",
  );
  assertEqual(emails.items.length, 0, "新邮箱邮件列表应为空");
  assertEqual(emails.nextAfterId, 0, "空列表 nextAfterId");
  assertEqual(emails.nextBeforeId, null, "空列表 nextBeforeId");
  assertEqual(emails.hasMoreBefore, false, "空列表 hasMoreBefore");
});

await step("mailbox_disable_invalidates_session", async () => {
  const target = state.mailboxes.find((mailbox) => mailbox.address === state.mailboxAddress);
  const id = requireState(target?.id, "目标邮箱 id");
  const disabled = okData(
    await http(state.adminJar, "PATCH", `/api/mailboxes/${id}`, { json: { canLogin: false } }),
    "禁用邮箱登录",
  );
  assertEqual(disabled.canLogin, false, "canLogin 应关闭");
  const session = okData(await http(state.mailboxJar, "GET", "/api/session"), "禁用后会话校验");
  assertEqual(session.authenticated, false, "禁用登录后旧会话应立即失效");
  assert(!state.mailboxJar.has(SESSION_COOKIE), "失效会话 Cookie 应被清理");

  const enabled = okData(
    await http(state.adminJar, "PATCH", `/api/mailboxes/${id}`, { json: { canLogin: true } }),
    "重新开启邮箱登录",
  );
  assertEqual(enabled.canLogin, true, "canLogin 应重新开启");
  const staleCookie = requireState(state.staleMailboxCookie, "旧会话 Cookie");
  const staleJar = new CookieJar();
  staleJar.set(SESSION_COOKIE, staleCookie);
  const staleSession = okData(await http(staleJar, "GET", "/api/session"), "旧会话复活校验");
  assertEqual(staleSession.authenticated, false, "重新开启登录后旧 Cookie 不应复活");
});

await step("mailbox_relogin", async () => {
  const address = requireState(state.mailboxAddress, "目标邮箱地址");
  const { data } = await login(state.mailboxJar, address, mailboxPassword, "单邮箱重新登录");
  assertEqual(data.role, "mailbox", "单邮箱重登角色");
  assertEqual(data.mailbox.address, address, "单邮箱重登地址");
});

await step("mailbox_permission_boundaries", async () => {
  expectError(await http(state.mailboxJar, "GET", "/api/settings"), 403, "FORBIDDEN", "单邮箱访问系统设置");
  expectError(await http(state.mailboxJar, "GET", "/api/users"), 403, "FORBIDDEN", "单邮箱访问用户管理");
  expectError(await http(state.mailboxJar, "GET", "/api/my/mailboxes"), 403, "FORBIDDEN", "单邮箱访问我的邮箱");
  expectError(await http(state.mailboxJar, "GET", "/api/api-keys"), 403, "FORBIDDEN", "单邮箱访问 API 密钥");
  expectError(
    await http(state.mailboxJar, "POST", "/api/mailboxes", { json: { addresses: [uniqueAddress("nope")] } }),
    403,
    "FORBIDDEN",
    "单邮箱创建邮箱",
  );
  expectError(
    await http(state.mailboxJar, "GET", "/api/v1/domains"),
    401,
    "UNAUTHORIZED",
    "单邮箱 Cookie 调用 /api/v1",
  );
});

const userUsername = `e2e-${runId}-u`;
const userPassword = `e2e-${runId}-pass`;

await step("user_create_login", async () => {
  const created = okData(
    await http(state.adminJar, "POST", "/api/users", {
      json: { username: userUsername, password: userPassword, mailboxLimit: 1, canSend: false },
    }),
    "创建普通用户",
  );
  const user = created.user;
  assertEqual(user.username, userUsername, "用户用户名");
  assertEqual(user.role, "user", "新用户角色");
  assertEqual(user.mailboxLimit, 1, "用户邮箱配额");
  assertEqual(user.canSend, false, "用户发信权限");
  state.userIds.push(requireState(user.id, "用户 id"));

  const { data } = await login(state.userJar, userUsername, userPassword, "普通用户登录");
  assertEqual(data.role, "user", "普通用户角色");
  assertEqual(data.canSend, false, "普通用户 canSend");
  assertEqual(data.mailboxLimit, 1, "普通用户 mailboxLimit");
});

await step("user_quota_limit", async () => {
  const addresses = [uniqueAddress("user"), uniqueAddress("user2")];
  const data = okData(
    await http(state.userJar, "POST", "/api/mailboxes", { json: { addresses } }),
    "普通用户创建邮箱",
  );
  assertEqual(data.results.length, 2, "创建结果数量");
  assertEqual(data.createdCount, 1, "配额 1 只应成功 1 个");
  assertEqual(data.failedCount, 1, "第二个邮箱应因配额失败");
  assert(data.results[0].success === true, `第一个邮箱应创建成功：${data.results[0].reason ?? ""}`);
  assert(data.results[1].success === false && typeof data.results[1].reason === "string", "超配额项应返回失败原因");
  assertEqual(data.results[0].address, addresses[0], "第一个地址应与请求一致");
  state.userMailboxId = requireState(data.results[0].mailboxId, "普通用户邮箱 id");
  state.userMailboxAddress = addresses[0];
  trackMailbox(state.userMailboxId, state.userMailboxAddress, "user");

  const quota = okData(await http(state.userJar, "GET", "/api/me/quota"), "普通用户配额");
  assertEqual(quota.used, 1, "普通用户配额 used");
  assertEqual(quota.limit, 1, "普通用户配额 limit");
});

await step("batch_bind_transfer_and_quota", async () => {
  const bindAddress = uniqueAddress("bind");
  const created = okData(
    await http(state.adminJar, "POST", "/api/mailboxes", { json: { addresses: [bindAddress] } }),
    "创建待转移邮箱",
  );
  assertEqual(created.createdCount, 1, "待转移邮箱创建");
  const bindMailboxId = requireState(created.results[0].mailboxId, "待转移邮箱 id");
  const bindMailbox = trackMailbox(bindMailboxId, bindAddress, "admin");
  const userId = requireState(state.userIds[0], "普通用户 id");

  expectError(
    await http(state.adminJar, "POST", "/api/mailboxes/batch", {
      json: { ids: [bindMailboxId], action: "bind", targetUserId: userId },
    }),
    409,
    "MAILBOX_LIMIT_EXCEEDED",
    "批量绑定超出目标用户配额",
  );

  const updated = okData(
    await http(state.adminJar, "PATCH", `/api/users/${userId}`, { json: { mailboxLimit: 2 } }),
    "调整用户邮箱配额",
  );
  assertEqual(updated.user.mailboxLimit, 2, "用户邮箱配额应更新为 2");

  const bound = okData(
    await http(state.adminJar, "POST", "/api/mailboxes/batch", {
      json: { ids: [bindMailboxId], action: "bind", targetUserId: userId },
    }),
    "批量绑定转移邮箱",
  );
  assertEqual(bound.bound, 1, "批量绑定 bound");
  assertEqual(bound.transferred, 1, "批量绑定 transferred");
  assertEqual(bound.unowned, 0, "批量绑定 unowned");
  assertEqual(bound.alreadyOwned, 0, "批量绑定 alreadyOwned");
  bindMailbox.owner = "user";

  const managed = okData(
    await http(state.adminJar, "GET", `/api/mailboxes?query=${encodeURIComponent(bindAddress)}&userFilter=all`),
    "查询转移后的邮箱",
  );
  assertEqual(managed.items.length, 1, "应查询到转移邮箱");
  assertEqual(managed.items[0].owner?.username, userUsername, "转移后所属用户");
  const adminOwn = okData(
    await http(state.adminJar, "GET", `/api/my/mailboxes?query=${encodeURIComponent(bindAddress)}&limit=50`),
    "管理员我的邮箱",
  );
  assertEqual(adminOwn.items.length, 0, "转移后邮箱不应留在管理员名下");
});

await step("batch_unbind_becomes_unowned", async () => {
  const bindMailbox = state.mailboxes.find((mailbox) => mailbox.address === uniqueAddress("bind"));
  const bindMailboxId = requireState(bindMailbox?.id, "待解绑邮箱 id");
  const unbound = okData(
    await http(state.adminJar, "POST", "/api/mailboxes/batch", {
      json: { ids: [bindMailboxId], action: "unbind" },
    }),
    "批量解绑邮箱",
  );
  assertEqual(unbound.unbound, 1, "批量解绑 unbound");
  bindMailbox.owner = "unowned";
  const managed = okData(
    await http(state.adminJar, "GET", `/api/mailboxes?query=${encodeURIComponent(bindMailbox.address)}&userFilter=unowned`),
    "无主邮箱筛选",
  );
  assertEqual(managed.items.length, 1, "解绑后邮箱应变为无主邮箱");
  assertEqual(managed.items[0].owner, null, "无主邮箱 owner 应为 null");
  expectError(
    await http(state.adminJar, "GET", `/api/emails?mailbox=${encodeURIComponent(bindMailbox.address)}`),
    404,
    "NOT_FOUND",
    "管理员读取无主邮箱邮件",
  );
});

await step("cross_user_permission_boundaries", async () => {
  const userAddress = requireState(state.userMailboxAddress, "普通用户邮箱地址");
  const userMailboxId = requireState(state.userMailboxId, "普通用户邮箱 id");
  const adminAddress = requireState(state.mailboxAddress, "管理员邮箱地址");

  expectError(
    await http(state.adminJar, "GET", `/api/emails?mailbox=${encodeURIComponent(userAddress)}`),
    404,
    "NOT_FOUND",
    "管理员读取他人邮箱邮件列表",
  );
  expectError(
    await http(state.adminJar, "DELETE", `/api/emails?mailbox=${encodeURIComponent(userAddress)}`),
    404,
    "NOT_FOUND",
    "管理员清空他人邮箱邮件",
  );
  expectError(
    await http(state.adminJar, "PATCH", `/api/my/mailboxes/${userMailboxId}/binding`, { json: { isPinned: true } }),
    403,
    "FORBIDDEN",
    "管理员置顶他人邮箱",
  );
  expectError(
    await http(state.adminJar, "POST", "/api/mailboxes/batch", { json: { ids: [userMailboxId], action: "favorite" } }),
    403,
    "FORBIDDEN",
    "管理员收藏他人邮箱",
  );
  const adminOwn = okData(
    await http(state.adminJar, "GET", `/api/my/mailboxes?query=${encodeURIComponent(userAddress)}&limit=50`),
    "管理员我的邮箱",
  );
  assertEqual(adminOwn.items.length, 0, "管理员我的邮箱不应包含他人邮箱");

  expectError(
    await http(state.userJar, "GET", `/api/emails?mailbox=${encodeURIComponent(adminAddress)}`),
    404,
    "NOT_FOUND",
    "普通用户读取他人邮箱邮件",
  );
  expectError(await http(state.userJar, "GET", "/api/settings"), 403, "FORBIDDEN", "普通用户访问系统设置");
  expectError(await http(state.userJar, "GET", "/api/users"), 403, "FORBIDDEN", "普通用户访问用户管理");
  expectError(await http(state.userJar, "GET", "/api/v1/domains"), 401, "UNAUTHORIZED", "普通用户 Cookie 调用 /api/v1");
  const userOwn = okData(
    await http(state.userJar, "GET", `/api/my/mailboxes?query=${encodeURIComponent(runId)}&limit=50`),
    "普通用户我的邮箱",
  );
  assertEqual(userOwn.items.length, 1, "普通用户我的邮箱应只包含自己邮箱");
  assertEqual(userOwn.items[0].address, userAddress, "普通用户我的邮箱地址");
});

await step("settings_read", async () => {
  const data = okData(await http(state.adminJar, "GET", "/api/settings"), "读取系统设置");
  const keys = [
    "maxMessagesPerMailbox",
    "maxMessageSizeKb",
    "maxInboundPerMinute",
    "apiKeyRateLimitPerMinute",
    "defaultViewWindowHours",
    "sessionExpireDays",
  ];
  for (const key of keys) {
    assert(typeof data[key] === "number" && Number.isSafeInteger(data[key]), `设置项 ${key} 应为整数`);
  }
  assert(data.defaultViewWindowHours >= 0, "查看窗口不应为负数");
  assert(data.sessionExpireDays >= 1, "会话有效期应至少 1 天");
  state.originalSettings = { ...data };
});

await step("settings_validate_and_update", async () => {
  const original = requireState(state.originalSettings, "原始设置");
  expectError(
    await http(state.adminJar, "PATCH", "/api/settings", { json: { maxMessagesPerMailbox: 0 } }),
    400,
    "VALIDATION_ERROR",
    "非法设置值校验",
  );
  const testView = original.defaultViewWindowHours === 24 ? 23 : 24;
  const updated = okData(
    await http(state.adminJar, "PATCH", "/api/settings", { json: { defaultViewWindowHours: testView } }),
    "更新系统设置",
  );
  assertEqual(updated.defaultViewWindowHours, testView, "更新后 defaultViewWindowHours");
  assertEqual(updated.sessionExpireDays, original.sessionExpireDays, "未修改设置项应保持不变");
  const reread = okData(await http(state.adminJar, "GET", "/api/settings"), "重读系统设置");
  assertEqual(reread.defaultViewWindowHours, testView, "设置应持久化");

  const mailboxSession = okData(await http(state.mailboxJar, "GET", "/api/session"), "单邮箱会话");
  assertEqual(mailboxSession.defaultViewWindowHours, testView, "单邮箱会话应即时读取新设置");
  assertEqual(mailboxSession.mailbox.effectiveViewWindowHours, testView, "默认查看窗口应即时生效");
});

await step("settings_restore", async () => {
  const original = requireState(state.originalSettings, "原始设置");
  const restored = okData(
    await http(state.adminJar, "PATCH", "/api/settings", {
      json: { defaultViewWindowHours: original.defaultViewWindowHours },
    }),
    "恢复系统设置",
  );
  assertEqual(restored.defaultViewWindowHours, original.defaultViewWindowHours, "设置应恢复到原值");
  const reread = okData(await http(state.adminJar, "GET", "/api/settings"), "重读系统设置");
  assertEqual(reread.defaultViewWindowHours, original.defaultViewWindowHours, "恢复后的设置应持久化");
  state.settingsRestored = true;
});

await step("apikey_create", async () => {
  const data = okData(
    await http(state.adminJar, "POST", "/api/api-keys", { json: { name: `e2e-${runId}` } }),
    "创建 API 密钥",
  );
  if (typeof data.id === "number") {
    state.apiKeyId = data.id;
    state.apiKeyIds.push(data.id);
  }
  if (typeof data.key === "string") state.apiKey = data.key;
  assert(typeof data.id === "number" && data.id > 0, "API 密钥 id");
  assertEqual(data.name, `e2e-${runId}`, "API 密钥名称");
  assert(typeof data.key === "string" && data.key.startsWith("fm_"), "API Key 应以 fm_ 开头");
  assertEqual(data.key.length, 35, "API Key 应为 fm_ + 32 位随机串");
  assertEqual(data.prefix, data.key.slice(0, 7), "prefix 应为完整 key 前 7 位");
  assert(typeof data.createdAt === "number" && data.createdAt > 0, "createdAt 应为毫秒时间戳");
});

await step("apikey_list_hides_full_key", async () => {
  const key = requireApiKey();
  const keyId = requireState(state.apiKeyId, "API Key id");
  const list = okData(await http(state.adminJar, "GET", "/api/api-keys"), "API 密钥列表");
  const item = list.items.find((entry) => entry.id === keyId);
  assert(item !== undefined, "API 密钥列表缺少本次创建的密钥");
  assertEqual(item.prefix, key.slice(0, 7), "列表 prefix");
  assertEqual(item.ownerUsername, adminName, "管理员密钥 ownerUsername");
  assert(typeof item.createdAt === "number", "列表 createdAt 应为数字");
  assert(!Object.hasOwn(item, "key"), "列表不应返回完整密钥字段");
  assert(!JSON.stringify(list).includes(key), "API 密钥列表响应不应包含完整密钥");
});

await step("v1_auth_errors", async () => {
  expectError(await http(null, "GET", "/api/v1/domains"), 401, "UNAUTHORIZED", "未提供 API Key");
  const dummyKey = `fm_${"0".repeat(32)}`;
  const bearerRes = await http(null, "GET", "/api/v1/domains", { bearer: dummyKey });
  expectError(bearerRes, 401, "UNAUTHORIZED", "无效 Bearer");
  const xKeyRes = await http(null, "GET", "/api/v1/domains", { xApiKey: dummyKey });
  expectError(xKeyRes, 401, "UNAUTHORIZED", "无效 X-API-Key");
  assert(!bearerRes.text.includes(dummyKey) && !xKeyRes.text.includes(dummyKey), "错误响应不应回显 API Key");
});

await step("v1_domains", async () => {
  const key = requireApiKey();
  const bearer = okData(await http(null, "GET", "/api/v1/domains", { bearer: key }), "v1 domains（Bearer）");
  assert(Array.isArray(bearer.domains), "v1 domains 应返回数组");
  assertEqual(bearer.domains.join(","), state.domains.join(","), "v1 domains 应与内部接口一致");
  const xKey = okData(await http(null, "GET", "/api/v1/domains", { xApiKey: key }), "v1 domains（X-API-Key）");
  assertEqual(xKey.domains.join(","), state.domains.join(","), "X-API-Key 鉴权结果应一致");
});

await step("v1_create_random", async () => {
  const key = requireApiKey();
  const data = okData(
    await http(null, "POST", "/api/v1/mailboxes", {
      bearer: key,
      json: { mode: "random", count: 2, length: 10, domain: state.domain },
    }),
    "v1 随机创建邮箱",
  );
  assertEqual(data.results.length, 2, "v1 创建结果数量");
  assertEqual(data.createdCount, 2, "v1 createdCount");
  assertEqual(data.failedCount, 0, "v1 failedCount");
  state.v1Addresses = [];
  for (const item of data.results) {
    assertEqual(item.status, "created", "随机创建状态");
    assert(item.success === true, "随机创建应成功");
    assert(item.address.endsWith(`@${state.domain}`), "v1 创建地址域名");
    assert(typeof item.mailboxId === "number" && item.mailboxId > 0, "v1 创建结果缺少 mailboxId");
    trackMailbox(item.mailboxId, item.address, "admin");
    state.v1Addresses.push(item.address);
  }
});

await step("v1_create_custom_and_claim", async () => {
  const key = requireApiKey();
  const localC = `e2e_${runId}_v1c`;
  const created = okData(
    await http(null, "POST", "/api/v1/mailboxes", {
      bearer: key,
      json: { mode: "custom", locals: [localC], domain: state.domain },
    }),
    "v1 自定义创建邮箱",
  );
  assertEqual(created.results.length, 1, "自定义创建结果数量");
  assertEqual(created.results[0].status, "created", "自定义创建状态");
  assertEqual(created.results[0].success, true, "自定义创建成功标记");
  assertEqual(created.createdCount, 1, "自定义创建 createdCount");
  const addressC = `${localC}@${state.domain}`;
  trackMailbox(created.results[0].mailboxId, addressC, "admin");
  const createdId = created.results[0].mailboxId;

  const repeat = okData(
    await http(null, "POST", "/api/v1/mailboxes", {
      bearer: key,
      json: { mode: "custom", locals: [localC], domain: state.domain },
    }),
    "v1 重复自定义创建",
  );
  assertEqual(repeat.results[0].status, "exists", "本人已拥有时应幂等返回 exists");
  assertEqual(repeat.results[0].success, true, "幂等结果应视为成功");
  assertEqual(repeat.results[0].mailboxId, createdId, "幂等结果 mailboxId 应一致");

  const unownedLocal = `e2e_${runId}_unowned`;
  const unownedAddress = `${unownedLocal}@${state.domain}`;
  const made = okData(
    await http(state.adminJar, "POST", "/api/mailboxes", { json: { addresses: [unownedAddress] } }),
    "创建待认领邮箱",
  );
  assertEqual(made.createdCount, 1, "待认领邮箱创建");
  const unownedId = requireState(made.results[0].mailboxId, "待认领邮箱 id");
  trackMailbox(unownedId, unownedAddress, "admin");
  const unbound = okData(
    await http(state.adminJar, "POST", "/api/mailboxes/batch", { json: { ids: [unownedId], action: "unbind" } }),
    "解绑为无主邮箱",
  );
  assertEqual(unbound.unbound, 1, "解绑为无主邮箱");
  expectError(
    await http(state.adminJar, "GET", `/api/emails?mailbox=${encodeURIComponent(unownedAddress)}`),
    404,
    "NOT_FOUND",
    "管理员读取无主邮箱邮件",
  );
  const claimed = okData(
    await http(null, "POST", "/api/v1/mailboxes", {
      bearer: key,
      json: { mode: "custom", locals: [unownedLocal], domain: state.domain },
    }),
    "v1 认领无主邮箱",
  );
  assertEqual(claimed.results[0].status, "claimed", "无主邮箱应返回 claimed");
  assertEqual(claimed.results[0].success, true, "认领应成功");
  assertEqual(claimed.results[0].mailboxId, unownedId, "认领 mailboxId 应一致");
});

await step("v1_create_validation", async () => {
  const key = requireApiKey();
  const tooManyLocals = Array.from({ length: MAX_BATCH + 1 }, (_, index) => `over${index}`);
  expectError(
    await http(null, "POST", "/api/v1/mailboxes", {
      bearer: key,
      json: { mode: "custom", locals: tooManyLocals, domain: state.domain },
    }),
    400,
    "VALIDATION_ERROR",
    "v1 单次创建超过 50 个",
  );
  expectError(
    await http(null, "POST", "/api/v1/mailboxes", {
      bearer: key,
      json: { mode: "custom", locals: ["bad local"], domain: state.domain },
    }),
    400,
    "VALIDATION_ERROR",
    "v1 非法 local",
  );
  expectError(
    await http(null, "POST", "/api/v1/mailboxes", {
      bearer: key,
      json: { mode: "random", count: 1, domain: "not-allowed.invalid" },
    }),
    400,
    "VALIDATION_ERROR",
    "v1 域外域名",
  );
});

await step("v1_mailboxes_list_scope", async () => {
  const key = requireApiKey();
  const data = okData(await http(null, "GET", "/api/v1/mailboxes", { bearer: key }), "v1 邮箱列表");
  assert(Array.isArray(data.mailboxes), "v1 邮箱列表应返回数组");
  const addresses = data.mailboxes.map((mailbox) => mailbox.address);
  for (const address of [...state.v1Addresses, state.mailboxAddress]) {
    assert(addresses.includes(address), "v1 邮箱列表缺少管理员名下邮箱");
  }
  assert(!addresses.includes(requireState(state.userMailboxAddress, "普通用户邮箱地址")), "管理员 Key 不应看到他人邮箱");
  const sample = data.mailboxes.find((mailbox) => mailbox.address === state.v1Addresses[0]);
  assert(sample !== undefined && typeof sample.id === "number" && typeof sample.createdAt === "number", "v1 邮箱对象缺少字段");
  const xKey = okData(await http(null, "GET", "/api/v1/mailboxes", { xApiKey: key }), "v1 邮箱列表（X-API-Key）");
  assertEqual(
    xKey.mailboxes.map((mailbox) => mailbox.address).join(","),
    addresses.join(","),
    "X-API-Key 鉴权应返回同一邮箱列表",
  );
});

await step("v1_emails_and_wait", async () => {
  const key = requireApiKey();
  const address = requireState(state.v1Addresses[0], "v1 邮箱地址");
  const list = okData(
    await http(null, "GET", `/api/v1/emails?mailbox=${encodeURIComponent(address)}&limit=20`, { bearer: key }),
    "v1 邮件列表",
  );
  assert(Array.isArray(list.items) && list.items.length === 0, "新邮箱 v1 邮件列表应为空");
  assertEqual(list.nextAfterId, 0, "v1 空列表 nextAfterId");

  const wait = okData(
    await http(null, "GET", `/api/v1/wait?mailbox=${encodeURIComponent(address)}&after_id=0&timeout=1`, {
      bearer: key,
    }),
    "v1 wait 超时",
  );
  assertEqual(wait.timedOut, true, "无新邮件时 wait 应超时");
  assert(Array.isArray(wait.items) && wait.items.length === 0, "wait 超时应返回空列表");
  assertEqual(wait.nextAfterId, 0, "wait 超时 nextAfterId 应等于传入值");

  expectError(
    await http(null, "GET", "/api/v1/emails/999999999/raw", { bearer: key }),
    404,
    "NOT_FOUND",
    "v1 下载不存在邮件原始 EML",
  );
});

await step("v1_no_admin_routes", async () => {
  const key = requireApiKey();
  expectError(
    await http(null, "GET", "/api/v1/users", { bearer: key }),
    404,
    "NOT_FOUND",
    "v1 不应提供用户管理接口",
  );
  expectError(
    await http(null, "GET", "/api/v1/settings", { bearer: key }),
    404,
    "NOT_FOUND",
    "v1 不应提供系统设置接口",
  );
});

await step("apikey_last_used", async () => {
  const keyId = requireState(state.apiKeyId, "API Key id");
  const list = okData(await http(state.adminJar, "GET", "/api/api-keys"), "API 密钥列表");
  const item = list.items.find((entry) => entry.id === keyId);
  assert(item !== undefined, "API 密钥列表缺少本次创建的密钥");
  assert(typeof item.lastUsedAt === "number" && item.lastUsedAt > 0, "API Key 最近使用时间应已更新");
});

await step("v1_delete_mailbox", async () => {
  const key = requireApiKey();
  const address = requireState(state.v1Addresses[0], "待删除 v1 邮箱地址");
  const mailbox = state.mailboxes.find((entry) => entry.address === address);
  const deleted = okData(
    await http(null, "DELETE", `/api/v1/mailboxes?address=${encodeURIComponent(address)}`, { bearer: key }),
    "v1 删除邮箱",
  );
  assertEqual(deleted.deleted, true, "v1 删除邮箱响应");
  if (mailbox !== undefined) mailbox.deleted = true;
  const list = okData(await http(null, "GET", "/api/v1/mailboxes", { bearer: key }), "v1 邮箱列表");
  assert(!list.mailboxes.some((entry) => entry.address === address), "删除后邮箱应不再出现在 v1 列表");
  expectError(
    await http(null, "DELETE", `/api/v1/mailboxes?address=${encodeURIComponent(address)}`, { bearer: key }),
    404,
    "NOT_FOUND",
    "重复删除邮箱应返回 404",
  );
});

await step("v1_cannot_touch_other_user_mailbox", async () => {
  const key = requireApiKey();
  const userAddress = requireState(state.userMailboxAddress, "普通用户邮箱地址");
  expectError(
    await http(null, "DELETE", `/api/v1/mailboxes?address=${encodeURIComponent(userAddress)}`, { bearer: key }),
    404,
    "NOT_FOUND",
    "管理员 Key 删除他人邮箱",
  );
  expectError(
    await http(null, "GET", `/api/v1/emails?mailbox=${encodeURIComponent(userAddress)}`, { bearer: key }),
    404,
    "NOT_FOUND",
    "管理员 Key 读取他人邮箱邮件",
  );
  expectError(
    await http(null, "DELETE", `/api/v1/emails?mailbox=${encodeURIComponent(userAddress)}`, { bearer: key }),
    404,
    "NOT_FOUND",
    "管理员 Key 清空他人邮箱邮件",
  );
});

await step("apikey_revoke", async () => {
  const key = requireApiKey();
  const keyId = requireState(state.apiKeyId, "API Key id");
  const deleted = okData(
    await http(state.adminJar, "DELETE", `/api/api-keys/${keyId}`),
    "吊销 API 密钥",
  );
  assertEqual(deleted.deleted, true, "吊销响应");
  const list = okData(await http(state.adminJar, "GET", "/api/api-keys"), "API 密钥列表");
  assert(!list.items.some((entry) => entry.id === keyId), "吊销后密钥不应留在列表");
  const bearerRes = await http(null, "GET", "/api/v1/domains", { bearer: key });
  expectError(bearerRes, 401, "UNAUTHORIZED", "吊销后 Bearer 调用");
  const xKeyRes = await http(null, "GET", "/api/v1/domains", { xApiKey: key });
  expectError(xKeyRes, 401, "UNAUTHORIZED", "吊销后 X-API-Key 调用");
  assert(!bearerRes.text.includes(key) && !xKeyRes.text.includes(key), "吊销响应不应泄露完整 API Key");
  state.apiKeyRevoked = true;
});

async function deleteMailboxAsAdmin(mailbox) {
  const res = await http(state.adminJar, "DELETE", `/api/mailboxes/${mailbox.id}`);
  const data = okData(res, `删除邮箱 ${mailbox.address}`);
  assertEqual(data.deleted, true, "删除邮箱响应");
  mailbox.deleted = true;
}

await step("cleanup_resources", async () => {
  for (const mailbox of state.mailboxes) {
    if (mailbox.deleted || mailbox.owner === "user") continue;
    await deleteMailboxAsAdmin(mailbox);
  }
  const adminOwn = okData(
    await http(state.adminJar, "GET", `/api/my/mailboxes?query=${encodeURIComponent(runId)}&limit=50`),
    "清理后管理员我的邮箱",
  );
  assertEqual(adminOwn.items.length, 0, "清理后管理员名下不应残留本次测试邮箱");

  for (const mailbox of state.mailboxes) {
    if (mailbox.deleted) continue;
    await deleteMailboxAsAdmin(mailbox);
  }
  for (const userId of state.userIds) {
    const deleted = okData(await http(state.adminJar, "DELETE", `/api/users/${userId}`), "删除测试用户");
    assertEqual(deleted.deleted, true, "删除用户响应");
  }
  const users = okData(
    await http(state.adminJar, "GET", `/api/users?query=${encodeURIComponent(userUsername)}&limit=50`),
    "清理后用户列表",
  );
  assertEqual(users.items.length, 0, "清理后不应残留测试用户");
  const quota = okData(await http(state.adminJar, "GET", "/api/me/quota"), "清理后配额");
  assertEqual(quota.used, state.baselineUsed, "清理后管理员邮箱配额应恢复到基线");
});

await step("logout", async () => {
  const data = okData(await http(state.adminJar, "POST", "/api/logout"), "退出登录");
  assertEqual(data.loggedOut, true, "退出登录响应");
  const session = okData(await http(state.adminJar, "GET", "/api/session"), "退出后会话");
  assertEqual(session.authenticated, false, "退出后不应保持登录");
  state.adminLoggedOut = true;
});

async function bestEffortCleanup() {
  if (!state.adminLoggedIn || state.adminLoggedOut) return;
  const warn = (label, error) => {
    const message = error instanceof Error ? error.message : "清理失败";
    console.error(`WARN cleanup ${label}: ${message}`);
  };
  if (state.originalSettings !== null && !state.settingsRestored) {
    try {
      await http(state.adminJar, "PATCH", "/api/settings", {
        json: { defaultViewWindowHours: state.originalSettings.defaultViewWindowHours },
      });
    } catch (error) {
      warn("settings", error);
    }
  }
  for (const keyId of state.apiKeyIds) {
    if (state.apiKeyRevoked && keyId === state.apiKeyId) continue;
    try {
      await http(state.adminJar, "DELETE", `/api/api-keys/${keyId}`);
    } catch (error) {
      warn("api-key", error);
    }
  }
  for (const mailbox of state.mailboxes) {
    if (mailbox.deleted) continue;
    try {
      const res = await http(state.adminJar, "DELETE", `/api/mailboxes/${mailbox.id}`);
      if (res.status === 200) mailbox.deleted = true;
    } catch (error) {
      warn("mailbox", error);
    }
  }
  for (const userId of state.userIds) {
    try {
      await http(state.adminJar, "DELETE", `/api/users/${userId}`);
    } catch (error) {
      warn("user", error);
    }
  }
}

try {
  await bestEffortCleanup();
} catch (error) {
  const message = error instanceof Error ? error.message : "清理失败";
  console.error(`WARN cleanup: ${message}`);
}

const passed = results.filter((ok) => ok).length;
const failed = results.length - passed;
console.log(`RESULT pass=${passed} fail=${failed}`);
process.exitCode = failed === 0 ? 0 : 1;
