export type ApiSuccess<T> = { ok: true; data: T };
export type ApiFailure = { ok: false; error: { code: string; message: string } };

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

function notifyUnauthorized(): void {
  if (unauthorizedHandler !== null) unauthorizedHandler();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function failureFromPayload(payload: unknown, status: number): ApiError | null {
  if (!isRecord(payload) || payload.ok !== false || !isRecord(payload.error)) return null;
  const { code, message } = payload.error;
  if (typeof code !== "string" || typeof message !== "string") return null;
  return new ApiError(code, message, status);
}

function throwFailure(failure: ApiError): never {
  if (failure.code === "UNAUTHORIZED") notifyUnauthorized();
  throw failure;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(path, { credentials: "same-origin", ...init, headers });
  } catch {
    throw new ApiError("INTERNAL_ERROR", "网络请求失败，请稍后重试", 0);
  }

  const payload = await readJson(response);
  const failure = failureFromPayload(payload, response.status);
  if (failure !== null) throwFailure(failure);

  if (!response.ok) {
    if (response.status === 401) notifyUnauthorized();
    const message = response.status >= 500 ? "服务器内部错误" : "请求失败";
    throw new ApiError("INTERNAL_ERROR", message, response.status);
  }
  if (!isRecord(payload) || payload.ok !== true || !Object.hasOwn(payload, "data")) {
    throw new ApiError("INTERNAL_ERROR", "服务器响应格式错误", response.status);
  }
  return payload.data as T;
}

export async function downloadRawEmail(id: number): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`/api/emails/${id}/raw`, { credentials: "same-origin" });
  } catch {
    throw new ApiError("INTERNAL_ERROR", "网络请求失败，请稍后重试", 0);
  }
  if (response.ok) return response.blob();

  const payload = await readJson(response);
  const failure = failureFromPayload(payload, response.status);
  if (failure !== null) throwFailure(failure);
  if (response.status === 401) notifyUnauthorized();
  const message = response.status === 404 ? "原始邮件不存在" : "下载原始邮件失败";
  throw new ApiError("INTERNAL_ERROR", message, response.status);
}

export type QueryParamValue = string | number | null | undefined;

export function withQuery(path: string, params: Record<string, QueryParamValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === "") continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query === "" ? path : `${path}?${query}`;
}

export const api = {
  get<T>(path: string): Promise<T> {
    return apiRequest<T>(path);
  },
  post<T>(path: string, body?: unknown): Promise<T> {
    return apiRequest<T>(path, {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  },
  patch<T>(path: string, body: unknown): Promise<T> {
    return apiRequest<T>(path, { method: "PATCH", body: JSON.stringify(body) });
  },
  delete<T>(path: string, body?: unknown): Promise<T> {
    return apiRequest<T>(path, {
      method: "DELETE",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  },
};
