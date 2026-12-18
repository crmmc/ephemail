/**
 * FORWARD_RULES 解析与前缀匹配。
 * 支持 JSON 数组 [{"prefix":"vip","email":"..."}] 与 prefix=email,... 两种写法；
 * 非通配前缀按规则顺序 startsWith 匹配，`*` 为兜底。
 */

export interface ForwardRule {
  prefix: string;
  email: string;
}

export function parseForwardRules(rulesRaw: string | null | undefined): ForwardRule[] {
  if (rulesRaw === undefined || rulesRaw === null) return [];
  const trimmed = String(rulesRaw).trim();
  if (trimmed === "" || trimmed === "[]") return [];
  const lowered = trimmed.toLowerCase();
  if (lowered === "disabled" || lowered === "none") return [];

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return normalizeRules(parsed);
  } catch {
    // 非 JSON → 按 kv 语法解析
  }

  const rules: unknown[] = [];
  for (const pair of trimmed.split(",")) {
    const [prefixPart = "", emailPart = ""] = pair.split("=");
    const prefix = prefixPart.trim();
    const email = emailPart.trim();
    if (!prefix || !email) continue;
    rules.push({ prefix, email });
  }
  return normalizeRules(rules);
}

function normalizeRules(items: readonly unknown[]): ForwardRule[] {
  const rules: ForwardRule[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const prefix = typeof record.prefix === "string" ? record.prefix.toLowerCase() : "";
    const email = typeof record.email === "string" ? record.email.trim() : "";
    if (!prefix || !email) continue;
    rules.push({ prefix, email });
  }
  return rules;
}

export function resolveForwardTarget(
  localPart: string | null | undefined,
  rules: readonly ForwardRule[],
): string | null {
  const normalizedLocalPart = String(localPart ?? "").toLowerCase();
  for (const rule of rules) {
    if (rule.prefix === "*") continue;
    if (normalizedLocalPart.startsWith(rule.prefix)) return rule.email;
  }
  const wildcard = rules.find((rule) => rule.prefix === "*");
  return wildcard ? wildcard.email : null;
}
