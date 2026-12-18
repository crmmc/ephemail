import { parseForwardRules, resolveForwardTarget } from "../lib/forward-rules.ts";

export interface ForwardableInboundMessage {
  forward(rcptTo: string, headers?: Headers): Promise<unknown>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 邮箱级 forward_to 优先；未配置时按 FORWARD_RULES 前缀匹配，`*` 兜底。 */
export function resolveInboundForwardTarget(
  mailboxForwardTo: string | null | undefined,
  localPart: string,
  forwardRulesRaw: string | null | undefined,
): string | null {
  const configured = (mailboxForwardTo ?? "").trim();
  if (configured !== "") return configured;
  const rules = parseForwardRules(forwardRulesRaw);
  if (rules.length === 0) return null;
  return resolveForwardTarget(localPart, rules);
}

/** 转发失败只记录日志并返回 false，不向收信主流程抛出。 */
export async function forwardInboundEmail(
  message: ForwardableInboundMessage,
  mailboxId: number,
  target: string,
): Promise<boolean> {
  try {
    await message.forward(target);
    return true;
  } catch (error) {
    console.warn("forward_failed", { mailboxId, message: errorMessage(error) });
    return false;
  }
}
