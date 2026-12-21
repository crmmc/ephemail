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
  // 只看 Content-Length：超限的请求在解析前拒绝，不把正文读进内存。
  const contentLength = Number(request.headers.get("content-length"));
  if (contentLength > maxBytes) {
    throw new ApiError("VALIDATION_ERROR", "请求体过大", 400);
  }
  try {
    return await request.json();
  } catch {
    throw new ApiError("VALIDATION_ERROR", "请求体不是合法的 JSON", 400);
  }
}
