export const MAX_PASTED_ADDRESSES = 50;

const EMAIL_PATTERN =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_PART_LENGTH = 64;
const TOKEN_SEPARATOR = /[\s,，]+/;

export interface PastedAddressItem {
  raw: string;
  address: string;
  valid: boolean;
  reason: string;
}

export interface PastedAddressesResult {
  /** 去重后的全部输入项（含无效项）。 */
  items: PastedAddressItem[];
  /** 校验通过、可提交的地址（已去重、小写）。 */
  addresses: string[];
  /** 校验失败的输入项。 */
  invalid: PastedAddressItem[];
  /** 输入中重复出现的次数。 */
  duplicates: number;
  /** 去重后的地址总数。 */
  total: number;
  /** 是否超过单次上限。 */
  exceeded: boolean;
  /** 需要阻止提交时的提示信息。 */
  error: string;
}

export function isValidEmailAddress(value: string): boolean {
  if (value.length === 0 || value.length > MAX_EMAIL_LENGTH) return false;
  if (!EMAIL_PATTERN.test(value)) return false;
  const atIndex = value.lastIndexOf("@");
  return atIndex > 0 && atIndex <= MAX_LOCAL_PART_LENGTH;
}

export function splitAddressTokens(text: string): string[] {
  return text
    .split(TOKEN_SEPARATOR)
    .map((token) => token.trim())
    .filter((token) => token !== "");
}

function validateItem(raw: string, domains: ReadonlySet<string>): PastedAddressItem {
  const address = raw.toLowerCase();
  if (!isValidEmailAddress(address)) {
    return { raw, address, valid: false, reason: "邮箱地址格式不正确" };
  }
  const atIndex = address.lastIndexOf("@");
  // 本地部分的 . + - 会被后端别名归一化吃掉，寄给它的信不会落到这个邮箱。
  if (/[.+-]/.test(address.slice(0, atIndex))) {
    return { raw, address, valid: false, reason: "邮箱地址不能包含 . + -" };
  }
  const domain = address.slice(atIndex + 1);
  if (!domains.has(domain)) {
    return { raw, address, valid: false, reason: "邮箱域名不在允许列表中" };
  }
  return { raw, address, valid: true, reason: "" };
}

export function parsePastedAddresses(
  text: string,
  options: { domains: readonly string[]; max?: number },
): PastedAddressesResult {
  const max = options.max ?? MAX_PASTED_ADDRESSES;
  const domains = new Set(
    options.domains.map((domain) => domain.trim().toLowerCase()).filter((domain) => domain !== ""),
  );
  const items: PastedAddressItem[] = [];
  const seen = new Set<string>();
  let duplicates = 0;

  for (const raw of splitAddressTokens(text)) {
    const key = raw.toLowerCase();
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    items.push(validateItem(raw, domains));
  }

  if (items.length > max) {
    return {
      items: [],
      addresses: [],
      invalid: [],
      duplicates,
      total: items.length,
      exceeded: true,
      error: `单次最多 ${max} 个邮箱地址，当前共 ${items.length} 个`,
    };
  }

  const invalid = items.filter((item) => !item.valid);
  const addresses = items.filter((item) => item.valid).map((item) => item.address);
  return { items, addresses, invalid, duplicates, total: items.length, exceeded: false, error: "" };
}

/** 合并已创建、已加载与粘贴的地址集合，供候选生成避开已有地址。 */
export function mergeKnownAddresses(
  ...sources: ReadonlyArray<Iterable<string> | null | undefined>
): Set<string> {
  const known = new Set<string>();
  for (const source of sources) {
    if (source === null || source === undefined) continue;
    for (const address of source) {
      const normalized = address.trim().toLowerCase();
      if (normalized !== "") known.add(normalized);
    }
  }
  return known;
}
