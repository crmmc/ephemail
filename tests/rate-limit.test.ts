import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FixedWindowRateLimiter,
  LoginRateLimiter,
  getClientIp,
  type RateLimitResult,
} from "../worker/lib/rate-limit.ts";

const NOW_MS = 1_700_000_000_000;

function createClock(startMs = NOW_MS): { now: () => number; advance: (ms: number) => void } {
  let current = startMs;
  return { now: () => current, advance: (ms: number) => { current += ms; } };
}

function expectAllowed(result: RateLimitResult): void {
  assert.deepEqual(result, { allowed: true, retryAfterSeconds: 0 });
}

function expectBlocked(result: RateLimitResult, seconds: number, label?: string): void {
  assert.deepEqual(result, { allowed: false, retryAfterSeconds: seconds }, label);
}

test("login rate limiter allows 10 attempts per window then bans with 30s backoff", () => {
  const clock = createClock();
  const limiter = new LoginRateLimiter(clock.now);
  const ip = "203.0.113.10";
  for (let attempt = 1; attempt <= 10; attempt += 1) expectAllowed(limiter.consume(ip));

  expectBlocked(limiter.consume(ip), 30);
  clock.advance(10_000);
  expectBlocked(limiter.consume(ip), 20);
  clock.advance(19_999);
  expectBlocked(limiter.consume(ip), 1);
  clock.advance(1);
  expectAllowed(limiter.consume(ip));
  expectAllowed(limiter.consume("198.51.100.7"));
});

test("login rate limiter escalates bans to 600s and resets after a quiet window", () => {
  const clock = createClock();
  const limiter = new LoginRateLimiter(clock.now);
  const ip = "192.0.2.1";
  for (let attempt = 0; attempt < 10; attempt += 1) expectAllowed(limiter.consume(ip));

  const expectedBans = [30, 60, 120, 240, 480, 600, 600];
  for (const [index, seconds] of expectedBans.entries()) {
    expectBlocked(limiter.consume(ip), seconds, `ban #${index + 1}`);
    clock.advance(seconds * 1000);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal(limiter.consume(ip).allowed, true, `attempt ${attempt} after ban #${index + 1}`);
    }
  }

  // 封禁结束满 60 秒且未违规则退避等级归零。
  const resetClock = createClock();
  const resetLimiter = new LoginRateLimiter(resetClock.now);
  for (let attempt = 0; attempt < 10; attempt += 1) resetLimiter.consume("192.0.2.9");
  expectBlocked(resetLimiter.consume("192.0.2.9"), 30);
  resetClock.advance(30_000 + 60_000);
  for (let attempt = 0; attempt < 10; attempt += 1) expectAllowed(resetLimiter.consume("192.0.2.9"));
  expectBlocked(resetLimiter.consume("192.0.2.9"), 30);

  // 滑动窗口：60 秒前的尝试不再计数。
  const windowClock = createClock();
  const windowLimiter = new LoginRateLimiter(windowClock.now);
  for (let attempt = 0; attempt < 10; attempt += 1) windowLimiter.consume("192.0.2.20");
  windowClock.advance(60_000);
  for (let attempt = 0; attempt < 10; attempt += 1) expectAllowed(windowLimiter.consume("192.0.2.20"));
  expectBlocked(windowLimiter.consume("192.0.2.20"), 30);
});

test("fixed window rate limiter enforces one 60s window per key", () => {
  const clock = createClock();
  const limiter = new FixedWindowRateLimiter(clock.now);
  for (let request = 1; request <= 120; request += 1) expectAllowed(limiter.consume("key-a", 120));
  expectBlocked(limiter.consume("key-a", 120), 60);
  expectAllowed(limiter.consume("key-b", 120));

  clock.advance(59_999);
  expectBlocked(limiter.consume("key-a", 120), 1);
  clock.advance(1);
  expectAllowed(limiter.consume("key-a", 120));

  for (let request = 1; request <= 2; request += 1) expectAllowed(limiter.consume("key-c", 2));
  expectBlocked(limiter.consume("key-c", 2), 60);
});

test("fixed window rate limiter drops expired entries once the table exceeds 1024 entries", () => {
  const clock = createClock();
  const limiter = new FixedWindowRateLimiter(clock.now);
  const entryCount = () => (limiter as unknown as { entries: Map<string, unknown> }).entries.size;

  for (let index = 0; index <= 1024; index += 1) expectAllowed(limiter.consume(`stale-${index}`, 1));
  assert.equal(entryCount(), 1025);

  // 窗口未结束时触发清理，不会误删仍在计数的条目。
  clock.advance(59_999);
  expectAllowed(limiter.consume("fresh-1", 2));
  assert.equal(entryCount(), 1026);
  expectBlocked(limiter.consume("stale-0", 1), 1);

  // 窗口结束后再触发清理：过期条目被删除，仍在窗口内的 fresh-1 保留且计数延续。
  clock.advance(1);
  expectAllowed(limiter.consume("fresh-2", 1));
  assert.equal(entryCount(), 2);
  expectAllowed(limiter.consume("fresh-1", 2));
  expectBlocked(limiter.consume("fresh-1", 2), 60);

  // 被清理的旧 key 再来时开新窗口。
  expectAllowed(limiter.consume("stale-0", 1));
  expectBlocked(limiter.consume("stale-0", 1), 60);
});

test("getClientIp prefers CF-Connecting-IP, then first X-Forwarded-For entry, then unknown", () => {
  assert.equal(getClientIp(new Headers({ "cf-connecting-ip": "203.0.113.5" })), "203.0.113.5");
  const headers = new Headers({ "cf-connecting-ip": " 203.0.113.5 ", "x-forwarded-for": "198.51.100.1" });
  assert.equal(getClientIp(headers), "203.0.113.5");
  assert.equal(getClientIp(new Headers({ "x-forwarded-for": " 198.51.100.1 , 10.0.0.2" })), "198.51.100.1");
  const blankCf = new Headers({ "cf-connecting-ip": "   ", "x-forwarded-for": "198.51.100.9" });
  assert.equal(getClientIp(blankCf), "198.51.100.9");
  assert.equal(getClientIp(new Headers({ "x-forwarded-for": "   " })), "unknown");
  assert.equal(getClientIp(new Headers()), "unknown");
});
