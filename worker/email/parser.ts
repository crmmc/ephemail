import PostalMime from "postal-mime";
import type { Address } from "postal-mime";
import { extractEmail } from "../lib/email-address.ts";
import { extractVerificationCode } from "../lib/verification-code.ts";

const PREVIEW_LENGTH = 120;
const FALLBACK_TEXT_LIMIT = 100_000;
const DEFAULT_SUBJECT = "(无主题)";

export interface InboundEmailMetadata {
  subject: string;
  sender: string;
  senderName: string | null;
  text: string;
  html: string;
  preview: string;
  verificationCode: string | null;
}

export interface InboundHeaderFallback {
  subject?: string | null;
  from?: string | null;
}

function firstMailbox(address: Address | undefined): { address: string; name: string } | null {
  if (address === undefined) return null;
  if (address.group !== undefined) {
    const member = address.group[0];
    return member === undefined ? null : { address: member.address, name: member.name };
  }
  return { address: address.address, name: address.name };
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildPreview(text: string, html: string): string {
  const trimmedText = text.trim();
  if (trimmedText !== "") return trimmedText.slice(0, PREVIEW_LENGTH);
  return stripHtml(html).slice(0, PREVIEW_LENGTH);
}

function normalizeSubject(candidates: ReadonlyArray<string | null | undefined>): string {
  for (const candidate of candidates) {
    const trimmed = (candidate ?? "").trim();
    if (trimmed !== "") return trimmed;
  }
  return DEFAULT_SUBJECT;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildMetadata(
  subject: string,
  sender: string,
  senderName: string | null,
  text: string,
  html: string,
): InboundEmailMetadata {
  const code = extractVerificationCode({ subject, text, html });
  return {
    subject,
    sender,
    senderName,
    text,
    html,
    preview: buildPreview(text, html),
    verificationCode: code === "" ? null : code,
  };
}

export function fallbackInboundMetadata(
  rawBytes: ArrayBuffer,
  fallback: InboundHeaderFallback = {},
): InboundEmailMetadata {
  const rawText = new TextDecoder().decode(rawBytes).slice(0, FALLBACK_TEXT_LIMIT);
  return buildMetadata(normalizeSubject([fallback.subject]), extractEmail(fallback.from), null, rawText, "");
}

export async function parseInboundEmail(
  rawBytes: ArrayBuffer,
  fallback: InboundHeaderFallback = {},
): Promise<InboundEmailMetadata> {
  try {
    const email = await PostalMime.parse(rawBytes);
    const from = firstMailbox(email.from);
    const sender =
      from !== null && from.address.trim() !== "" ? from.address.trim() : extractEmail(fallback.from);
    const senderName = from !== null && from.name.trim() !== "" ? from.name.trim() : null;
    return buildMetadata(
      normalizeSubject([email.subject, fallback.subject]),
      sender,
      senderName,
      email.text ?? "",
      email.html ?? "",
    );
  } catch (error) {
    console.warn("email_parse_failed", { message: errorMessage(error) });
    return fallbackInboundMetadata(rawBytes, fallback);
  }
}
