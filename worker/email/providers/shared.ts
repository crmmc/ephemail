/**
 * 发件渠道共享工具：
 * - 三格式配置解析（单密钥 / domain=key,... / JSON）
 * - 按发件人域名挑选 API Key 与列出已配置域名
 * - 发件 payload 标准化（fromName 拼接、to/cc/bcc 数组化、reply_to/scheduled_at 透传）
 * - resolveProvider 渠道选择顺序
 */

export type ProviderName = "resend" | "sendflare" | "cyberpersons";

export type ProviderConfig = Record<string, string>;

export interface ProviderKeys {
  resendApiKey?: string;
  sendflareApiKey?: string;
  cyberpersonsApiKey?: string;
}

export interface ResolvedProvider {
  provider: ProviderName;
  apiKey: string;
}

export interface SendPayloadInput {
  from?: string;
  fromName?: string;
  to?: string | string[];
  subject?: string;
  html?: string;
  text?: string;
  cc?: string | string[];
  bcc?: string | string[];
  replyTo?: string | string[];
  headers?: Record<string, string>;
  attachments?: unknown[];
  scheduledAt?: number;
}

export interface NormalizedSendPayload {
  from?: string;
  to: string[];
  subject?: string;
  html?: string;
  text?: string;
  cc?: string[];
  bcc?: string[];
  reply_to?: string | string[];
  headers?: Record<string, string>;
  attachments?: unknown[];
  scheduled_at?: number;
}

/**
 * 解析渠道 Base URL 覆盖：为空（含纯空白）时回退默认地址，否则去掉末尾 `/`。
 */
export function resolveProviderBaseUrl(override: string | undefined, fallback: string): string {
  const trimmed = (override ?? "").trim();
  if (trimmed === "") return fallback;
  return trimmed.replace(/\/+$/, "");
}

function parseJsonObject(token: string): Record<string, unknown> | null {
  const trimmed = token.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 不是 JSON 对象
  }
  return null;
}

function isKeyedConfigToken(token: string): boolean {
  return token.includes("=") || parseJsonObject(token) !== null;
}

/**
 * 解析渠道配置：JSON 对象 / 键值对 / 单密钥（单密钥模式下返回空对象，由调用方判定）。
 */
export function parseProviderConfig(token: string | null | undefined): ProviderConfig {
  const config: ProviderConfig = {};
  if (!token) return config;

  const jsonConfig = parseJsonObject(token);
  if (jsonConfig) {
    for (const [domain, apiKey] of Object.entries(jsonConfig)) {
      if (typeof apiKey === "string") config[domain.trim().toLowerCase()] = apiKey;
    }
    return config;
  }

  for (const pair of String(token).split(",")) {
    const [domainPart = "", apiKeyPart = ""] = pair.split("=");
    const domain = domainPart.trim();
    const apiKey = apiKeyPart.trim();
    if (domain && apiKey) config[domain.toLowerCase()] = apiKey;
  }

  return config;
}

/**
 * 根据发件人邮箱域名选择 API Key。单密钥模式（字符串且不含 `=`）直接返回原值。
 */
export function selectKeyForDomain(
  fromEmail: string | null | undefined,
  providerConfig: string | ProviderConfig | null | undefined,
): string {
  if (!fromEmail || !providerConfig) return "";

  if (typeof providerConfig === "string" && !isKeyedConfigToken(providerConfig)) {
    return providerConfig;
  }

  const config = typeof providerConfig === "object" ? providerConfig : parseProviderConfig(providerConfig);
  const match = String(fromEmail).match(/@([^>]+)/);
  if (!match || !match[1]) return "";

  const domain = match[1].toLowerCase().trim();
  return config[domain] ?? "";
}

/**
 * 列出渠道配置中声明的发信域名；单密钥模式无法推断域名，返回空数组。
 */
export function getConfiguredDomains(
  providerConfig: string | ProviderConfig | null | undefined,
): string[] {
  if (!providerConfig) return [];
  if (typeof providerConfig === "string" && !isKeyedConfigToken(providerConfig)) return [];

  const config = typeof providerConfig === "object" ? providerConfig : parseProviderConfig(providerConfig);
  return Object.keys(config);
}

/**
 * 标准化发件请求体：fromName 拼成 `Name <addr>`，to/cc/bcc 数组化，
 * replyTo / headers / attachments / scheduledAt 透传为 Resend 风格字段名。
 */
export function normalizeSendPayload(payload: SendPayloadInput = {}): NormalizedSendPayload {
  const { from, fromName, to, subject, html, text, cc, bcc, replyTo, headers, attachments, scheduledAt } =
    payload;

  const body: NormalizedSendPayload = {
    from,
    to: Array.isArray(to) ? to : to ? [to] : [],
    subject,
    html,
    text,
  };

  if (typeof fromName === "string" && from) {
    const displayName = fromName.trim();
    if (displayName) body.from = `${displayName} <${from}>`;
  }
  if (cc) body.cc = Array.isArray(cc) ? cc : [cc];
  if (bcc) body.bcc = Array.isArray(bcc) ? bcc : [bcc];
  if (replyTo) body.reply_to = replyTo;
  if (headers && typeof headers === "object") body.headers = headers;
  if (attachments && Array.isArray(attachments)) body.attachments = attachments;
  if (scheduledAt) body.scheduled_at = scheduledAt;

  return body;
}

function isSingleKeyToken(token: string | undefined): token is string {
  return typeof token === "string" && token.length > 0 && !isKeyedConfigToken(token);
}

/**
 * 按发件人域名解析渠道：
 * 键值对/JSON 命中顺序 SendFlare → Resend → Cyberpersons，
 * 再按 SendFlare → Resend → Cyberpersons 单密钥兜底；都不命中则抛错。
 */
export function resolveProvider(
  fromEmail: string | null | undefined,
  { resendApiKey = "", sendflareApiKey = "", cyberpersonsApiKey = "" }: ProviderKeys = {},
): ResolvedProvider {
  if (!fromEmail) {
    throw new Error("发件人地址为空");
  }

  if (sendflareApiKey && !isSingleKeyToken(sendflareApiKey)) {
    const key = selectKeyForDomain(fromEmail, sendflareApiKey);
    if (key) return { provider: "sendflare", apiKey: key };
  }
  if (resendApiKey && !isSingleKeyToken(resendApiKey)) {
    const key = selectKeyForDomain(fromEmail, resendApiKey);
    if (key) return { provider: "resend", apiKey: key };
  }
  if (cyberpersonsApiKey && !isSingleKeyToken(cyberpersonsApiKey)) {
    const key = selectKeyForDomain(fromEmail, cyberpersonsApiKey);
    if (key) return { provider: "cyberpersons", apiKey: key };
  }

  if (sendflareApiKey && isSingleKeyToken(sendflareApiKey)) {
    return { provider: "sendflare", apiKey: sendflareApiKey };
  }
  if (resendApiKey && isSingleKeyToken(resendApiKey)) {
    return { provider: "resend", apiKey: resendApiKey };
  }
  if (cyberpersonsApiKey && isSingleKeyToken(cyberpersonsApiKey)) {
    return { provider: "cyberpersons", apiKey: cyberpersonsApiKey };
  }

  const domain = (String(fromEmail).match(/@([^>]+)/)?.[1] || fromEmail).toLowerCase().trim();
  throw new Error(`未找到域名对应的发件 API Key: ${domain}`);
}
