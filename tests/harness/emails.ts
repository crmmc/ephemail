import { buildEmlObjectKey } from "../../worker/lib/r2.ts";
import type { TestApp, TestEnv } from "./app.ts";

export const HOUR_MS = 3_600_000;
export const RAW_EML =
  "From: Sender Name <sender@example.com>\r\nTo: dest@example.com\r\nSubject: Your verification code\r\n" +
  "Content-Type: text/plain; charset=utf-8\r\n\r\nYour verification code is 482913.\r\n";
export const HTML_EML =
  "From: sender@example.com\r\nTo: dest@example.com\r\nSubject: HTML\r\n" +
  "Content-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <b>world</b></p>\r\n";

export interface MessageSeed {
  sender?: string;
  senderName?: string | null;
  toAddrs?: string;
  subject?: string;
  code?: string | null;
  preview?: string | null;
  key?: string;
  receivedAt?: number;
  isRead?: boolean;
}

export interface ListPage {
  items: any[];
  nextAfterId: number;
  nextBeforeId: number | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

export async function seedMessage(env: TestEnv, mailboxId: number, seed: MessageSeed = {}): Promise<number> {
  const result = await env.TEMP_MAIL_DB.prepare(
    "INSERT INTO messages (mailbox_id, sender, sender_name, to_addrs, subject, verification_code, preview, r2_object_key, size_bytes, received_at, is_read) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      mailboxId,
      seed.sender ?? "sender@example.com",
      seed.senderName ?? null,
      seed.toAddrs ?? "dest@example.com",
      seed.subject ?? "Subject",
      seed.code ?? null,
      seed.preview ?? "preview",
      seed.key ?? "",
      0,
      seed.receivedAt ?? Date.now(),
      seed.isRead === true ? 1 : 0,
    )
    .run();
  return result.meta.last_row_id;
}

export async function setCounts(
  env: TestEnv,
  mailboxId: number,
  messageCount: number,
  unreadCount: number,
): Promise<void> {
  await env.TEMP_MAIL_DB.prepare("UPDATE mailboxes SET message_count = ?, unread_count = ? WHERE id = ?")
    .bind(messageCount, unreadCount, mailboxId)
    .run();
}

export function deletedKeys(app: TestApp): string[] {
  return app.env.MAIL_EML.ops.filter((op) => op.op === "delete").flatMap((op) => op.keys).sort();
}

export async function seedRaw(
  env: TestEnv,
  address: string,
  uuid: string,
  raw: string,
  timestamp: number = Date.now(),
): Promise<string> {
  const key = buildEmlObjectKey(address, timestamp, uuid);
  await env.MAIL_EML.put(key, raw);
  return key;
}
