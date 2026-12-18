import type { EmailSummary, ListItem, SentSummary } from "../types.ts";
import { formatRelativeTime } from "./format.ts";
import { extractCode } from "./verificationCode.ts";

export function inboxListItem(email: EmailSummary): ListItem {
  return {
    id: email.id,
    title: email.senderName ?? email.sender,
    subject: email.subject,
    code: email.code ?? (extractCode(email.preview) || undefined),
    preview: email.preview,
    time: formatRelativeTime(email.receivedAt),
    isRead: email.isRead,
  };
}

export function sentListItem(email: SentSummary): ListItem {
  return {
    id: email.id,
    title: email.to,
    subject: email.subject,
    preview: email.preview || "HTML 邮件",
    time: formatRelativeTime(email.createdAt),
    isRead: true,
  };
}

export function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}
