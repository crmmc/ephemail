import {
  resend as resendProvider,
  sendBatchAuto,
  sendEmailAuto,
  type AutoSendResult,
  type FetchImpl,
  type ProviderBases,
  type ProviderKeys,
} from "../email/providers/index.ts";
import { selectKeyForDomain, type ProviderName, type SendPayloadInput } from "../email/providers/shared.ts";
import type { SessionContext, UserSession } from "../types.ts";
import { ApiError } from "./errors.ts";
import { findMailboxByAddress, getMailboxAccess } from "./mailboxes.ts";
import type { SendInput } from "./send-input.ts";
import {
  buildSentPreview,
  insertSentEmail,
  loadAccessibleSent,
  mapSentDetail,
  updateSentRecord,
  type SentDetail,
  type SentRow,
  type SentStatus,
} from "./sent.ts";
import { consumeSendQuota, refundSendQuota } from "./usage.ts";

export interface SendEnv {
  RESEND_API_KEY?: string;
  SENDFLARE_API_KEY?: string;
  CYBERPERSONS_API_KEY?: string;
  RESEND_API_BASE_URL?: string;
  SENDFLARE_API_BASE_URL?: string;
  CYBERPERSONS_API_BASE_URL?: string;
}

export interface BatchSendResultItem {
  index: number;
  success: boolean;
  sent?: SentDetail;
  providerMessageId?: string | null;
  error?: string;
}

export function providerKeysFromEnv(env: SendEnv): ProviderKeys {
  return {
    resendApiKey: env.RESEND_API_KEY ?? "",
    sendflareApiKey: env.SENDFLARE_API_KEY ?? "",
    cyberpersonsApiKey: env.CYBERPERSONS_API_KEY ?? "",
  };
}

function providerBasesFromEnv(env: SendEnv): ProviderBases {
  return {
    resendBaseUrl: env.RESEND_API_BASE_URL,
    sendflareBaseUrl: env.SENDFLARE_API_BASE_URL,
    cyberpersonsBaseUrl: env.CYBERPERSONS_API_BASE_URL,
  };
}

export function requireSendPermission(session: SessionContext): UserSession {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权发送邮件", 403);
  if (!session.canSend) throw new ApiError("FORBIDDEN", "当前用户没有发信权限", 403);
  return session;
}

async function resolveSenderMailbox(
  db: D1Database,
  session: UserSession,
  from: string,
): Promise<number | null> {
  if (session.role === "admin") {
    const mailbox = await findMailboxByAddress(db, from);
    return mailbox?.id ?? null;
  }
  const access = await getMailboxAccess(db, session, from);
  return access.mailbox.id;
}

function toProviderPayload(input: SendInput): SendPayloadInput {
  return {
    from: input.from,
    fromName: input.fromName ?? undefined,
    to: input.to,
    subject: input.subject,
    text: input.text ?? undefined,
    html: input.html ?? undefined,
    scheduledAt: input.scheduledAt ?? undefined,
  };
}

function mapSendError(error: unknown, mailboxId: number | null): ApiError {
  if (error instanceof ApiError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("发件人地址为空")) {
    return new ApiError("VALIDATION_ERROR", "发件人地址不能为空", 400);
  }
  if (message.includes("未找到域名对应的发件 API Key")) {
    return new ApiError("PROVIDER_NOT_CONFIGURED", "发件渠道未配置或未找到该域名对应的发件 API Key", 503);
  }
  console.error("send_email_failed", { mailboxId, message });
  return new ApiError("INTERNAL_ERROR", "邮件发送失败", 500);
}

function insertInput(
  session: UserSession,
  input: SendInput,
  mailboxId: number | null,
  provider: ProviderName,
  providerMessageId: string | null,
  createdAt: number,
) {
  const status: SentStatus = input.scheduledAt !== null ? "queued" : "delivered";
  return {
    userId: session.userId,
    mailboxId,
    provider,
    providerMessageId,
    fromName: input.fromName,
    fromAddr: input.from,
    toAddrs: input.to.join(", "),
    subject: input.subject,
    preview: buildSentPreview(input.text, input.html),
    html: input.html,
    text: input.text,
    status,
    scheduledAt: input.scheduledAt,
    createdAt,
  };
}

export async function sendSingleEmail(
  db: D1Database,
  env: SendEnv,
  session: SessionContext,
  input: SendInput,
  fetchImpl?: FetchImpl,
): Promise<{ sent: SentDetail; providerMessageId: string | null }> {
  const user = requireSendPermission(session);
  const mailboxId = await resolveSenderMailbox(db, user, input.from);
  const quotaConsumed = await consumeSendQuota(db, user, 1);
  let result: AutoSendResult;
  try {
    result = await sendEmailAuto(
      providerKeysFromEnv(env),
      toProviderPayload(input),
      fetchImpl,
      providerBasesFromEnv(env),
    );
  } catch (error) {
    if (quotaConsumed) await refundSendQuota(db, user.userId, 1);
    throw mapSendError(error, mailboxId);
  }
  const sent = await insertSentEmail(
    db,
    insertInput(user, input, mailboxId, result.provider, result.id, Date.now()),
  );
  console.warn("send_email_succeeded", { sentId: sent.id, mailboxId, provider: sent.provider, status: sent.status });
  return { sent, providerMessageId: result.id };
}

export async function sendBatchEmails(
  db: D1Database,
  env: SendEnv,
  session: SessionContext,
  inputs: readonly SendInput[],
  fetchImpl?: FetchImpl,
): Promise<{ results: BatchSendResultItem[] }> {
  const user = requireSendPermission(session);
  const mailboxIds: Array<number | null> = [];
  for (const input of inputs) {
    mailboxIds.push(await resolveSenderMailbox(db, user, input.from));
  }
  const quotaConsumed = await consumeSendQuota(db, user, inputs.length);
  const outcomes = await sendBatchAuto(
    providerKeysFromEnv(env),
    inputs.map(toProviderPayload),
    fetchImpl,
    providerBasesFromEnv(env),
  );
  const results: BatchSendResultItem[] = [];
  const now = Date.now();
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    const mailboxId = mailboxIds[index] ?? null;
    const outcome = outcomes[index];
    if (!outcome.ok) {
      console.error("send_email_failed", { mailboxId, message: outcome.error, batch: true });
      results.push({ index, success: false, error: outcome.error });
      continue;
    }
    const sent = await insertSentEmail(
      db,
      insertInput(user, input, mailboxId, outcome.provider, outcome.id, now),
    );
    console.warn("send_email_succeeded", {
      sentId: sent.id,
      mailboxId,
      provider: sent.provider,
      status: sent.status,
      batch: true,
    });
    results.push({ index, success: true, sent, providerMessageId: outcome.id });
  }
  const failedCount = results.filter((entry) => !entry.success).length;
  if (quotaConsumed && failedCount > 0) await refundSendQuota(db, user.userId, failedCount);
  return { results };
}

function requireResendMessageId(row: SentRow): string {
  if (row.provider !== "resend") {
    const label = row.provider === "sendflare" ? "SendFlare" : "Cyberpersons";
    throw new ApiError("UNSUPPORTED_PROVIDER", `${label} 渠道暂不支持此操作`, 400);
  }
  if (row.provider_message_id === null || row.provider_message_id === "") {
    throw new ApiError("NOT_FOUND", "发件记录缺少渠道消息 ID", 404);
  }
  return row.provider_message_id;
}

function requireResendKey(env: SendEnv, fromAddr: string): string {
  const apiKey = selectKeyForDomain(fromAddr, env.RESEND_API_KEY ?? "");
  if (apiKey === "") {
    throw new ApiError("PROVIDER_NOT_CONFIGURED", "未找到发件域名对应的 Resend API Key", 503);
  }
  return apiKey;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function getResendSentStatus(
  db: D1Database,
  env: SendEnv,
  session: SessionContext,
  sentId: number,
  fetchImpl?: FetchImpl,
): Promise<{ sent: SentDetail; providerResponse: Record<string, unknown> }> {
  const row = await loadAccessibleSent(db, session, sentId);
  const messageId = requireResendMessageId(row);
  const apiKey = requireResendKey(env, row.from_addr);
  try {
    const providerResponse = await resendProvider.getEmailFromResend(
      apiKey,
      messageId,
      fetchImpl,
      env.RESEND_API_BASE_URL,
    );
    return { sent: mapSentDetail(row), providerResponse };
  } catch (error) {
    console.error("resend_get_failed", { sentId, message: errorMessage(error) });
    throw new ApiError("INTERNAL_ERROR", "查询发件状态失败", 500);
  }
}

export async function rescheduleResendSent(
  db: D1Database,
  env: SendEnv,
  session: SessionContext,
  sentId: number,
  scheduledAt: number,
  fetchImpl?: FetchImpl,
): Promise<{ sent: SentDetail }> {
  const row = await loadAccessibleSent(db, session, sentId);
  const messageId = requireResendMessageId(row);
  const apiKey = requireResendKey(env, row.from_addr);
  try {
    await resendProvider.updateEmailInResend(
      apiKey,
      { id: messageId, scheduledAt },
      fetchImpl,
      env.RESEND_API_BASE_URL,
    );
  } catch (error) {
    console.error("resend_update_failed", { sentId, message: errorMessage(error) });
    throw new ApiError("INTERNAL_ERROR", "修改发件计划失败", 500);
  }
  const sent = await updateSentRecord(db, row.id, { scheduledAt, status: "queued" });
  return { sent };
}

export async function cancelResendSent(
  db: D1Database,
  env: SendEnv,
  session: SessionContext,
  sentId: number,
  fetchImpl?: FetchImpl,
): Promise<{ sent: SentDetail }> {
  const row = await loadAccessibleSent(db, session, sentId);
  const messageId = requireResendMessageId(row);
  const apiKey = requireResendKey(env, row.from_addr);
  try {
    await resendProvider.cancelEmailInResend(apiKey, messageId, fetchImpl, env.RESEND_API_BASE_URL);
  } catch (error) {
    console.error("resend_cancel_failed", { sentId, message: errorMessage(error) });
    throw new ApiError("INTERNAL_ERROR", "取消发件失败", 500);
  }
  const sent = await updateSentRecord(db, row.id, { status: "canceled" });
  return { sent };
}
