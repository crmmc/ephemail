import type { TestEnv } from "./app.ts";
import { TEST_MAILBOX_PASSWORD, seedMailbox, seedUser, setupMailboxEnv } from "./mailboxes.ts";

export interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export type FakeFetchHandler = (call: FetchCall) => Response | Promise<Response>;

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function makeFakeFetch(handler: FakeFetchHandler) {
  const calls: FetchCall[] = [];
  const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const rawBody = init?.body;
    const call: FetchCall = {
      url: input,
      method: init?.method ?? "GET",
      headers,
      body: typeof rawBody === "string" ? JSON.parse(rawBody) : undefined,
    };
    calls.push(call);
    return handler(call);
  };
  return { calls, fetchImpl };
}

export async function withGlobalFetch<T>(
  handler: FakeFetchHandler,
  run: (calls: FetchCall[]) => Promise<T>,
): Promise<T> {
  const originalFetch = globalThis.fetch;
  const recorded = makeFakeFetch(handler);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return recorded.fetchImpl(url, init);
  }) as typeof fetch;
  try {
    return await run(recorded.calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export interface SendingSetup {
  env: TestEnv;
  adminId: number;
  aliceId: number;
  bobId: number;
  aliceMailboxId: number;
  bobMailboxId: number;
  adminMailboxId: number;
}

export async function setupSending(overrides: Partial<TestEnv> = {}): Promise<SendingSetup> {
  const env = await setupMailboxEnv(overrides);
  const adminId = await seedUser(env, "admin", { role: "admin" });
  const aliceId = await seedUser(env, "alice");
  await env.TEMP_MAIL_DB.prepare("UPDATE users SET can_send = 1 WHERE id = ?").bind(aliceId).run();
  const bobId = await seedUser(env, "bob");
  const aliceMailboxId = await seedMailbox(env, "alice@example.com", { ownerId: aliceId, canLogin: true, password: TEST_MAILBOX_PASSWORD });
  const bobMailboxId = await seedMailbox(env, "bob@example.com", { ownerId: bobId });
  const adminMailboxId = await seedMailbox(env, "admin@example.com", { ownerId: adminId });
  return { env, adminId, aliceId, bobId, aliceMailboxId, bobMailboxId, adminMailboxId };
}

export interface SeedSentOptions {
  userId?: number | null;
  mailboxId?: number | null;
  provider?: string;
  providerMessageId?: string | null;
  fromName?: string | null;
  fromAddr?: string;
  toAddrs?: string;
  subject?: string;
  preview?: string | null;
  html?: string | null;
  text?: string | null;
  status?: string;
  scheduledAt?: number | null;
  createdAt?: number;
}

export async function seedSent(env: TestEnv, options: SeedSentOptions = {}): Promise<number> {
  const createdAt = options.createdAt ?? Date.now();
  const result = await env.TEMP_MAIL_DB.prepare(
    "INSERT INTO sent_emails (user_id, mailbox_id, provider, provider_message_id, from_name, from_addr, " +
      "to_addrs, subject, preview, html_content, text_content, status, scheduled_at, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      options.userId ?? null,
      options.mailboxId ?? null,
      options.provider ?? "resend",
      options.providerMessageId ?? null,
      options.fromName ?? null,
      options.fromAddr ?? "alice@example.com",
      options.toAddrs ?? "friend@example.net",
      options.subject ?? "Subject",
      options.preview ?? "preview",
      options.html ?? null,
      options.text ?? null,
      options.status ?? "delivered",
      options.scheduledAt ?? null,
      createdAt,
      createdAt,
    )
    .run();
  return result.meta.last_row_id;
}
