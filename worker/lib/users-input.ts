import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from "./mailbox-input.ts";
import {
  ValidationError,
  normalizeEmail,
  parseIdParam,
  parseIntParam,
  validatePassword,
  validateUsername,
} from "./validation.ts";

export const DEFAULT_USER_MAILBOX_LIMIT = 10;
export const MAX_ASSIGN_ADDRESSES = 100;

export interface UsersListQuery {
  query: string;
  cursor: number | null;
  limit: number;
}

export interface CreateUserInput {
  username: string;
  password: string;
  mailboxLimit: number;
  canSend: boolean;
}

export interface UpdateUserPatch {
  username?: string;
  password?: string;
  mailboxLimit?: number;
  canSend?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new ValidationError(`存在未知字段：${key}`);
  }
}

function validateMailboxLimit(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError("邮箱上限必须为非负整数");
  }
  return value;
}

function validateCanSend(value: unknown): boolean {
  if (typeof value !== "boolean") throw new ValidationError("发信权限必须为布尔值");
  return value;
}

export function parseUsersQuery(params: Record<string, string | undefined>): UsersListQuery {
  const cursorRaw = params.cursor;
  return {
    query: (params.query ?? "").trim(),
    cursor: cursorRaw === undefined || cursorRaw.trim() === "" ? null : parseIdParam(cursorRaw, "cursor"),
    limit: parseIntParam(params.limit, {
      fallback: DEFAULT_PAGE_LIMIT,
      min: 1,
      max: MAX_PAGE_LIMIT,
      label: "limit",
    }),
  };
}

export function parseCreateUserBody(body: unknown): CreateUserInput {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  rejectUnknownKeys(body, ["username", "password", "mailboxLimit", "canSend"]);
  const username = validateUsername(body.username);
  const password = validatePassword(body.password, "密码");
  const mailboxLimit = Object.hasOwn(body, "mailboxLimit")
    ? validateMailboxLimit(body.mailboxLimit)
    : DEFAULT_USER_MAILBOX_LIMIT;
  const canSend = Object.hasOwn(body, "canSend") ? validateCanSend(body.canSend) : false;
  return { username, password, mailboxLimit, canSend };
}

export function parseUpdateUserPatch(body: unknown): UpdateUserPatch {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  rejectUnknownKeys(body, ["username", "password", "mailboxLimit", "canSend"]);
  const patch: UpdateUserPatch = {};
  if (Object.hasOwn(body, "username")) patch.username = validateUsername(body.username);
  if (Object.hasOwn(body, "password")) patch.password = validatePassword(body.password, "密码");
  if (Object.hasOwn(body, "mailboxLimit")) patch.mailboxLimit = validateMailboxLimit(body.mailboxLimit);
  if (Object.hasOwn(body, "canSend")) patch.canSend = validateCanSend(body.canSend);
  return patch;
}

export function parseAssignMailboxesBody(body: unknown): string[] {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  const { addresses } = body;
  if (!Array.isArray(addresses)) throw new ValidationError("addresses 必须为数组");
  if (addresses.length < 1) throw new ValidationError("至少需要提供一个邮箱地址");
  if (addresses.length > MAX_ASSIGN_ADDRESSES) {
    throw new ValidationError(`单次最多分配 ${MAX_ASSIGN_ADDRESSES} 个邮箱`);
  }
  const result: string[] = [];
  for (const item of addresses) {
    if (typeof item !== "string") throw new ValidationError("邮箱地址必须为字符串");
    result.push(normalizeEmail(item));
  }
  return result;
}
