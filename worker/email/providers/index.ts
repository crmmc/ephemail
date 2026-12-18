/**
 * 发件渠道统一入口：
 * - resolveProvider：按发件人域名与 keys 路由渠道（语义见 shared.ts）。
 * - sendEmailAuto：单封自动分发。
 * - sendBatchAuto：批量按 (provider, apiKey) 分组发送，返回与入参顺序对齐的逐项结果。
 */

import * as resendProvider from "./resend.ts";
import * as sendflareProvider from "./sendflare.ts";
import * as cyberpersonsProvider from "./cyberpersons.ts";
import {
  resolveProvider,
  type ProviderKeys,
  type ProviderName,
  type ResolvedProvider,
  type SendPayloadInput,
} from "./shared.ts";

export { resolveProvider };
export { resendProvider as resend, sendflareProvider as sendflare, cyberpersonsProvider as cyberpersons };
export type { ProviderKeys, ProviderName, ResolvedProvider, SendPayloadInput };

export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export interface ProviderBases {
  resendBaseUrl?: string;
  sendflareBaseUrl?: string;
  cyberpersonsBaseUrl?: string;
}

export interface AutoSendResult {
  provider: ProviderName;
  id: string | null;
  raw: unknown;
}

export type AutoSendOutcome =
  | { ok: true; provider: ProviderName; id: string | null; raw: unknown }
  | { ok: false; error: string };

interface ResolvedBatchItem {
  index: number;
  payload: SendPayloadInput;
}

interface BatchGroup {
  provider: ProviderName;
  apiKey: string;
  items: ResolvedBatchItem[];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function sendEmailAuto(
  keys: ProviderKeys,
  payload: SendPayloadInput,
  fetchImpl?: FetchImpl,
  bases: ProviderBases = {},
): Promise<AutoSendResult> {
  const { provider, apiKey } = resolveProvider(payload.from, keys);
  if (provider === "sendflare") {
    const result = await sendflareProvider.sendEmailWithSendflare(
      apiKey,
      payload,
      fetchImpl,
      bases.sendflareBaseUrl,
    );
    return { provider, id: result.id, raw: result.raw };
  }
  if (provider === "cyberpersons") {
    const result = await cyberpersonsProvider.sendEmailWithCyberpersons(
      apiKey,
      payload,
      fetchImpl,
      bases.cyberpersonsBaseUrl,
    );
    return { provider, id: result.id, raw: result.raw };
  }
  const result = await resendProvider.sendEmailWithResend(apiKey, payload, fetchImpl, bases.resendBaseUrl);
  return { provider, id: result.id, raw: result.raw };
}

export async function sendBatchAuto(
  keys: ProviderKeys,
  payloads: readonly SendPayloadInput[],
  fetchImpl?: FetchImpl,
  bases: ProviderBases = {},
): Promise<AutoSendOutcome[]> {
  const outcomes: Array<AutoSendOutcome | undefined> = Array.from({ length: payloads.length }, () => undefined);
  const groups = new Map<string, BatchGroup>();

  payloads.forEach((payload, index) => {
    let resolved: ResolvedProvider;
    try {
      resolved = resolveProvider(payload.from, keys);
    } catch (error) {
      outcomes[index] = { ok: false, error: errorMessage(error) };
      return;
    }
    const groupKey = `${resolved.provider}::${resolved.apiKey}`;
    const item: ResolvedBatchItem = { index, payload };
    const group = groups.get(groupKey);
    if (group === undefined) {
      groups.set(groupKey, { provider: resolved.provider, apiKey: resolved.apiKey, items: [item] });
      return;
    }
    group.items.push(item);
  });

  await Promise.all(
    [...groups.values()].map(async (group) => {
      if (group.provider === "resend") {
        try {
          const results = await resendProvider.sendBatchWithResend(
            group.apiKey,
            group.items.map((item) => item.payload),
            fetchImpl,
            bases.resendBaseUrl,
          );
          group.items.forEach((item, position) => {
            const result = results[position] ?? { id: null, raw: {} };
            outcomes[item.index] = { ok: true, provider: "resend", id: result.id, raw: result.raw };
          });
        } catch (error) {
          const message = errorMessage(error);
          for (const item of group.items) outcomes[item.index] = { ok: false, error: message };
        }
        return;
      }
      await Promise.all(
        group.items.map(async (item) => {
          try {
            const result =
              group.provider === "sendflare"
                ? await sendflareProvider.sendEmailWithSendflare(
                    group.apiKey,
                    item.payload,
                    fetchImpl,
                    bases.sendflareBaseUrl,
                  )
                : await cyberpersonsProvider.sendEmailWithCyberpersons(
                    group.apiKey,
                    item.payload,
                    fetchImpl,
                    bases.cyberpersonsBaseUrl,
                  );
            outcomes[item.index] = { ok: true, provider: group.provider, id: result.id, raw: result.raw };
          } catch (error) {
            outcomes[item.index] = { ok: false, error: errorMessage(error) };
          }
        }),
      );
    }),
  );

  return payloads.map((_, index) => outcomes[index] ?? { ok: false, error: "发送结果缺失" });
}
