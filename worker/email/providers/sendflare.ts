/**
 * SendFlare 发件渠道：把标准化 payload 适配为 sendflare-sdk-ts 的 SendEmailReq。
 * SendFlare 无独立 html/text 字段，统一放入 body（优先 html）；to 仅支持单收件人。
 */

import { createSendflare, type SendEmailReq } from "sendflare-sdk-ts";
import { normalizeSendPayload, resolveProviderBaseUrl, type SendPayloadInput } from "./shared.ts";

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export interface SendflareSendResult {
  id: string | null;
  raw: Record<string, unknown>;
}

const SENDFLARE_API_BASE = "https://api.sendflare.com";
const SENDFLARE_ENDPOINT = `${SENDFLARE_API_BASE}/v1/send`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toSendflareRequest(payload: SendPayloadInput): SendEmailReq {
  const body = normalizeSendPayload(payload);
  const replyTo = body.reply_to
    ? Array.isArray(body.reply_to)
      ? body.reply_to
      : [body.reply_to]
    : [];
  return {
    from: body.from ?? "",
    to: body.to[0] ?? "",
    subject: body.subject ?? "",
    body: body.html ?? body.text ?? "",
    cc: body.cc ?? [],
    bcc: body.bcc ?? [],
    replyTo,
  };
}

function extractId(raw: Record<string, unknown>): string | null {
  const data = raw.data;
  if (isRecord(data)) {
    const id = data.id;
    if (typeof id === "string" && id !== "") return id;
    if (typeof id === "number") return String(id);
  }
  return typeof raw.requestId === "string" && raw.requestId !== "" ? raw.requestId : null;
}

function assertResponseOk(raw: Record<string, unknown>): void {
  if (raw.success === false) {
    const message = typeof raw.message === "string" && raw.message !== "" ? raw.message : "SendFlare 发送失败";
    throw new Error(message);
  }
}

async function sendRequest(
  apiKey: string,
  req: SendEmailReq,
  fetchImpl?: FetchImpl,
  baseUrl?: string,
): Promise<Record<string, unknown>> {
  const hasBaseUrl = typeof baseUrl === "string" && baseUrl.trim() !== "";
  if (fetchImpl === undefined && !hasBaseUrl) {
    const response: unknown = await createSendflare(apiKey).sendEmail(req);
    return isRecord(response) ? response : {};
  }
  // shortcut: sendflare-sdk-ts 不支持注入 fetch；测试注入 fetchImpl 或 baseUrl 覆盖时按 SDK 相同的 HTTP 协议请求，默认生产路径仍使用 createSendflare。
  const endpoint = hasBaseUrl
    ? `${resolveProviderBaseUrl(baseUrl, SENDFLARE_API_BASE)}/v1/send`
    : SENDFLARE_ENDPOINT;
  const requestFetch = fetchImpl ?? fetch;
  const response = await requestFetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(req),
  });
  if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
  const data: unknown = await response.json();
  return isRecord(data) ? data : {};
}

export async function sendEmailWithSendflare(
  apiKey: string,
  payload: SendPayloadInput,
  fetchImpl?: FetchImpl,
  baseUrl?: string,
): Promise<SendflareSendResult> {
  const req = toSendflareRequest(payload);
  if (req.to === "") throw new Error("SendFlare 渠道至少需要一个收件人");
  const raw = await sendRequest(apiKey, req, fetchImpl, baseUrl);
  assertResponseOk(raw);
  return { id: extractId(raw), raw };
}
