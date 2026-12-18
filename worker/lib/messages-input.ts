import { ValidationError, parseIntParam, validateEmail } from "./validation.ts";

export interface EmailListQuery {
  mailbox: string;
  afterId: number;
  beforeId: number | null;
  limit: number;
}

export const DEFAULT_EMAIL_PAGE_LIMIT = 50;
export const MAX_EMAIL_PAGE_LIMIT = 200;

function parseMailboxAddress(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === "") throw new ValidationError("mailbox 参数不能为空");
  return validateEmail(raw, "邮箱地址");
}

export function parseMailboxQuery(params: Record<string, string | undefined>): string {
  return parseMailboxAddress(params.mailbox);
}

export function parseEmailListQuery(params: Record<string, string | undefined>): EmailListQuery {
  const mailbox = parseMailboxAddress(params.mailbox);
  const afterId = parseIntParam(params.after_id, { fallback: 0, min: 0, label: "after_id" });
  let beforeId: number | null = null;
  if (params.before_id !== undefined && params.before_id.trim() !== "") {
    beforeId = parseIntParam(params.before_id, { fallback: 0, min: 1, label: "before_id" });
  }
  if (afterId > 0 && beforeId !== null) {
    throw new ValidationError("after_id 与 before_id 不能同时指定");
  }
  const limit = parseIntParam(params.limit, {
    fallback: DEFAULT_EMAIL_PAGE_LIMIT,
    min: 1,
    max: MAX_EMAIL_PAGE_LIMIT,
    label: "limit",
  });
  return { mailbox, afterId, beforeId, limit };
}
