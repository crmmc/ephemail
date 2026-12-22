import { Hono, type Context } from "hono";
import { parseMailDomains } from "../lib/email-address.ts";
import { ApiError } from "../lib/errors.ts";
import {
  parseBindingPatch,
  parseClaimAddressesBody,
  parseMailboxBatchBody,
  parseMailboxMetadataPatch,
  parseMailboxPasswordBody,
  parseManagedMailboxesQuery,
  parseMyMailboxesQuery,
} from "../lib/mailbox-input.ts";
import {
  resetMailboxPassword,
  setMailboxPassword,
  updateMailboxBinding,
  updateMailboxMetadata,
} from "../lib/mailbox-admin.ts";
import { applyMailboxBatch } from "../lib/mailbox-batch.ts";
import { createOrClaimMailbox } from "../lib/mailbox-claim.ts";
import { listManagedMailboxes, listMyMailboxes } from "../lib/mailbox-queries.ts";
import { deleteMailbox, resolveMailboxManageAccess } from "../lib/mailboxes.ts";
import { ok, readJsonBody } from "../lib/response.ts";
import { parseIdParam } from "../lib/validation.ts";
import { getSession } from "../middleware/session.ts";
import type { AppEnv, UserSession } from "../types.ts";

export const mailboxRoutes = new Hono<AppEnv>();

function getUserSession(c: Context<AppEnv>): UserSession {
  const session = getSession(c);
  if (session === null) throw new ApiError("UNAUTHORIZED", "未登录或会话已失效", 401);
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权访问该资源", 403);
  return session;
}

function mailboxIdParam(c: Context<AppEnv>): number {
  return parseIdParam(c.req.param("id"), "邮箱 id");
}

mailboxRoutes.get("/my/mailboxes", async (c) => {
  const session = getUserSession(c);
  return ok(c, await listMyMailboxes(c.env.TEMP_MAIL_DB, session, parseMyMailboxesQuery(c.req.query())));
});

mailboxRoutes.get("/mailboxes", async (c) => {
  const session = getUserSession(c);
  return ok(c, await listManagedMailboxes(c.env.TEMP_MAIL_DB, session, parseManagedMailboxesQuery(c.req.query())));
});

mailboxRoutes.post("/mailboxes", async (c) => {
  const session = getUserSession(c);
  const addresses = parseClaimAddressesBody(await readJsonBody(c.req.raw));
  const domains = parseMailDomains(c.env.MAIL_DOMAIN);
  const results: Array<{ address: string; success: boolean; mailboxId?: number; reason?: string }> = [];
  let createdCount = 0;
  let failedCount = 0;
  for (const address of addresses) {
    const result = await createOrClaimMailbox(c.env.TEMP_MAIL_DB, address, session.userId, domains);
    const success = result.status !== "failed";
    if (success) createdCount += 1;
    else failedCount += 1;
    results.push({ address: result.address, success, mailboxId: result.mailboxId, reason: result.reason });
  }
  return ok(c, { results, createdCount, failedCount });
});

mailboxRoutes.post("/mailboxes/batch", async (c) => {
  const session = getUserSession(c);
  const input = parseMailboxBatchBody(await readJsonBody(c.req.raw));
  return ok(c, await applyMailboxBatch(c.env.TEMP_MAIL_DB, session, input));
});

mailboxRoutes.patch("/mailboxes/:id", async (c) => {
  const session = getUserSession(c);
  const mailboxId = mailboxIdParam(c);
  const patch = parseMailboxMetadataPatch(await readJsonBody(c.req.raw));
  return ok(c, await updateMailboxMetadata(c.env.TEMP_MAIL_DB, session, mailboxId, patch));
});

mailboxRoutes.delete("/mailboxes/:id", async (c) => {
  const session = getUserSession(c);
  const mailboxId = mailboxIdParam(c);
  await resolveMailboxManageAccess(c.env.TEMP_MAIL_DB, session, mailboxId);
  await deleteMailbox(c.env.TEMP_MAIL_DB, c.env.MAIL_EML, mailboxId);
  return ok(c, { deleted: true });
});

mailboxRoutes.post("/mailboxes/:id/password", async (c) => {
  const session = getUserSession(c);
  const mailboxId = mailboxIdParam(c);
  const password = parseMailboxPasswordBody(await readJsonBody(c.req.raw));
  await setMailboxPassword(c.env.TEMP_MAIL_DB, session, mailboxId, password);
  return ok(c, { updated: true, passwordIsDefault: false });
});

mailboxRoutes.post("/mailboxes/:id/reset-password", async (c) => {
  const session = getUserSession(c);
  const mailboxId = mailboxIdParam(c);
  await resetMailboxPassword(c.env.TEMP_MAIL_DB, session, mailboxId);
  return ok(c, { updated: true, canLogin: false, passwordIsDefault: true });
});

mailboxRoutes.patch("/my/mailboxes/:id/binding", async (c) => {
  const session = getUserSession(c);
  const mailboxId = mailboxIdParam(c);
  const patch = parseBindingPatch(await readJsonBody(c.req.raw));
  return ok(c, await updateMailboxBinding(c.env.TEMP_MAIL_DB, session, mailboxId, patch));
});
