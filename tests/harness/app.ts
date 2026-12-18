import assert from "node:assert/strict";
import worker from "../../worker/index.ts";
import { createTestD1, type TestD1 } from "./d1.ts";
import { MemoryR2 } from "./r2.ts";

export interface TestEnv {
  TEMP_MAIL_DB: TestD1;
  MAIL_EML: MemoryR2;
  MAIL_DOMAIN: string;
  ADMIN_NAME: string;
  ADMIN_PASSWORD: string;
  JWT_TOKEN: string;
  RESEND_API_KEY: string;
  SENDFLARE_API_KEY: string;
  CYBERPERSONS_API_KEY: string;
  FORWARD_RULES: string;
}

export const SESSION_COOKIE_NAME = "ephemail_session";

const TEST_ORIGIN = "http://ephemail.test";

export function createTestEnv(overrides: Partial<TestEnv> = {}): TestEnv {
  return {
    TEMP_MAIL_DB: createTestD1(),
    MAIL_EML: new MemoryR2(),
    MAIL_DOMAIN: "example.com",
    ADMIN_NAME: "admin",
    ADMIN_PASSWORD: "test-admin-password",
    JWT_TOKEN: "test-jwt-token",
    RESEND_API_KEY: "",
    SENDFLARE_API_KEY: "",
    CYBERPERSONS_API_KEY: "",
    FORWARD_RULES: "",
    ...overrides,
  };
}

export class CookieJar {
  private readonly cookies = new Map<string, string>();

  capture(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(";");
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      const isDeletion =
        value === "" ||
        attributes.some((attribute) => {
          const [key, rawValue] = attribute.split("=");
          if (key.trim().toLowerCase() !== "max-age" || rawValue === undefined) return false;
          return Number(rawValue.trim()) <= 0;
        });
      if (isDeletion) {
        this.cookies.delete(name);
        continue;
      }
      this.cookies.set(name, value);
    }
  }

  header(): string | undefined {
    if (this.cookies.size === 0) return undefined;
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  set(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  clear(): void {
    this.cookies.clear();
  }
}

export interface TestRequestInit extends Omit<RequestInit, "body" | "headers"> {
  headers?: HeadersInit;
  body?: BodyInit | null;
  json?: unknown;
  withCookies?: boolean;
}

export interface TestApp {
  readonly env: TestEnv;
  readonly cookies: CookieJar;
  request(path: string, init?: TestRequestInit): Promise<Response>;
}

interface WorkerFetchHandler {
  fetch: (request: Request, env: unknown, executionCtx?: unknown) => Response | Promise<Response>;
}

const workerHandler = worker as unknown as WorkerFetchHandler;

export function createTestApp(env: TestEnv = createTestEnv()): TestApp {
  const cookies = new CookieJar();

  const request = async (path: string, init: TestRequestInit = {}): Promise<Response> => {
    const { json, withCookies, ...requestInit } = init;
    if (json !== undefined && requestInit.body !== undefined) {
      throw new Error("TestApp.request: use either json or body, not both");
    }

    const headers = new Headers(requestInit.headers);
    if (json !== undefined) headers.set("content-type", "application/json");
    if (withCookies !== false && !headers.has("cookie")) {
      const cookieHeader = cookies.header();
      if (cookieHeader !== undefined) headers.set("cookie", cookieHeader);
    }

    const url = path.startsWith("http://") || path.startsWith("https://")
      ? path
      : new URL(path, TEST_ORIGIN).toString();
    const body = json !== undefined ? JSON.stringify(json) : requestInit.body;
    const response = await workerHandler.fetch(new Request(url, { ...requestInit, headers, body }), env);
    cookies.capture(response);
    return response;
  };

  return { env, cookies, request };
}

export type ApiEnvelope<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } };

export interface JsonResponse<T = unknown> {
  status: number;
  headers: Headers;
  body: ApiEnvelope<T>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function assertEnvelope<T>(payload: unknown, path: string): asserts payload is ApiEnvelope<T> {
  assert.ok(isRecord(payload), `${path}: response body must be a JSON object`);
  if (payload.ok === true) {
    assert.ok("data" in payload, `${path}: success envelope must include data`);
    return;
  }
  assert.equal(payload.ok, false, `${path}: envelope ok must be boolean`);
  assert.ok(isRecord(payload.error), `${path}: error envelope must include an error object`);
  assert.equal(typeof payload.error.code, "string", `${path}: error.code must be a string`);
  assert.equal(typeof payload.error.message, "string", `${path}: error.message must be a string`);
}

export async function jsonRequest<T = unknown>(
  app: TestApp,
  path: string,
  init?: TestRequestInit,
): Promise<JsonResponse<T>> {
  const response = await app.request(path, init);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    assert.fail(`${path}: response body is not valid JSON`);
  }
  assertEnvelope<T>(payload, path);
  return { status: response.status, headers: response.headers, body: payload };
}

let harnessLoginIpSequence = 0;

function nextHarnessLoginIp(): string {
  harnessLoginIpSequence += 1;
  return `198.18.${Math.floor(harnessLoginIpSequence / 256) % 256}.${harnessLoginIpSequence % 256}`;
}

export async function loginAs(env: TestEnv, username: string, password: string, ip: string = nextHarnessLoginIp()): Promise<TestApp> {
  const app = createTestApp(env);
  const response = await jsonRequest(app, "/api/login", {
    method: "POST",
    json: { username, password },
    headers: { "cf-connecting-ip": ip },
  });
  assert.equal(response.status, 200, `login failed for ${username}`);
  assert.ok(app.cookies.get(SESSION_COOKIE_NAME), "login did not set the session cookie");
  return app;
}
