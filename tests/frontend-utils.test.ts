import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDateTime, formatRelativeTime } from "../src/utils/format.ts";
import { generateCandidates, generateLocal, randomPersonName } from "../src/utils/mailboxCandidates.ts";
import { extractCode } from "../src/utils/verificationCode.ts";

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

// ---- 时间格式化 ----

test("formatDateTime formats local time with zero padding", () => {
  const ts = new Date(2026, 11, 17, 9, 5).getTime();
  assert.equal(formatDateTime(ts), "2026-12-17 09:05");
});

test("formatRelativeTime shows 刚刚 for recent or future timestamps", () => {
  const now = new Date(2026, 11, 17, 12, 0, 0).getTime();
  assert.equal(formatRelativeTime(now - 30_000, now), "刚刚");
  assert.equal(formatRelativeTime(now + 120_000, now), "刚刚");
});

test("formatRelativeTime shows minutes within the hour", () => {
  const now = new Date(2026, 11, 17, 12, 0, 0).getTime();
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), "5 分钟前");
  assert.equal(formatRelativeTime(now - 59 * 60_000, now), "59 分钟前");
});

test("formatRelativeTime shows hours for same-day timestamps", () => {
  const now = new Date(2026, 11, 17, 18, 0, 0).getTime();
  const ts = new Date(2026, 11, 17, 14, 30, 0).getTime();
  assert.equal(formatRelativeTime(ts, now), "3 小时前");
});

test("formatRelativeTime shows 昨天 HH:mm for previous day", () => {
  const now = new Date(2026, 11, 17, 9, 0, 0).getTime();
  const ts = new Date(2026, 11, 16, 21, 30, 0).getTime();
  assert.equal(formatRelativeTime(ts, now), "昨天 21:30");
});

test("formatRelativeTime shows MM-DD for earlier dates in same year", () => {
  const now = new Date(2026, 11, 17, 9, 0, 0).getTime();
  const ts = new Date(2026, 11, 15, 14, 2, 0).getTime();
  assert.equal(formatRelativeTime(ts, now), "12-15");
});

test("formatRelativeTime includes year for earlier years", () => {
  const now = new Date(2026, 0, 2, 9, 0, 0).getTime();
  const ts = new Date(2025, 11, 31, 23, 0, 0).getTime();
  assert.equal(formatRelativeTime(ts, now), "2025-12-31");
});

// ---- 邮箱候选生成 ----

test("generateLocal respects requested length and charset", () => {
  const local = generateLocal(12);
  assert.equal(local.length, 12);
  assert.match(local, /^[a-z0-9]+$/);
});

test("generateLocal is deterministic with injected rng", () => {
  const single = generateLocal(1, () => 0);
  const repeated = generateLocal(8, () => 0);
  assert.equal(repeated, single.repeat(8));
  assert.match(generateLocal(5, () => 0.999999), /^(.)\1{4}$/);
});

test("randomPersonName appends a three-character suffix", () => {
  const name = randomPersonName(createRng(7));
  assert.match(name, /^[a-z]+[a-z0-9]{3}$/);
  assert.equal(randomPersonName(() => 0), `mika${generateLocal(3, () => 0)}`);
});

test("randomPersonName never emits a dot for any name in the table", () => {
  for (let index = 0; index < 8; index += 1) {
    const fixed = (index + 0.5) / 8;
    const name = randomPersonName(() => fixed);
    assert.equal(name.includes("."), false, name);
    assert.equal(name.includes("+"), false, name);
    assert.equal(name.includes("-"), false, name);
    assert.match(name, /^[a-z]+[a-z0-9]{3}$/);
  }
});

test("generateCandidates creates unique random candidates and normalizes domain", () => {
  const result = generateCandidates({
    domain: "Example.COM",
    mode: "random",
    length: 8,
    count: 6,
    customLocal: "",
    existing: new Set(),
    rng: createRng(42),
  });
  assert.equal(result.error, "");
  assert.equal(result.list.length, 6);
  assert.equal(new Set(result.list).size, 6);
  for (const address of result.list) {
    const at = address.indexOf("@");
    assert.equal(address.slice(at + 1), "example.com");
    assert.equal(at, 8);
  }
});

test("generateCandidates skips existing addresses and still fills the batch", () => {
  const first = generateCandidates({
    domain: "example.com",
    mode: "random",
    length: 8,
    count: 4,
    customLocal: "",
    existing: new Set(),
    rng: createRng(123),
  });
  const skipped = first.list[0];
  assert.ok(skipped);
  const second = generateCandidates({
    domain: "example.com",
    mode: "random",
    length: 8,
    count: 4,
    customLocal: "",
    existing: new Set([skipped]),
    rng: createRng(123),
  });
  assert.equal(second.list.length, 4);
  assert.equal(second.list.includes(skipped), false);
});

test("generateCandidates clamps length to 6..20 and count to 1..50", () => {
  const long = generateCandidates({
    domain: "example.com",
    mode: "random",
    length: 99,
    count: 60,
    customLocal: "",
    existing: new Set(),
    rng: createRng(9),
  });
  assert.equal(long.list.length, 50);
  for (const address of long.list) assert.equal(address.indexOf("@"), 20);

  const short = generateCandidates({
    domain: "example.com",
    mode: "random",
    length: 2,
    count: 0,
    customLocal: "",
    existing: new Set(),
    rng: createRng(10),
  });
  assert.equal(short.list.length, 1);
  const [address] = short.list;
  assert.ok(address);
  assert.equal(address.indexOf("@"), 6);
});

test("generateCandidates custom mode validates local part and existing address", () => {
  const ok = generateCandidates({
    domain: "example.com",
    mode: "custom",
    length: 8,
    count: 6,
    customLocal: "  Alice_Home ",
    existing: new Set(),
  });
  assert.deepEqual(ok, { list: ["alice_home@example.com"], error: "" });

  const invalid = generateCandidates({
    domain: "example.com",
    mode: "custom",
    length: 8,
    count: 6,
    customLocal: "bad name!",
    existing: new Set(),
  });
  assert.deepEqual(invalid, { list: [], error: "用户名仅支持字母、数字、_" });

  for (const customLocal of ["a.b", "a+b", "a-b", "alice.chen"]) {
    const separated = generateCandidates({
      domain: "example.com",
      mode: "custom",
      length: 8,
      count: 6,
      customLocal,
      existing: new Set(),
    });
    assert.deepEqual(separated, { list: [], error: "用户名仅支持字母、数字、_" }, customLocal);
  }

  const taken = generateCandidates({
    domain: "example.com",
    mode: "custom",
    length: 8,
    count: 6,
    customLocal: "alice_home",
    existing: new Set(["alice_home@example.com"]),
  });
  assert.deepEqual(taken, { list: [], error: "该邮箱已存在，请更换用户名" });

  const empty = generateCandidates({
    domain: "example.com",
    mode: "custom",
    length: 8,
    count: 6,
    customLocal: "   ",
    existing: new Set(),
  });
  assert.deepEqual(empty, { list: [], error: "" });
});

test("generateCandidates name mode uses person names and avoids duplicates", () => {
  const result = generateCandidates({
    domain: "example.com",
    mode: "name",
    length: 8,
    count: 5,
    customLocal: "",
    existing: new Set(),
    rng: createRng(77),
  });
  assert.equal(result.error, "");
  assert.equal(result.list.length, 5);
  assert.equal(new Set(result.list).size, 5);
  for (const address of result.list) {
    assert.match(address, /^[a-z]+[a-z0-9]{3}@example\.com$/);
  }
});

test("generateCandidates rejects empty domain", () => {
  const result = generateCandidates({
    domain: "  ",
    mode: "random",
    length: 8,
    count: 3,
    customLocal: "",
    existing: new Set(),
  });
  assert.deepEqual(result, { list: [], error: "请选择邮箱域名" });
});

// ---- 前端验证码兜底提取用例 ----

test("extractCode ignores digits inside email addresses and URLs", () => {
  assert.equal(extractCode("发件人 xxx888888@example.com 正文无验证码"), "");
  assert.equal(extractCode("https://example.com/o/123456"), "");
  assert.equal(extractCode("From xxx888888@example.com 您的验证码是 611407"), "611407");
});

test("extractCode finds codes near keywords, spaced digits and HTML markup", () => {
  assert.equal(extractCode("您的验证码是：123456"), "123456");
  assert.equal(extractCode("您的验证码为 8 8 2 9 1 3"), "882913");
  assert.equal(extractCode("Verification code: 123-456"), "123456");
  assert.equal(extractCode("<p>您的验证码是</p><span>611407</span>"), "611407");
  assert.equal(extractCode("验证码 A1B2C3"), "A1B2C3");
  assert.equal(extractCode("Your login code is 908172"), "908172");
});

test("extractCode handles empty and nullish input", () => {
  assert.equal(extractCode(""), "");
  assert.equal(extractCode(null), "");
  assert.equal(extractCode(undefined), "");
});
