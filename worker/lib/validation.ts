export const MIN_PASSWORD_LENGTH = 6;

export class ValidationError extends Error {
  readonly code = "VALIDATION_ERROR";
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export interface UsernameOptions {
  reservedNames?: readonly string[];
}

export function validateUsername(input: unknown, options: UsernameOptions = {}): string {
  if (typeof input !== "string") throw new ValidationError("用户名必须为字符串");
  const username = normalizeUsername(input);
  if (username.length === 0) throw new ValidationError("用户名不能为空");
  if (username.includes("@")) throw new ValidationError("用户名不能包含 @");
  for (const reserved of options.reservedNames ?? []) {
    if (reserved.trim() !== "" && username === normalizeUsername(reserved)) {
      throw new ValidationError("用户名不能与管理员相同");
    }
  }
  return username;
}

const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_PART_LENGTH = 64;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidEmail(value: string): boolean {
  if (value.length === 0 || value.length > MAX_EMAIL_LENGTH) return false;
  if (!EMAIL_PATTERN.test(value)) return false;
  const atIndex = value.lastIndexOf("@");
  return atIndex > 0 && atIndex <= MAX_LOCAL_PART_LENGTH;
}

export function validateEmail(input: unknown, label = "邮箱地址"): string {
  if (typeof input !== "string") throw new ValidationError(`${label}必须为字符串`);
  const email = normalizeEmail(input);
  if (!isValidEmail(email)) throw new ValidationError(`${label}格式不正确`);
  return email;
}

export interface IntParamOptions {
  fallback: number;
  min?: number;
  max?: number;
  label?: string;
}

function parseIntegerText(trimmed: string, label: string): number {
  if (!/^-?\d+$/.test(trimmed)) throw new ValidationError(`${label}必须为整数`);
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) throw new ValidationError(`${label}超出范围`);
  return value;
}

export function parseIntParam(raw: string | null | undefined, options: IntParamOptions): number {
  const label = options.label ?? "整数参数";
  if (raw === null || raw === undefined || raw.trim() === "") return options.fallback;
  const value = parseIntegerText(raw.trim(), label);
  if (options.min !== undefined && value < options.min) {
    throw new ValidationError(`${label}不能小于 ${options.min}`);
  }
  if (options.max !== undefined && value > options.max) {
    throw new ValidationError(`${label}不能大于 ${options.max}`);
  }
  return value;
}

export function parseIdParam(raw: string | null | undefined, label = "id"): number {
  if (raw === null || raw === undefined || raw.trim() === "") {
    throw new ValidationError(`${label}不能为空`);
  }
  const value = parseIntegerText(raw.trim(), label);
  if (value < 1) throw new ValidationError(`${label}必须为正整数`);
  return value;
}

export function validatePassword(input: unknown, label = "密码"): string {
  if (typeof input !== "string") throw new ValidationError(`${label}必须为字符串`);
  if (input.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(`${label}长度不能少于 ${MIN_PASSWORD_LENGTH} 位`);
  }
  return input;
}
