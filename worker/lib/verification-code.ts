/**
 * 后端验证码提取。
 * 结果写入 messages.verification_code。
 */
import { htmlToText } from "./html-text.ts";

export interface VerificationCodeInput {
  subject?: string;
  text?: string;
  html?: string;
}

// 退化输入（如正文全为 a）会让正则耗时随长度平方增长；验证码不会出现在长邮件尾部，进入正则前先截断
export const VERIFICATION_CODE_INPUT_LIMIT = 20_000;

const KEYWORD =
  "(?:verification|one[-\\s]?time|two[-\\s]?factor|2fa|security|auth|login|confirm|code|otp|验证码|校验码|驗證碼|確認碼|認證碼|認証コード|인증코드|코드)";
const SEP_CLASS = "[\\u00A0\\s\\-–—_.·•∙‧'']";
const CODE_CHUNK = `([0-9](?:${SEP_CLASS}?[0-9]){3,7})`;

const SUBJECT_PATTERNS = [
  new RegExp(`${KEYWORD}[^\\n\\r\\d]{0,20}(?<!\\d)${CODE_CHUNK}(?!\\d)`, "i"),
  new RegExp(`(?<!\\d)${CODE_CHUNK}(?!\\d)[^\\n\\r\\d]{0,20}${KEYWORD}`, "i"),
];
const BODY_PATTERNS = [
  new RegExp(`${KEYWORD}[\\s\\S]{0,30}?(?<!\\d)${CODE_CHUNK}(?!\\d)`, "i"),
  new RegExp(`(?<!\\d)${CODE_CHUNK}(?!\\d)[\\s\\S]{0,30}?${KEYWORD}`, "i"),
];
const LOOSE_BODY_PATTERNS = [
  new RegExp(`${KEYWORD}[\\s\\S]{0,80}?(?<!\\d)${CODE_CHUNK}(?!\\d)`, "i"),
  new RegExp(`(?<!\\d)${CODE_CHUNK}(?!\\d)[\\s\\S]{0,80}?${KEYWORD}`, "i"),
];

export function extractVerificationCode(input: VerificationCodeInput = {}): string {
  const subject = (input.subject ?? "").slice(0, VERIFICATION_CODE_INPUT_LIMIT);
  const text = (input.text ?? "").slice(0, VERIFICATION_CODE_INPUT_LIMIT);
  const html = (input.html ?? "").slice(0, VERIFICATION_CODE_INPUT_LIMIT);

  // 先剔除邮箱地址与 URL，避免转发头/链接里的数字串被关键词规则误判成验证码
  const subjectText = stripNoise(subject);
  const textBody = stripNoise(text).replace(/\s+/g, " ").trim();
  const htmlBody = stripNoise(stripHtml(html)).replace(/\s+/g, " ").trim();
  const body = textBody || htmlBody || "";

  for (const pattern of SUBJECT_PATTERNS) {
    const match = subjectText.match(pattern);
    if (match && match[1]) {
      const digits = normalizeDigits(match[1]);
      if (digits && !looksLikeDate(digits)) return digits;
    }
  }

  for (const pattern of BODY_PATTERNS) {
    const match = body.match(pattern);
    if (match && match[1]) {
      const digits = normalizeDigits(match[1]);
      if (digits && !looksLikeDate(digits)) return digits;
    }
  }

  for (const pattern of LOOSE_BODY_PATTERNS) {
    const match = body.match(pattern);
    if (match && match[1]) {
      const digits = normalizeDigits(match[1]);
      if (digits && !looksLikeDate(digits) && !isLikelyNonVerificationCode(digits, body)) {
        return digits;
      }
    }
  }

  return "";
}

function normalizeDigits(chunk: string): string {
  const digits = String(chunk || "").replace(/\D+/g, "");
  if (digits.length >= 4 && digits.length <= 8) return digits;
  return "";
}

// 剔除 URL 与邮箱地址：先处理 URL（自身可能含 @），再处理邮箱
function stripNoise(value: string): string {
  return String(value || "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ")
    // 起始边界让引擎只在连续串的起点尝试，否则一长串不含 @ 的字符会触发平方级回溯
    .replace(/(?<![A-Za-z0-9._%+'-])[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, " ");
}

function stripHtml(html: string): string {
  return htmlToText(html)
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(\d+);/g, (_match: string, digits: string) => {
      try {
        return String.fromCharCode(parseInt(digits, 10));
      } catch {
        return " ";
      }
    })
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// 日期型数字串（如转发邮件头 Date: 2026-10-29 → 20261029）不能当验证码
function looksLikeDate(digits: string): boolean {
  if (digits.length !== 8) return false;
  const year = parseInt(digits.slice(0, 4), 10);
  const month = parseInt(digits.slice(4, 6), 10);
  const day = parseInt(digits.slice(6, 8), 10);
  return year >= 2000 && year <= 2099 && month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function isLikelyNonVerificationCode(digits: string, context = ""): boolean {
  if (!digits) return true;

  const year = parseInt(digits, 10);
  if (digits.length === 4 && year >= 2000 && year <= 2099) return true;

  if (digits.length === 5) {
    const lowerContext = context.toLowerCase();
    if (
      lowerContext.includes("address") ||
      lowerContext.includes("street") ||
      lowerContext.includes("zip") ||
      lowerContext.includes("postal") ||
      /\b[a-z]{2,}\s+\d{5}\b/i.test(context)
    ) {
      return true;
    }
  }

  const addressMatch = context.match(/\b(\d+)\s+[A-Z][a-z]+(?:,|\b)/i);
  return addressMatch !== null && addressMatch[1] === digits;
}
