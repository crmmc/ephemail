import assert from "node:assert/strict";
import { test } from "node:test";
import { generateCandidates } from "../src/utils/mailboxCandidates.ts";
import {
  MAX_PASTED_ADDRESSES,
  isValidEmailAddress,
  mergeKnownAddresses,
  parsePastedAddresses,
  splitAddressTokens,
} from "../src/utils/mailboxInput.ts";

const DOMAINS = ["example.com", "mail.example.com"];

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

test("splitAddressTokens accepts newlines, whitespace and Chinese or English commas", () => {
  assert.deepEqual(
    splitAddressTokens("a@example.com\nb@example.com  c@example.com,d@example.com，e@example.com"),
    ["a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com"],
  );
  assert.deepEqual(splitAddressTokens("  \n ,，  "), []);
});

test("parsePastedAddresses normalizes case and keeps input order", () => {
  const result = parsePastedAddresses("First@Example.COM\n second@Mail.Example.Com", { domains: DOMAINS });
  assert.equal(result.error, "");
  assert.equal(result.exceeded, false);
  assert.equal(result.duplicates, 0);
  assert.equal(result.total, 2);
  assert.deepEqual(result.addresses, ["first@example.com", "second@mail.example.com"]);
  assert.deepEqual(result.invalid, []);
  assert.deepEqual(
    result.items.map((item) => [item.raw, item.address, item.valid]),
    [
      ["First@Example.COM", "first@example.com", true],
      ["second@Mail.Example.Com", "second@mail.example.com", true],
    ],
  );
});

test("parsePastedAddresses deduplicates addresses case-insensitively", () => {
  const result = parsePastedAddresses(
    "a@example.com, A@example.com\nb@example.com\na@EXAMPLE.com\nb@example.com",
    { domains: DOMAINS },
  );
  assert.deepEqual(result.addresses, ["a@example.com", "b@example.com"]);
  assert.equal(result.duplicates, 3);
  assert.equal(result.total, 2);
  assert.equal(result.items.length, 2);
});

test("parsePastedAddresses rejects invalid formats and reports reasons", () => {
  assert.equal(isValidEmailAddress("ok@example.com"), true);
  assert.equal(isValidEmailAddress("bad@@example.com"), false);
  assert.equal(isValidEmailAddress("no-at-sign"), false);
  assert.equal(isValidEmailAddress(""), false);

  const result = parsePastedAddresses("ok@example.com, bad@@example.com, no-at-sign", { domains: DOMAINS });
  assert.deepEqual(result.addresses, ["ok@example.com"]);
  assert.equal(result.invalid.length, 2);
  assert.deepEqual(
    result.invalid.map((item) => [item.raw, item.reason]),
    [
      ["bad@@example.com", "邮箱地址格式不正确"],
      ["no-at-sign", "邮箱地址格式不正确"],
    ],
  );
});

test("parsePastedAddresses rejects domains outside MAIL_DOMAIN", () => {
  const result = parsePastedAddresses("a@example.com, b@other.org, c@MAIL.EXAMPLE.COM", { domains: DOMAINS });
  assert.deepEqual(result.addresses, ["a@example.com", "c@mail.example.com"]);
  assert.deepEqual(result.invalid.map((item) => [item.address, item.reason]), [
    ["b@other.org", "邮箱域名不在允许列表中"],
  ]);
  const noDomains = parsePastedAddresses("a@example.com", { domains: [] });
  assert.deepEqual(noDomains.addresses, []);
  assert.equal(noDomains.invalid.length, 1);
});

test("parsePastedAddresses marks local parts containing dot, plus or hyphen as invalid", () => {
  const result = parsePastedAddresses(
    "a.b@example.com, c+d@MAIL.EXAMPLE.COM, e-f@example.com, ok_name@example.com",
    { domains: DOMAINS },
  );
  assert.deepEqual(result.addresses, ["ok_name@example.com"]);
  assert.equal(result.total, 4);
  assert.deepEqual(
    result.invalid.map((item) => [item.raw, item.address, item.reason]),
    [
      ["a.b@example.com", "a.b@example.com", "邮箱地址不能包含 . + -"],
      ["c+d@MAIL.EXAMPLE.COM", "c+d@mail.example.com", "邮箱地址不能包含 . + -"],
      ["e-f@example.com", "e-f@example.com", "邮箱地址不能包含 . + -"],
    ],
  );
  for (const item of result.invalid) assert.equal(item.valid, false);
});

test("parsePastedAddresses blocks batches over 50 unique addresses", () => {
  assert.equal(MAX_PASTED_ADDRESSES, 50);
  const atLimit = Array.from({ length: 50 }, (_, index) => `user${index}@example.com`).join("\n");
  const allowed = parsePastedAddresses(atLimit, { domains: DOMAINS });
  assert.equal(allowed.exceeded, false);
  assert.equal(allowed.addresses.length, 50);

  const overLimit = Array.from({ length: 51 }, (_, index) => `user${index}@example.com`).join("\n");
  const blocked = parsePastedAddresses(overLimit, { domains: DOMAINS });
  assert.equal(blocked.exceeded, true);
  assert.deepEqual(blocked.addresses, []);
  assert.equal(blocked.total, 51);
  assert.match(blocked.error, /50/);
  assert.match(blocked.error, /51/);

  const duplicatesOnly = parsePastedAddresses(`${atLimit}\nuser0@example.com`, { domains: DOMAINS });
  assert.equal(duplicatesOnly.exceeded, false);
  assert.equal(duplicatesOnly.duplicates, 1);
  assert.equal(duplicatesOnly.addresses.length, 50);
});

test("mergeKnownAddresses normalizes and lets candidates avoid existing and pasted addresses", () => {
  const first = generateCandidates({
    domain: "example.com",
    mode: "random",
    length: 8,
    count: 3,
    customLocal: "",
    existing: new Set(),
    rng: createRng(42),
  });
  assert.equal(first.list.length, 3);
  const pasted = parsePastedAddresses("NEW1@Example.com, new2@example.com", { domains: DOMAINS });
  const known = mergeKnownAddresses(first.list, pasted.addresses, new Set(["taken@example.com"]), undefined);
  assert.equal(known.has("new1@example.com"), true);
  assert.equal(known.has("new2@example.com"), true);
  assert.equal(known.has("taken@example.com"), true);
  for (const address of first.list) assert.equal(known.has(address), true);

  const second = generateCandidates({
    domain: "example.com",
    mode: "random",
    length: 8,
    count: 3,
    customLocal: "",
    existing: known,
    rng: createRng(42),
  });
  assert.equal(second.list.length, 3);
  for (const address of [...first.list, "new1@example.com", "new2@example.com", "taken@example.com"]) {
    assert.equal(second.list.includes(address), false);
  }

  const custom = generateCandidates({
    domain: "example.com",
    mode: "custom",
    length: 8,
    count: 1,
    customLocal: "new1",
    existing: known,
  });
  assert.deepEqual(custom, { list: [], error: "该邮箱已存在，请更换用户名" });
});
