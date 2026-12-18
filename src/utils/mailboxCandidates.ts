export type CandidateMode = "random" | "name" | "custom";

export const MIN_LOCAL_LENGTH = 6;
export const MAX_LOCAL_LENGTH = 20;
export const MAX_CANDIDATES = 50;

const CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
const NAMES = ["mika", "alex.chen", "sunny.lin", "kaede", "river.zhou", "momo", "luna.wang", "taro"];
const LOCAL_PATTERN = /^[a-z0-9._-]{1,64}$/;

function pick(list: string, rng: () => number): string {
  const index = Math.min(list.length - 1, Math.floor(rng() * list.length));
  return list.charAt(index);
}

export function generateLocal(length = 8, rng: () => number = Math.random): string {
  const size = Math.max(0, Math.floor(length));
  let out = "";
  for (let i = 0; i < size; i += 1) out += pick(CHARS, rng);
  return out;
}

export function randomPersonName(rng: () => number = Math.random): string {
  const name = NAMES[Math.min(NAMES.length - 1, Math.floor(rng() * NAMES.length))];
  return `${name}.${generateLocal(3, rng)}`;
}

export interface GenerateCandidatesParams {
  domain: string;
  mode: CandidateMode;
  length: number;
  count: number;
  customLocal: string;
  existing: ReadonlySet<string>;
  rng?: () => number;
}

export interface GeneratedCandidates {
  list: string[];
  error: string;
}

export function generateCandidates(params: GenerateCandidatesParams): GeneratedCandidates {
  const { mode, existing } = params;
  const rng = params.rng ?? Math.random;
  const domain = params.domain.trim().toLowerCase();
  if (domain === "") return { list: [], error: "请选择邮箱域名" };

  if (mode === "custom") {
    const local = params.customLocal.trim().toLowerCase();
    if (!local) return { list: [], error: "" };
    if (!LOCAL_PATTERN.test(local)) {
      return { list: [], error: "用户名仅支持字母、数字、. _ -" };
    }
    const address = `${local}@${domain}`;
    if (existing.has(address)) return { list: [], error: "该邮箱已存在，请更换用户名" };
    return { list: [address], error: "" };
  }

  const length = Math.min(MAX_LOCAL_LENGTH, Math.max(MIN_LOCAL_LENGTH, Math.floor(params.length)));
  const count = Math.min(MAX_CANDIDATES, Math.max(1, Math.floor(params.count)));
  const list: string[] = [];
  let guard = 0;
  while (list.length < count && guard < count * 8) {
    guard += 1;
    const local = mode === "name" ? randomPersonName(rng) : generateLocal(length, rng);
    const address = `${local}@${domain}`;
    if (existing.has(address) || list.includes(address)) continue;
    list.push(address);
  }
  return { list, error: "" };
}
