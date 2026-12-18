/**
 * Resend 发件渠道：单发 / 批量 / 查询 / 改期 / 取消。
 * scheduledAt 在本模块边界从 Unix 毫秒转换为 Resend 要求的 ISO 字符串。
 */

import { normalizeSendPayload, resolveProviderBaseUrl, type SendPayloadInput } from "./shared.ts";

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export interface ResendSendResult {
  id: string | null;
  raw: Record<string, unknown>;
}

const RESEND_API_BASE = "https://api.resend.com";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function extractError(data: unknown, fallback: string): string {
  if (isRecord(data)) {
    if (typeof data.message === "string" && data.message !== "") return data.message;
    if (typeof data.error === "string" && data.error !== "") return data.error;
  }
  return fallback;
}

function toResendBody(payload: SendPayloadInput): Record<string, unknown> {
  const normalized = normalizeSendPayload(payload);
  const body: Record<string, unknown> = { to: normalized.to };
  if (normalized.from !== undefined) body.from = normalized.from;
  if (normalized.subject !== undefined) body.subject = normalized.subject;
  if (normalized.html !== undefined) body.html = normalized.html;
  if (normalized.text !== undefined) body.text = normalized.text;
  if (normalized.cc !== undefined) body.cc = normalized.cc;
  if (normalized.bcc !== undefined) body.bcc = normalized.bcc;
  if (normalized.reply_to !== undefined) body.reply_to = normalized.reply_to;
  if (normalized.headers !== undefined) body.headers = normalized.headers;
  if (normalized.attachments !== undefined) body.attachments = normalized.attachments;
  if (typeof normalized.scheduled_at === "number") {
    body.scheduled_at = new Date(normalized.scheduled_at).toISOString();
  }
  return body;
}

function extractId(record: Record<string, unknown>): string | null {
  const id = record.id;
  if (typeof id === "string" && id !== "") return id;
  if (typeof id === "number") return String(id);
  return null;
}

function extractBatchRecords(data: unknown): Record<string, unknown>[] {
  const list = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.data) ? data.data : [];
  return list.map((item) => (isRecord(item) ? item : {}));
}

export async function sendEmailWithResend(
  apiKey: string,
  payload: SendPayloadInput,
  fetchImpl: FetchImpl = fetch,
  baseUrl?: string,
): Promise<ResendSendResult> {
  const response = await fetchImpl(`${resolveProviderBaseUrl(baseUrl, RESEND_API_BASE)}/emails`, {
    method: "POST",
    headers: buildHeaders(apiKey),
    body: JSON.stringify(toResendBody(payload)),
  });
  const data = await readJson(response);
  if (!response.ok) {
    throw new Error(extractError(data, response.statusText || "Resend send failed"));
  }
  const record = isRecord(data) ? data : {};
  return { id: extractId(record), raw: record };
}

export async function sendBatchWithResend(
  apiKey: string,
  payloads: readonly SendPayloadInput[],
  fetchImpl: FetchImpl = fetch,
  baseUrl?: string,
): Promise<ResendSendResult[]> {
  const items = payloads.map(toResendBody);
  const response = await fetchImpl(`${resolveProviderBaseUrl(baseUrl, RESEND_API_BASE)}/emails/batch`, {
    method: "POST",
    headers: buildHeaders(apiKey),
    body: JSON.stringify(items),
  });
  const data = await readJson(response);
  if (!response.ok) {
    throw new Error(extractError(data, response.statusText || "Resend batch send failed"));
  }
  return extractBatchRecords(data).map((record) => ({ id: extractId(record), raw: record }));
}

async function resendJsonRequest(
  url: string,
  init: RequestInit,
  fetchImpl: FetchImpl,
  fallback: string,
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, init);
  const data = await readJson(response);
  if (!response.ok) throw new Error(extractError(data, response.statusText || fallback));
  return isRecord(data) ? data : {};
}

export async function getEmailFromResend(
  apiKey: string,
  id: string,
  fetchImpl: FetchImpl = fetch,
  baseUrl?: string,
): Promise<Record<string, unknown>> {
  return resendJsonRequest(
    `${resolveProviderBaseUrl(baseUrl, RESEND_API_BASE)}/emails/${encodeURIComponent(id)}`,
    { method: "GET", headers: buildHeaders(apiKey) },
    fetchImpl,
    "Resend get failed",
  );
}

export async function updateEmailInResend(
  apiKey: string,
  { id, scheduledAt }: { id: string; scheduledAt: number },
  fetchImpl: FetchImpl = fetch,
  baseUrl?: string,
): Promise<Record<string, unknown>> {
  return resendJsonRequest(
    `${resolveProviderBaseUrl(baseUrl, RESEND_API_BASE)}/emails/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: buildHeaders(apiKey),
      body: JSON.stringify({ scheduled_at: new Date(scheduledAt).toISOString() }),
    },
    fetchImpl,
    "Resend update failed",
  );
}

export async function cancelEmailInResend(
  apiKey: string,
  id: string,
  fetchImpl: FetchImpl = fetch,
  baseUrl?: string,
): Promise<Record<string, unknown>> {
  return resendJsonRequest(
    `${resolveProviderBaseUrl(baseUrl, RESEND_API_BASE)}/emails/${encodeURIComponent(id)}/cancel`,
    { method: "POST", headers: buildHeaders(apiKey) },
    fetchImpl,
    "Resend cancel failed",
  );
}
