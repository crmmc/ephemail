export type Clock = () => number;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

const WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_BAN_BASE_MS = 30_000;
const LOGIN_BAN_MAX_MS = 600_000;
const LOGIN_PRUNE_THRESHOLD = 1024;
const LOGIN_STALE_MS = WINDOW_MS * 10;

interface LoginEntry {
  attempts: number[];
  banUntil: number;
  banCount: number;
  lastSeenAt: number;
}

function blocked(retryAfterMs: number): RateLimitResult {
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
}

export class LoginRateLimiter {
  private readonly now: Clock;
  private readonly entries = new Map<string, LoginEntry>();

  constructor(now: Clock = Date.now) {
    this.now = now;
  }

  consume(ip: string): RateLimitResult {
    const now = this.now();
    this.prune(now);
    let entry = this.entries.get(ip);
    if (entry === undefined) {
      entry = { attempts: [], banUntil: 0, banCount: 0, lastSeenAt: now };
      this.entries.set(ip, entry);
    }
    entry.lastSeenAt = now;

    if (now < entry.banUntil) {
      return blocked(entry.banUntil - now);
    }

    entry.attempts = entry.attempts.filter((timestamp) => now - timestamp < WINDOW_MS);

    // 封禁结束满一个窗口仍未再违规时，重置退避等级。
    if (entry.banCount > 0 && now - entry.banUntil >= WINDOW_MS) {
      entry.banCount = 0;
    }

    if (entry.attempts.length >= LOGIN_MAX_ATTEMPTS) {
      entry.banCount += 1;
      const banMs = Math.min(LOGIN_BAN_BASE_MS * 2 ** Math.min(entry.banCount - 1, 10), LOGIN_BAN_MAX_MS);
      entry.banUntil = now + banMs;
      entry.attempts = [];
      return blocked(banMs);
    }

    entry.attempts.push(now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(now: number): void {
    if (this.entries.size < LOGIN_PRUNE_THRESHOLD) return;
    for (const [ip, entry] of this.entries) {
      if (now - entry.lastSeenAt > LOGIN_STALE_MS && now >= entry.banUntil) {
        this.entries.delete(ip);
      }
    }
  }
}

const FIXED_WINDOW_PRUNE_THRESHOLD = 1024;

interface FixedWindowEntry {
  windowStart: number;
  count: number;
}

export class FixedWindowRateLimiter {
  private readonly now: Clock;
  private readonly entries = new Map<string, FixedWindowEntry>();

  constructor(now: Clock = Date.now) {
    this.now = now;
  }

  consume(key: string, limit: number): RateLimitResult {
    const now = this.now();
    this.prune(now);
    let entry = this.entries.get(key);
    if (entry === undefined || now - entry.windowStart >= WINDOW_MS) {
      entry = { windowStart: now, count: 0 };
      this.entries.set(key, entry);
    }
    if (entry.count >= limit) {
      return blocked(entry.windowStart + WINDOW_MS - now);
    }
    entry.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  // 键（用户 id、会话主体）数量没有上限，只清理窗口已结束的条目，避免 Map 只增不删。
  private prune(now: number): void {
    if (this.entries.size < FIXED_WINDOW_PRUNE_THRESHOLD) return;
    for (const [key, entry] of this.entries) {
      if (now - entry.windowStart >= WINDOW_MS) this.entries.delete(key);
    }
  }
}

export function getClientIp(headers: Headers): string {
  const direct = headers.get("cf-connecting-ip");
  if (typeof direct === "string") {
    const trimmed = direct.trim();
    if (trimmed !== "") return trimmed;
  }
  const forwarded = headers.get("x-forwarded-for");
  if (typeof forwarded === "string") {
    const [firstItem] = forwarded.split(",");
    const first = firstItem.trim();
    if (first !== "") return first;
  }
  return "unknown";
}
