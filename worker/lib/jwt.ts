export type SessionRole = "admin" | "user" | "mailbox";

export interface SessionClaims {
  /** 用户会话为用户 id 字符串，邮箱会话为邮箱 id 字符串。 */
  sub: string;
  role: SessionRole;
  username?: string;
  userId?: number;
  mailboxId?: number;
  mailboxAddress?: string;
  av: number;
}

// 会话格式版本：改动了登录凭证的含义或校验规则、需要让已有登录全部失效时加 1。
export const SESSION_VERSION = 1;

export interface SessionPayload extends SessionClaims {
  /** 会话格式版本，必须等于 SESSION_VERSION。 */
  sv: number;
  /** JWT 标准 NumericDate（秒），不是项目数据字段的毫秒时间戳。 */
  iat: number;
  exp: number;
}

export interface SessionTokenOptions {
  expireDays: number;
  nowMs?: number;
}

const SECONDS_PER_DAY = 86_400;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function base64UrlEncode(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function importHmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalSafeInteger(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isSafeInteger(value));
}

function isSessionRole(value: unknown): value is SessionRole {
  return value === "admin" || value === "user" || value === "mailbox";
}

function isSessionPayload(value: unknown): value is SessionPayload {
  if (!isRecord(value)) return false;
  if (typeof value.sub !== "string" || value.sub.length === 0) return false;
  if (!isSessionRole(value.role)) return false;
  if (typeof value.av !== "number" || !Number.isSafeInteger(value.av) || value.av < 0) return false;
  if (typeof value.iat !== "number" || !Number.isSafeInteger(value.iat)) return false;
  if (typeof value.exp !== "number" || !Number.isSafeInteger(value.exp)) return false;
  if (value.sv !== SESSION_VERSION) return false;
  if (!isOptionalString(value.username)) return false;
  if (!isOptionalSafeInteger(value.userId)) return false;
  if (!isOptionalSafeInteger(value.mailboxId)) return false;
  if (!isOptionalString(value.mailboxAddress)) return false;
  return true;
}

export async function signSessionToken(
  secret: string,
  claims: SessionClaims,
  options: SessionTokenOptions,
): Promise<string> {
  const nowSeconds = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const payload: SessionPayload = {
    ...claims,
    sv: SESSION_VERSION,
    iat: nowSeconds,
    exp: nowSeconds + Math.floor(options.expireDays * SECONDS_PER_DAY),
  };
  const encodedHeader = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const key = await importHmacKey(secret, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, textEncoder.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifySessionToken(
  secret: string,
  token: string,
  nowMs: number = Date.now(),
): Promise<SessionPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (encodedHeader.length === 0 || encodedPayload.length === 0 || encodedSignature.length === 0) {
    return null;
  }
  try {
    const header: unknown = JSON.parse(textDecoder.decode(base64UrlDecode(encodedHeader)));
    if (!isRecord(header) || header.alg !== "HS256") return null;
    if (header.typ !== undefined && header.typ !== "JWT") return null;
    const key = await importHmacKey(secret, "verify");
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(encodedSignature),
      textEncoder.encode(`${encodedHeader}.${encodedPayload}`),
    );
    if (!valid) return null;
    const payload: unknown = JSON.parse(textDecoder.decode(base64UrlDecode(encodedPayload)));
    if (!isSessionPayload(payload)) return null;
    if (payload.exp <= Math.floor(nowMs / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
