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

export async function readJsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new ApiError("VALIDATION_ERROR", "请求体不是合法的 JSON", 400);
  }
}
