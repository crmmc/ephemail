import type { AutoSendOutcome } from "../email/providers/index.ts";
import type { ProviderName } from "../email/providers/shared.ts";
import type { UserSession } from "../types.ts";
import type { SendInput } from "./send-input.ts";
import {
  buildSentPreview,
  insertSentEmail,
  type InsertSentInput,
  type SentDetail,
  type SentStatus,
} from "./sent.ts";

export interface BatchSendResultItem {
  index: number;
  success: boolean;
  sent?: SentDetail;
  providerMessageId?: string | null;
  error?: string;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 组装一条发件记录的入库参数。单发与批量共用。 */
export function insertInput(
  session: UserSession,
  input: SendInput,
  mailboxId: number | null,
  provider: ProviderName,
  providerMessageId: string | null,
  createdAt: number,
): InsertSentInput {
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

/** 按渠道结果逐封写库。渠道未受理的封记为失败；已受理但写库失败的封记为成功并说明没有记录。 */
export async function persistBatchSent(
  db: D1Database,
  user: UserSession,
  inputs: readonly SendInput[],
  mailboxIds: Array<number | null>,
  outcomes: readonly AutoSendOutcome[],
  now: number,
): Promise<BatchSendResultItem[]> {
  const results: BatchSendResultItem[] = [];
  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    const mailboxId = mailboxIds[index] ?? null;
    const outcome = outcomes[index];
    if (!outcome.ok) {
      console.error("send_email_failed", { mailboxId, message: outcome.error, batch: true });
      results.push({ index, success: false, error: outcome.error });
      continue;
    }
    let sent: SentDetail;
    try {
      sent = await insertSentEmail(db, insertInput(user, input, mailboxId, outcome.provider, outcome.id, now));
    } catch (error) {
      // 邮件已经发出：退款会让重发免费，记为失败会让人以为没发出去而重发；所以记为成功，只是没有发件记录。
      console.error("send_email_failed", { mailboxId, stage: "persist", batch: true, message: errorMessage(error) });
      results.push({ index, success: true, providerMessageId: outcome.id, error: "邮件已发出，但发件记录写入失败" });
      continue;
    }
    console.warn("send_email_succeeded", { sentId: sent.id, mailboxId, provider: sent.provider, status: sent.status, batch: true });
    results.push({ index, success: true, sent, providerMessageId: outcome.id });
  }
  return results;
}
