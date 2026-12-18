import { apiKeyPrefix, generateApiKey, hashApiKey } from "../../worker/lib/crypto.ts";
import { createTestApp, jsonRequest, type JsonResponse, type TestApp, type TestEnv } from "./app.ts";
import { RAW_EML, seedMessage, seedRaw, type MessageSeed } from "./emails.ts";
import {
  dbValue,
  seedMailbox,
  seedUser,
  setupMailboxEnv,
  type SeedMailboxOptions,
  type SeedUserOptions,
} from "./mailboxes.ts";

export interface SeededApiKey {
  id: number;
  key: string;
  prefix: string;
}

export interface SeededUserKey {
  id: number;
  key: string;
  keyId: number;
}

export interface V1Fixture {
  env: TestEnv;
  app: TestApp;
}

export interface DomainsData {
  domains: string[];
}

export interface MailboxOwnView {
  id: number;
  address: string;
  localPart: string;
  domain: string;
  createdAt: number;
  isPinned: boolean;
  isFavorite: boolean;
  canLogin: boolean;
  forwardTo: string | null;
  passwordIsDefault: boolean;
  viewWindowHours: number | null;
  messageCount: number;
  unreadCount: number;
}

export const MAILBOX_OWN_KEYS = [
  "address", "canLogin", "createdAt", "domain", "forwardTo", "id", "isFavorite", "isPinned",
  "localPart", "messageCount", "passwordIsDefault", "unreadCount", "viewWindowHours",
].sort();

export interface ClaimItem {
  address: string;
  success: boolean;
  status: "created" | "claimed" | "exists" | "failed";
  mailboxId?: number;
  error?: string;
}

export interface ClaimData {
  results: ClaimItem[];
  createdCount: number;
  failedCount: number;
}

export interface EmailSummaryView {
  id: number;
  mailbox: string;
  sender: string;
  senderName: string | null;
  subject: string;
  preview: string;
  code: string | null;
  receivedAt: number;
  isRead: boolean;
}

export interface EmailDetailView extends EmailSummaryView {
  to: string;
  text: string;
  html: string;
  hasRaw: boolean;
}

export interface EmailListData {
  items: EmailSummaryView[];
  nextAfterId: number;
}

export interface WaitData {
  items: EmailSummaryView[];
  nextAfterId: number;
  timedOut: boolean;
}

export async function setupV1(overrides: Partial<TestEnv> = {}): Promise<V1Fixture> {
  const env = await setupMailboxEnv(overrides);
  return { env, app: createTestApp(env) };
}

export async function seedApiKey(env: TestEnv, userId: number, name = "v1-test-key"): Promise<SeededApiKey> {
  const key = generateApiKey();
  const result = await env.TEMP_MAIL_DB.prepare(
    "INSERT INTO api_keys (user_id, name, key_prefix, key_hash, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, NULL)",
  )
    .bind(userId, name, apiKeyPrefix(key), await hashApiKey(key), Date.now())
    .run();
  return { id: result.meta.last_row_id, key, prefix: apiKeyPrefix(key) };
}

export async function seedUserKey(
  env: TestEnv,
  username: string,
  options: SeedUserOptions = {},
): Promise<SeededUserKey> {
  const id = await seedUser(env, username, options);
  const seeded = await seedApiKey(env, id, `${username}-key`);
  return { id, key: seeded.key, keyId: seeded.id };
}

export async function seedUserMailbox(
  env: TestEnv,
  username: string,
  address: string,
  options: SeedUserOptions & SeedMailboxOptions = {},
): Promise<SeededUserKey & { mailboxId: number }> {
  const user = await seedUserKey(env, username, options);
  const mailboxId = await seedMailbox(env, address, { ...options, ownerId: user.id });
  return { ...user, mailboxId };
}

export async function seedRawMessage(
  env: TestEnv,
  mailboxId: number,
  address: string,
  uuid: string,
  seed: MessageSeed = {},
): Promise<number> {
  const key = await seedRaw(env, address, uuid, RAW_EML);
  return seedMessage(env, mailboxId, { ...seed, key });
}

export async function mailboxCounts(env: TestEnv, mailboxId: number): Promise<[number, number]> {
  const messageCount = await dbValue<number>(env, "SELECT message_count FROM mailboxes WHERE id = ?", mailboxId);
  const unreadCount = await dbValue<number>(env, "SELECT unread_count FROM mailboxes WHERE id = ?", mailboxId);
  return [messageCount ?? 0, unreadCount ?? 0];
}

export function countWhere(
  env: TestEnv,
  table: string,
  column: string,
  value: number | string,
): Promise<number> {
  return dbValue<number>(env, `SELECT COUNT(*) AS total FROM ${table} WHERE ${column} = ?`, value);
}

export function v1Fetch<T = unknown>(
  app: TestApp,
  method: string,
  path: string,
  key: string | null,
  options: { json?: unknown; headers?: HeadersInit } = {},
): Promise<JsonResponse<T>> {
  const headers = new Headers(options.headers);
  if (key !== null) headers.set("authorization", `Bearer ${key}`);
  return jsonRequest<T>(app, path, { method, headers, json: options.json });
}

export async function v1Ok<T = unknown>(
  app: TestApp,
  method: string,
  path: string,
  key: string,
  json?: unknown,
): Promise<T> {
  const response = await v1Fetch<T>(app, method, path, key, json === undefined ? {} : { json });
  if (response.status !== 200) throw new Error(`${method} ${path}: status ${response.status}`);
  if (!response.body.ok) throw new Error(`${method} ${path}: ${response.body.error.code}`);
  return response.body.data;
}
