import { SettingsValidationError } from "./settings.ts";
import { ValidationError } from "./validation.ts";

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "INVALID_CREDENTIALS"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "MAILBOX_LIMIT_EXCEEDED"
  | "PASSWORD_REQUIRED"
  | "RATE_LIMITED"
  | "UNSUPPORTED_PROVIDER"
  | "PROVIDER_NOT_CONFIGURED"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

export function toApiError(error: unknown): ApiError | null {
  if (error instanceof ApiError) return error;
  if (error instanceof ValidationError || error instanceof SettingsValidationError) {
    return new ApiError("VALIDATION_ERROR", error.message, 400);
  }
  return null;
}
