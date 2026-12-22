import { ValidationError, parseIdParam, parseIntParam, validateEmail } from "./validation.ts";

export const DEFAULT_SENT_PAGE_LIMIT = 50;
export const MAX_SENT_PAGE_LIMIT = 200;
export const MAX_BATCH_SEND_ITEMS = 50;
// 发信正文（HTML）可以很大，发信接口单独放宽请求体上限。
export const SEND_BODY_MAX_BYTES = 4 * 1024 * 1024;

export interface SentListQuery {
  mailbox: string;
  cursor: number | null;
  limit: number;
}

export interface SendInput {
  from: string;
  fromName: string | null;
  to: string[];
  subject: string;
  text: string | null;
  html: string | null;
  scheduledAt: number | null;
}

const SEND_INPUT_KEYS = ["from", "fromName", "to", "subject", "text", "html", "scheduledAt"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new ValidationError(`存在未知字段：${key}`);
  }
}

export function parseSentListQuery(params: Record<string, string | undefined>): SentListQuery {
  const mailboxRaw = params.mailbox;
  if (mailboxRaw === undefined || mailboxRaw.trim() === "") {
    throw new ValidationError("mailbox 参数不能为空");
  }
  const mailbox = validateEmail(mailboxRaw, "邮箱地址");
  const cursorRaw = params.cursor;
  const cursor = cursorRaw === undefined || cursorRaw.trim() === "" ? null : parseIdParam(cursorRaw, "cursor");
  const limit = parseIntParam(params.limit, {
    fallback: DEFAULT_SENT_PAGE_LIMIT,
    min: 1,
    max: MAX_SENT_PAGE_LIMIT,
    label: "limit",
  });
  return { mailbox, cursor, limit };
}

function parseRecipients(value: unknown): string[] {
  if (typeof value === "string") {
    const parts = value
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    if (parts.length === 0) throw new ValidationError("收件人不能为空");
    return parts.map((part) => validateEmail(part, "收件人"));
  }
  if (Array.isArray(value)) {
    if (value.length === 0) throw new ValidationError("收件人不能为空");
    const items: unknown[] = value;
    return items.map((item) => {
      if (typeof item !== "string") throw new ValidationError("收件人必须为字符串");
      return validateEmail(item, "收件人");
    });
  }
  throw new ValidationError("收件人必须为字符串或字符串数组");
}

function parseOptionalContent(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new ValidationError(`${label}必须为字符串`);
  return value.trim() === "" ? null : value;
}

function parseScheduledAt(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError("scheduledAt 必须为正整数毫秒时间戳");
  }
  return value;
}

export function parseSendInput(value: unknown): SendInput {
  if (!isRecord(value)) throw new ValidationError("请求体格式错误");
  rejectUnknownKeys(value, SEND_INPUT_KEYS);
  if (typeof value.from !== "string") throw new ValidationError("发件人地址必须为字符串");
  const from = validateEmail(value.from, "发件人地址");
  if (value.fromName !== undefined && value.fromName !== null && typeof value.fromName !== "string") {
    throw new ValidationError("发件人名称必须为字符串");
  }
  const fromNameRaw = typeof value.fromName === "string" ? value.fromName.trim() : "";
  const fromName = fromNameRaw === "" ? null : fromNameRaw;
  const to = parseRecipients(value.to);
  if (typeof value.subject !== "string") throw new ValidationError("邮件主题必须为字符串");
  const subject = value.subject.trim();
  if (subject === "") throw new ValidationError("邮件主题不能为空");
  const text = parseOptionalContent(value.text, "纯文本正文");
  const html = parseOptionalContent(value.html, "HTML 正文");
  if (text === null && html === null) throw new ValidationError("邮件正文不能为空");
  return { from, fromName, to, subject, text, html, scheduledAt: parseScheduledAt(value.scheduledAt) };
}

export function parseBatchSendBody(body: unknown): SendInput[] {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  rejectUnknownKeys(body, ["items"]);
  const rawItems = body.items;
  if (!Array.isArray(rawItems)) throw new ValidationError("items 必须为数组");
  const items: unknown[] = rawItems;
  if (items.length < 1) throw new ValidationError("至少需要提供一封待发送邮件");
  if (items.length > MAX_BATCH_SEND_ITEMS) {
    throw new ValidationError(`单次最多发送 ${MAX_BATCH_SEND_ITEMS} 封邮件`);
  }
  return items.map((item) => parseSendInput(item));
}

export function parseScheduledAtPatch(body: unknown): number {
  if (!isRecord(body)) throw new ValidationError("请求体格式错误");
  rejectUnknownKeys(body, ["scheduledAt"]);
  if (!Object.hasOwn(body, "scheduledAt")) throw new ValidationError("scheduledAt 不能为空");
  const scheduledAt = parseScheduledAt(body.scheduledAt);
  if (scheduledAt === null) throw new ValidationError("scheduledAt 不能为空");
  return scheduledAt;
}
