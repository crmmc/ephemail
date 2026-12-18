/**
 * Cyberpersons 发件渠道。
 * 与 Resend 的差异：成功码 202；from 只接受裸地址（显示名放 from_name）；
 * to/cc/bcc 只接受标量字符串（取数组首个）；无原生批量端点。
 */

import { normalizeSendPayload, resolveProviderBaseUrl, type SendPayloadInput } from "./shared.ts";

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export interface CyberpersonsSendResult {
  id: string | null;
  raw: Record<string, unknown>;
}

const CYBERPERSONS_API_BASE = "https://platform.cyberpersons.com";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flattenRecipient(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function splitFromAddress(from: string | undefined): { name: string; addr: string } {
  const text = (from ?? "").trim();
  const match = text.match(/^(.*?)\s*<\s*([^>]+)\s*>\s*$/);
  if (match !== null) {
    return { name: (match[1] ?? "").trim().replace(/^"|"$/g, ""), addr: (match[2] ?? "").trim() };
  }
  return { name: "", addr: text };
}

function toCyberpersonsBody(payload: SendPayloadInput): Record<string, unknown> {
  const normalized = normalizeSendPayload(payload);
  const { name: parsedName, addr: bareFrom } = splitFromAddress(normalized.from);
  const fromName = payload.fromName?.trim() || parsedName;
  const body: Record<string, unknown> = {
    from: bareFrom,
    to: flattenRecipient(normalized.to),
    subject: normalized.subject ?? "",
  };
  if (fromName !== "") body.from_name = fromName;
  if (normalized.html !== undefined && normalized.html !== "") body.html = normalized.html;
  if (normalized.text !== undefined && normalized.text !== "") body.text = normalized.text;
  const cc = flattenRecipient(normalized.cc);
  if (cc !== "") body.cc = cc;
  const bcc = flattenRecipient(normalized.bcc);
  if (bcc !== "") body.bcc = bcc;
  if (normalized.reply_to !== undefined) {
    body.reply_to = Array.isArray(normalized.reply_to) ? normalized.reply_to[0] : normalized.reply_to;
  }
  if (normalized.headers !== undefined) body.headers = normalized.headers;
  return body;
}

function extractId(data: unknown): string | null {
  if (!isRecord(data)) return null;
  const payload = data.data;
  if (!isRecord(payload)) return null;
  const id = payload.message_id;
  if (typeof id === "string" && id !== "") return id;
  if (typeof id === "number") return String(id);
  return null;
}

function extractErrorMessage(data: unknown, response: Response): string {
  if (isRecord(data)) {
    const err = data.error;
    if (isRecord(err)) {
      const type = typeof err.type === "string" ? err.type : "";
      const message = typeof err.message === "string" ? err.message : "";
      if (type !== "" && message !== "") return `${type}: ${message}`;
      if (message !== "") return message;
      if (type !== "") return type;
      try {
        return JSON.stringify(err);
      } catch {
        return "unknown error";
      }
    }
    if (typeof err === "string" && err !== "") return err;
    if (typeof data.message === "string" && data.message !== "") return data.message;
  }
  if (response.statusText !== "") return `HTTP ${response.status} ${response.statusText}`;
  return "Cyberpersons send failed";
}

export async function sendEmailWithCyberpersons(
  apiKey: string,
  payload: SendPayloadInput,
  fetchImpl: FetchImpl = fetch,
  baseUrl?: string,
): Promise<CyberpersonsSendResult> {
  const body = toCyberpersonsBody(payload);
  if (body.to === "") throw new Error("Cyberpersons 渠道至少需要一个收件人");
  const endpoint = `${resolveProviderBaseUrl(baseUrl, CYBERPERSONS_API_BASE)}/email/v1/send`;
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  let data: unknown = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok || (isRecord(data) && data.success === false)) {
    throw new Error(`Cyberpersons send failed: ${extractErrorMessage(data, response)}`);
  }
  const raw = isRecord(data) ? data : {};
  return { id: extractId(data), raw };
}
