import { randomBase62 } from "./crypto.ts";
import type { EmailListQuery } from "./messages-input.ts";
import { parseMailboxQuery } from "./messages-input.ts";
import { ValidationError, isValidEmail, parseIntParam, validateEmail } from "./validation.ts";

export const V1_MAX_BATCH = 50;
export const V1_EMAIL_DEFAULT_LIMIT = 20;
export const V1_EMAIL_MAX_LIMIT = 100;
export const V1_WAIT_DEFAULT_TIMEOUT_SECONDS = 25;
export const V1_WAIT_MAX_TIMEOUT_SECONDS = 25;
const V1_RANDOM_DEFAULT_LENGTH = 8;
const V1_RANDOM_MIN_LENGTH = 6;
const V1_RANDOM_MAX_LENGTH = 20;

export interface V1RandomCreateInput {
  mode: "random";
  count: number;
  length: number;
  domain: string;
}

export interface V1CustomCreateInput {
  mode: "custom";
  locals: string[];
  domain: string;
}

export type V1CreateMailboxesInput = V1RandomCreateInput | V1CustomCreateInput;

export interface V1WaitQuery {
  mailbox: string;
  afterId: number;
  timeoutSeconds: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new ValidationError(`存在未知字段：${key}`);
  }
}

function resolveDomain(raw: unknown, domains: readonly string[]): string {
  const [firstDomain] = domains;
  if (firstDomain === undefined) throw new ValidationError("未配置可用邮箱域名");
  if (raw === undefined) return firstDomain;
  if (typeof raw !== "string") throw new ValidationError("domain 必须为字符串");
  const domain = raw.trim().toLowerCase();
  if (!domains.includes(domain)) throw new ValidationError("domain 不在允许的域名列表中");
  return domain;
}

function parseIntegerField(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new ValidationError(`${label} 必须为整数`);
  }
  if (value < min || value > max) throw new ValidationError(`${label} 必须在 ${min} 到 ${max} 之间`);
  return value;
}

export function parseCreateMailboxesBody(body: unknown, domains: readonly string[]): V1CreateMailboxesInput {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  if (body.mode === "random") {
    rejectUnknownKeys(body, ["mode", "count", "domain", "length"]);
    return {
      mode: "random",
      count: parseIntegerField(body.count, 1, 1, V1_MAX_BATCH, "count"),
      length: parseIntegerField(
        body.length,
        V1_RANDOM_DEFAULT_LENGTH,
        V1_RANDOM_MIN_LENGTH,
        V1_RANDOM_MAX_LENGTH,
        "length",
      ),
      domain: resolveDomain(body.domain, domains),
    };
  }
  if (body.mode === "custom") {
    rejectUnknownKeys(body, ["mode", "locals", "domain"]);
    if (!Array.isArray(body.locals) || body.locals.length === 0) {
      throw new ValidationError(`locals 必须为 1 到 ${V1_MAX_BATCH} 个邮箱前缀`);
    }
    if (body.locals.length > V1_MAX_BATCH) {
      throw new ValidationError(`单次最多创建 ${V1_MAX_BATCH} 个邮箱`);
    }
    const domain = resolveDomain(body.domain, domains);
    const locals: string[] = [];
    for (const item of body.locals) {
      if (typeof item !== "string") throw new ValidationError("locals 中的每一项必须为字符串");
      const local = item.trim().toLowerCase();
      if (!isValidEmail(`${local}@${domain}`)) {
        throw new ValidationError("locals 包含不合法的邮箱前缀");
      }
      locals.push(local);
    }
    return { mode: "custom", locals, domain };
  }
  throw new ValidationError("mode 必须为 random 或 custom");
}

function randomLocalPart(length: number): string {
  return randomBase62(length).toLowerCase();
}

export function generateRandomLocals(count: number, length: number): string[] {
  const locals = new Set<string>();
  while (locals.size < count) locals.add(randomLocalPart(length));
  return [...locals];
}

export function parseV1EmailListQuery(params: Record<string, string | undefined>): EmailListQuery {
  return {
    mailbox: parseMailboxQuery(params),
    afterId: parseIntParam(params.after_id, { fallback: 0, min: 0, label: "after_id" }),
    beforeId: null,
    limit: parseIntParam(params.limit, {
      fallback: V1_EMAIL_DEFAULT_LIMIT,
      min: 1,
      max: V1_EMAIL_MAX_LIMIT,
      label: "limit",
    }),
  };
}

export function parseV1WaitQuery(params: Record<string, string | undefined>): V1WaitQuery {
  const mailbox = parseMailboxQuery(params);
  const afterId = parseIntParam(params.after_id, { fallback: 0, min: 0, label: "after_id" });
  const rawTimeout = parseIntParam(params.timeout, {
    fallback: V1_WAIT_DEFAULT_TIMEOUT_SECONDS,
    label: "timeout",
  });
  const timeoutSeconds = Math.min(V1_WAIT_MAX_TIMEOUT_SECONDS, Math.max(1, rawTimeout));
  return { mailbox, afterId, timeoutSeconds };
}

export function parseV1AddressQuery(params: Record<string, string | undefined>): string {
  const raw = params.address;
  if (raw === undefined || raw.trim() === "") throw new ValidationError("address 参数不能为空");
  return validateEmail(raw, "邮箱地址");
}
