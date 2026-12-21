import { Hono, type Context } from "hono";
import { parseMailDomains } from "../lib/email-address.ts";
import { ApiError } from "../lib/errors.ts";
import { type ClaimMailboxStatus, createOrClaimMailbox } from "../lib/mailbox-claim.ts";
import {
  MAILBOX_COLUMNS,
  deleteMailbox,
  getMailboxAccess,
  mapMailboxOwn,
  type MailboxOwn,
  type MailboxOwnRow,
} from "../lib/mailboxes.ts";
import { parseMailboxQuery } from "../lib/messages-input.ts";
import {
  clearMailboxEmails,
  deleteEmail,
  getEmailDetail,
  getEmailRawBytes,
  listEmails,
  type EmailSummary,
} from "../lib/messages.ts";
import { ok, readJsonBody } from "../lib/response.ts";
import { parseIdParam } from "../lib/validation.ts";
import {
  generateRandomLocals,
  parseCreateMailboxesBody,
  parseV1AddressQuery,
  parseV1EmailListQuery,
  parseV1WaitQuery,
} from "../lib/v1-input.ts";
import { getSession } from "../middleware/session.ts";
import type { AppEnv, UserSession } from "../types.ts";

export const v1Routes = new Hono<AppEnv>();

const V1_WAIT_POLL_INTERVAL_MS = 2_000;
const WAIT_MESSAGE_COLUMNS =
  "id, sender, sender_name, subject, verification_code, preview, received_at, is_read";

interface V1ClaimResult {
  address: string;
  success: boolean;
  status: ClaimMailboxStatus;
  mailboxId?: number;
  error?: string;
}

interface WaitMessageRow {
  id: number;
  sender: string;
  sender_name: string | null;
  subject: string;
  verification_code: string | null;
  preview: string | null;
  received_at: number;
  is_read: number;
}

function requireUserSession(c: Context<AppEnv>): UserSession {
  const session = getSession(c);
  if (session === null || session.role === "mailbox") {
    throw new ApiError("UNAUTHORIZED", "API Key 无效或已吊销", 401);
  }
  return session;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function fetchMessagesAfter(
  db: D1Database,
  mailboxId: number,
  mailboxAddress: string,
  afterId: number,
): Promise<EmailSummary[]> {
  const { results } = await db
    .prepare(`SELECT ${WAIT_MESSAGE_COLUMNS} FROM messages WHERE mailbox_id = ? AND id > ? ORDER BY id ASC`)
    .bind(mailboxId, afterId)
    .all<WaitMessageRow>();
  return results.map((row) => ({
    id: row.id,
    mailbox: mailboxAddress,
    sender: row.sender,
    senderName: row.sender_name ?? null,
    subject: row.subject,
    preview: row.preview ?? "",
    code: row.verification_code ?? null,
    receivedAt: row.received_at,
    isRead: row.is_read === 1,
  }));
}

v1Routes.get("/domains", (c) => ok(c, { domains: parseMailDomains(c.env.MAIL_DOMAIN) }));

v1Routes.post("/mailboxes", async (c) => {
  const session = requireUserSession(c);
  const domains = parseMailDomains(c.env.MAIL_DOMAIN);
  const input = parseCreateMailboxesBody(await readJsonBody(c.req.raw), domains);
  const addresses =
    input.mode === "random"
      ? generateRandomLocals(input.count, input.length).map((local) => `${local}@${input.domain}`)
      : input.locals.map((local) => `${local}@${input.domain}`);

  const results: V1ClaimResult[] = [];
  let createdCount = 0;
  let failedCount = 0;
  for (const address of addresses) {
    const result = await createOrClaimMailbox(c.env.TEMP_MAIL_DB, address, session.userId, domains);
    const success = result.status !== "failed";
    if (success) createdCount += 1;
    else failedCount += 1;
    const item: V1ClaimResult = { address: result.address, success, status: result.status };
    if (result.mailboxId !== undefined) item.mailboxId = result.mailboxId;
    if (result.status === "failed") item.error = result.reason ?? "创建邮箱失败";
    results.push(item);
  }
  return ok(c, { results, createdCount, failedCount });
});

v1Routes.get("/mailboxes", async (c) => {
  const session = requireUserSession(c);
  const { results } = await c.env.TEMP_MAIL_DB.prepare(
    `SELECT ${MAILBOX_COLUMNS}, um.id AS binding_id, um.is_pinned, um.is_favorite ` +
      "FROM user_mailboxes um JOIN mailboxes m ON m.id = um.mailbox_id " +
      "WHERE um.user_id = ? ORDER BY um.is_pinned DESC, um.id DESC",
  )
    .bind(session.userId)
    .all<MailboxOwnRow>();
  const mailboxes: MailboxOwn[] = results.map(mapMailboxOwn);
  return ok(c, { mailboxes });
});

v1Routes.delete("/mailboxes", async (c) => {
  const session = requireUserSession(c);
  const address = parseV1AddressQuery(c.req.query());
  const access = await getMailboxAccess(c.env.TEMP_MAIL_DB, session, address);
  await deleteMailbox(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, access.mailbox.id);
  return ok(c, { deleted: true });
});

v1Routes.get("/emails", async (c) => {
  const session = requireUserSession(c);
  const query = parseV1EmailListQuery(c.req.query());
  const result = await listEmails(c.env.TEMP_MAIL_DB, session, query);
  return ok(c, { items: result.items, nextAfterId: result.nextAfterId });
});

v1Routes.delete("/emails", async (c) => {
  const session = requireUserSession(c);
  const mailbox = parseMailboxQuery(c.req.query());
  return ok(c, await clearMailboxEmails(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, session, mailbox));
});

v1Routes.get("/emails/:id/raw", async (c) => {
  const session = requireUserSession(c);
  const id = parseIdParam(c.req.param("id"), "邮件 id");
  const bytes = await getEmailRawBytes(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, session, id);
  return ok(c, {
    filename: `${id}.eml`,
    contentType: "message/rfc822",
    contentBase64: arrayBufferToBase64(bytes),
  });
});

v1Routes.get("/emails/:id", async (c) => {
  const session = requireUserSession(c);
  const id = parseIdParam(c.req.param("id"), "邮件 id");
  const email = await getEmailDetail(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, session, id);
  return ok(c, { email });
});

v1Routes.delete("/emails/:id", async (c) => {
  const session = requireUserSession(c);
  const id = parseIdParam(c.req.param("id"), "邮件 id");
  return ok(c, await deleteEmail(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, session, id));
});

v1Routes.get("/wait", async (c) => {
  const session = requireUserSession(c);
  const { mailbox, afterId, timeoutSeconds } = parseV1WaitQuery(c.req.query());
  const access = await getMailboxAccess(c.env.TEMP_MAIL_DB, session, mailbox);
  const deadline = Date.now() + timeoutSeconds * 1000;

  let items = await fetchMessagesAfter(c.env.TEMP_MAIL_DB, access.mailbox.id, access.mailbox.address, afterId);
  while (items.length === 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return ok(c, { items: [], nextAfterId: afterId, timedOut: true });
    await delay(Math.min(V1_WAIT_POLL_INTERVAL_MS, remaining));
    items = await fetchMessagesAfter(c.env.TEMP_MAIL_DB, access.mailbox.id, access.mailbox.address, afterId);
  }
  const last = items[items.length - 1];
  return ok(c, { items, nextAfterId: last === undefined ? afterId : last.id, timedOut: false });
});
