import { ValidationError, normalizeEmail, parseIdParam, parseIntParam, validateEmail, validatePassword } from "./validation.ts";

export const MAX_CLAIM_ADDRESSES = 50;
export const MAX_BATCH_IDS = 200;
export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

export type UserFilter = { kind: "all" } | { kind: "unowned" } | { kind: "user"; userId: number };

export interface MyMailboxesQuery {
  query: string;
  cursor: { isPinned: number; bindingId: number } | null;
  limit: number;
}

export interface ManagedMailboxesQuery {
  query: string;
  userFilter: UserFilter;
  domain: string | null;
  loginFilter: boolean | null;
  favoriteFilter: boolean | null;
  forwardFilter: boolean | null;
  cursor: number | null;
  limit: number;
}

export interface MailboxMetadataPatch {
  forwardTo?: string | null;
  viewWindowHours?: number | null;
  canLogin?: boolean;
}

export interface BindingPatch {
  isPinned?: boolean;
  isFavorite?: boolean;
}

export type BatchAction =
  | "allow"
  | "deny"
  | "favorite"
  | "unfavorite"
  | "forward"
  | "clearForward"
  | "bind"
  | "unbind";

const BATCH_ACTIONS: readonly BatchAction[] = [
  "allow",
  "deny",
  "favorite",
  "unfavorite",
  "forward",
  "clearForward",
  "bind",
  "unbind",
];

export interface MailboxBatchInput {
  ids: number[];
  action: BatchAction;
  forwardTo?: string;
  targetUserId?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new ValidationError(`存在未知字段：${key}`);
  }
}

export function parseClaimAddressesBody(body: unknown): string[] {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  const { addresses } = body;
  if (!Array.isArray(addresses)) throw new ValidationError("addresses 必须为数组");
  if (addresses.length < 1) throw new ValidationError("至少需要提供一个邮箱地址");
  if (addresses.length > MAX_CLAIM_ADDRESSES) {
    throw new ValidationError(`单次最多创建 ${MAX_CLAIM_ADDRESSES} 个邮箱`);
  }
  const result: string[] = [];
  for (const item of addresses) {
    if (typeof item !== "string") throw new ValidationError("邮箱地址必须为字符串");
    result.push(normalizeEmail(item));
  }
  return result;
}

function parseMyCursor(raw: string | undefined): { isPinned: number; bindingId: number } | null {
  if (raw === undefined || raw.trim() === "") return null;
  const parts = raw.trim().split(":");
  if (parts.length !== 2) throw new ValidationError("cursor 格式不正确");
  const [pinPart, idPart] = parts;
  if (pinPart !== "0" && pinPart !== "1") throw new ValidationError("cursor 格式不正确");
  return { isPinned: Number(pinPart), bindingId: parseIdParam(idPart, "cursor") };
}

export function parseMyMailboxesQuery(params: Record<string, string | undefined>): MyMailboxesQuery {
  return {
    query: (params.query ?? "").trim(),
    cursor: parseMyCursor(params.cursor),
    limit: parseIntParam(params.limit, {
      fallback: DEFAULT_PAGE_LIMIT,
      min: 1,
      max: MAX_PAGE_LIMIT,
      label: "limit",
    }),
  };
}

function parseUserFilter(raw: string | undefined): UserFilter {
  const value = (raw ?? "").trim();
  if (value === "" || value === "all") return { kind: "all" };
  if (value === "unowned") return { kind: "unowned" };
  if (/^[1-9]\d*$/.test(value)) {
    const userId = Number(value);
    if (Number.isSafeInteger(userId)) return { kind: "user", userId };
  }
  throw new ValidationError("用户筛选参数不正确");
}

function parseYesNoFilter(raw: string | undefined, label: string): boolean | null {
  const value = (raw ?? "").trim();
  if (value === "" || value === "all") return null;
  if (value === "yes") return true;
  if (value === "no") return false;
  throw new ValidationError(`${label}参数不正确`);
}

export function parseManagedMailboxesQuery(params: Record<string, string | undefined>): ManagedMailboxesQuery {
  const cursorRaw = params.cursor;
  const domainRaw = (params.domain ?? "").trim().toLowerCase();
  return {
    query: (params.query ?? "").trim(),
    userFilter: parseUserFilter(params.userFilter),
    domain: domainRaw === "" ? null : domainRaw,
    loginFilter: parseYesNoFilter(params.loginFilter, "登录权限筛选"),
    favoriteFilter: parseYesNoFilter(params.favoriteFilter, "收藏筛选"),
    forwardFilter: parseYesNoFilter(params.forwardFilter, "转发筛选"),
    cursor: cursorRaw === undefined || cursorRaw.trim() === "" ? null : parseIdParam(cursorRaw, "cursor"),
    limit: parseIntParam(params.limit, {
      fallback: DEFAULT_PAGE_LIMIT,
      min: 1,
      max: MAX_PAGE_LIMIT,
      label: "limit",
    }),
  };
}

export function parseMailboxMetadataPatch(body: unknown): MailboxMetadataPatch {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  rejectUnknownKeys(body, ["forwardTo", "viewWindowHours", "canLogin"]);
  const patch: MailboxMetadataPatch = {};

  if (Object.hasOwn(body, "forwardTo")) {
    const value = body.forwardTo;
    if (value === null) patch.forwardTo = null;
    else if (typeof value === "string") patch.forwardTo = validateEmail(value, "转发邮箱");
    else throw new ValidationError("转发邮箱格式不正确");
  }
  if (Object.hasOwn(body, "viewWindowHours")) {
    const value = body.viewWindowHours;
    if (value === null) patch.viewWindowHours = null;
    else if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      patch.viewWindowHours = value;
    } else {
      throw new ValidationError("查看窗口必须为非负整数或留空");
    }
  }
  if (Object.hasOwn(body, "canLogin")) {
    if (typeof body.canLogin !== "boolean") throw new ValidationError("登录开关必须为布尔值");
    patch.canLogin = body.canLogin;
  }
  return patch;
}

export function parseMailboxPasswordBody(body: unknown): string {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  return validatePassword(body.password, "密码");
}

export function parseBindingPatch(body: unknown): BindingPatch {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  rejectUnknownKeys(body, ["isPinned", "isFavorite"]);
  const patch: BindingPatch = {};
  if (Object.hasOwn(body, "isPinned")) {
    if (typeof body.isPinned !== "boolean") throw new ValidationError("置顶状态必须为布尔值");
    patch.isPinned = body.isPinned;
  }
  if (Object.hasOwn(body, "isFavorite")) {
    if (typeof body.isFavorite !== "boolean") throw new ValidationError("收藏状态必须为布尔值");
    patch.isFavorite = body.isFavorite;
  }
  return patch;
}

export function parseMailboxBatchBody(body: unknown): MailboxBatchInput {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  rejectUnknownKeys(body, ["ids", "action", "forwardTo", "targetUserId"]);
  const { ids, action } = body;
  if (!Array.isArray(ids) || ids.length === 0) throw new ValidationError("ids 必须为非空数组");

  const uniqueIds: number[] = [];
  const seenIds = new Set<number>();
  for (const item of ids) {
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item < 1) {
      throw new ValidationError("ids 必须为正整数数组");
    }
    if (seenIds.has(item)) continue;
    seenIds.add(item);
    uniqueIds.push(item);
  }
  if (uniqueIds.length > MAX_BATCH_IDS) {
    throw new ValidationError(`单次最多操作 ${MAX_BATCH_IDS} 个邮箱`);
  }
  if (typeof action !== "string" || !(BATCH_ACTIONS as readonly string[]).includes(action)) {
    throw new ValidationError("不支持的批量操作");
  }
  const parsedAction = action as BatchAction;
  const input: MailboxBatchInput = { ids: uniqueIds, action: parsedAction };

  if (parsedAction === "forward") {
    input.forwardTo = validateEmail(body.forwardTo, "转发邮箱");
  }
  if (parsedAction === "bind") {
    const target = body.targetUserId;
    if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 1) {
      throw new ValidationError("请选择有效的目标用户");
    }
    input.targetUserId = target;
  }
  return input;
}
