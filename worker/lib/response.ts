import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../types.ts";
import { ApiError, type ErrorCode } from "./errors.ts";

export interface ErrorEnvelope {
  ok: false;
  error: { code: ErrorCode; message: string };
}

export function ok<T>(c: Context<AppEnv>, data: T): Response {
  return c.json({ ok: true, data });
}

export function errorEnvelope(code: ErrorCode, message: string): ErrorEnvelope {
  return { ok: false, error: { code, message } };
}

export function errorResponse(c: Context<AppEnv>, error: ApiError): Response {
  return c.json(errorEnvelope(error.code, error.message), error.status as ContentfulStatusCode);
}

export const JSON_BODY_MAX_BYTES = 64 * 1024;

export async function readJsonBody(request: Request, maxBytes: number = JSON_BODY_MAX_BYTES): Promise<unknown> {
  // 带长度声明的请求先按声明值拒绝，不读正文。
  if (Number(request.headers.get("content-length")) > maxBytes) {
    throw new ApiError("VALIDATION_ERROR", "请求体过大", 400);
  }
  try {
    return JSON.parse(await readTextWithin(request, maxBytes));
  } catch (error) {
    // 「请求体过大」原样抛出；流读取失败与解析失败一样按 400 处理，不让原始异常进入 500。
    if (error instanceof ApiError) throw error;
    throw new ApiError("VALIDATION_ERROR", "请求体不是合法的 JSON", 400);
  }
}

// 分块传输的请求没有长度声明：按实际读到的字节数判断，超过上限就停止读取。
async function readTextWithin(request: Request, maxBytes: number): Promise<string> {
  const reader = request.body?.getReader();
  if (reader === undefined) return "";
  const decoder = new TextDecoder();
  let text = "";
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done === true) return text + decoder.decode();
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel();
      throw new ApiError("VALIDATION_ERROR", "请求体过大", 400);
    }
    text += decoder.decode(value, { stream: true });
  }
}
