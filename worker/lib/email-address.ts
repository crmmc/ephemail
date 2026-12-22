/**
 * 邮箱地址工具：纯地址提取、别名归一化与 MAIL_DOMAIN 解析。
 */

/**
 * 从 "Name <user@example.com>" / "<user@example.com>" / "user@example.com extra"
 * 这类地址头中提取纯邮箱地址。
 */
export function extractEmail(raw: string | null | undefined): string {
  const trimmed = String(raw ?? "").trim();
  const match = trimmed.match(/<([^<>]+)>/);
  if (match) return match[1].trim();
  return trimmed.split(/\s/)[0] ?? trimmed;
}

/**
 * 别名归一化：本地部分的 `.`、`+`、`-` 都视为分隔符，
 * 取最后一个分隔符之后的本地部分作为真实邮箱本地部分。
 * 分隔符位于首位、末尾无内容或没有分隔符时保持原地址。
 */
export function normalizeEmailAlias(email: string | null | undefined): string {
  const normalized = String(email ?? "").trim().toLowerCase();
  if (!normalized) return "";

  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0) return normalized;

  const localPart = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  const lastSeparatorIndex = Math.max(
    localPart.lastIndexOf("."),
    localPart.lastIndexOf("+"),
    localPart.lastIndexOf("-"),
  );
  if (lastSeparatorIndex <= 0) return normalized;

  const realLocalPart = localPart.slice(lastSeparatorIndex + 1);
  if (!realLocalPart) return normalized;

  return `${realLocalPart}@${domain}`;
}

/**
 * 解析 MAIL_DOMAIN：逗号或空白分隔，trim + 小写 + 去重。
 */
export function parseMailDomains(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const domains: string[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const domain = part.trim().toLowerCase();
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    domains.push(domain);
  }
  return domains;
}

/**
 * 取邮箱地址的域名部分（小写）；格式无效时返回空字符串。
 */
export function getEmailDomain(email: string | null | undefined): string {
  const normalized = String(email ?? "").trim().toLowerCase();
  const atIndex = normalized.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === normalized.length - 1) return "";
  return normalized.slice(atIndex + 1);
}
