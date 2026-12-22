import assert from "node:assert/strict";
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { test } from "node:test";
import {
  API_KEY_PREFIX,
  apiKeyPrefix,
  generateApiKey,
  hashApiKey,
  hashPassword,
  randomBase62,
  sha256Hex,
  verifyPassword,
} from "../worker/lib/crypto.ts";
import { type SessionClaims, signSessionToken, verifySessionToken } from "../worker/lib/jwt.ts";
import {
  ValidationError,
  isValidEmail,
  normalizeEmail,
  normalizeUsername,
  parseIdParam,
  parseIntParam,
  validateEmail,
  validatePassword,
  validateUsername,
} from "../worker/lib/validation.ts";
import { SESSION_COOKIE_NAME, createTestApp, createTestEnv, jsonRequest } from "./harness/app.ts";

const TEST_SECRET = "unit-test-jwt-secret";
const NOW_MS = 1_700_000_000_000;
const NOW_SECONDS = NOW_MS / 1000;

function assertValidationError(action: () => unknown, pattern?: RegExp): void {
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof ValidationError && error instanceof Error);
    assert.equal(error.code, "VALIDATION_ERROR");
    assert.equal(error.status, 400);
    if (pattern !== undefined) assert.match(error.message, pattern);
    return true;
  });
}

function decodeJwtPart(part: string): unknown {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

function craftJwt(secret: string, header: unknown, payload: unknown): string {
  const headerPart = Buffer.from(JSON.stringify(header)).toString("base64url");
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = createHmac("sha256", secret).update(`${headerPart}.${payloadPart}`).digest("base64url");
  return `${headerPart}.${payloadPart}.${signature}`;
}

test("hashPassword produces the PBKDF2 format with random 16-byte salt and 256-bit hash", async () => {
  const password = "unit-test-pass-1";
  const first = await hashPassword(password);
  const second = await hashPassword(password);

  assert.match(first, /^pbkdf2:sha256:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.notEqual(first, second, "same password must hash differently due to random salt");

  const [saltPart, hashPart] = first.slice("pbkdf2:sha256:".length).split(":");
  const salt = Buffer.from(saltPart, "base64");
  const storedHash = Buffer.from(hashPart, "base64");
  assert.equal(salt.length, 16);
  assert.equal(storedHash.length, 32);
  assert.deepEqual(storedHash, pbkdf2Sync(password, salt, 100_000, 32, "sha256"));

  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword(password, second), true);
  assert.equal(await verifyPassword("wrong-password", first), false);
});

test("verifyPassword rejects malformed, legacy, and tampered hashes", async () => {
  const password = "unit-test-pass-2";
  const stored = await hashPassword(password);
  const hashPart = stored.slice(stored.lastIndexOf(":") + 1);
  const flipped = (char: string): string => (char === "A" ? "B" : "A");
  const tampered = stored.slice(0, stored.lastIndexOf(":") + 1) +
    hashPart.slice(0, -1) + flipped(hashPart.slice(-2, -1)) + hashPart.slice(-1);
  const shortSalt = `pbkdf2:sha256:${Buffer.alloc(8, 1).toString("base64")}:${Buffer.alloc(32, 2).toString("base64")}`;
  const cases = [
    "",
    createHash("sha256").update(password).digest("hex"),
    tampered,
    shortSalt,
    `${stored}:extra`,
    "pbkdf2:sha256:!!!:???",
    "pbkdf2:sha256:",
    stored.replace("pbkdf2:sha256:", "pbkdf2:sha512:"),
  ];
  for (const candidate of cases) {
    assert.equal(await verifyPassword(password, candidate), false, `candidate=${candidate.slice(0, 40)}`);
  }
});

test("sha256Hex matches Node crypto for string and byte inputs", async () => {
  assert.equal(
    await sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  const bytes = new TextEncoder().encode("ephemail");
  assert.equal(await sha256Hex(bytes), createHash("sha256").update("ephemail").digest("hex"));
  assert.equal(await sha256Hex("fm_example"), createHash("sha256").update("fm_example").digest("hex"));
});

test("randomBase62 and generateApiKey keep alphabet, length, prefix, and hash rules", async () => {
  assert.equal(randomBase62(0), "");
  for (const length of [1, 8, 32]) {
    const value = randomBase62(length);
    assert.equal(value.length, length);
    assert.match(value, /^[0-9A-Za-z]+$/);
  }
  assert.equal(new Set(Array.from({ length: 100 }, () => randomBase62(32))).size, 100);
  assert.throws(() => randomBase62(-1), RangeError);
  assert.throws(() => randomBase62(1.5), RangeError);

  const key = generateApiKey();
  assert.ok(key.startsWith(API_KEY_PREFIX));
  assert.equal(key.length, 3 + 32);
  assert.match(key.slice(3), /^[0-9A-Za-z]{32}$/);
  assert.equal(apiKeyPrefix(key), key.slice(0, 7));
  assert.equal(apiKeyPrefix(key).length, 7);

  const hash = await hashApiKey(key);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, createHash("sha256").update(key).digest("hex"));
  assert.equal(new Set(Array.from({ length: 50 }, () => generateApiKey())).size, 50);
});

test("signSessionToken and verifySessionToken round-trip claims with iat/exp in seconds", async () => {
  const claims: SessionClaims = { sub: "42", role: "user", username: "alice", userId: 42, av: 3 };
  const token = await signSessionToken(TEST_SECRET, claims, { expireDays: 7, nowMs: NOW_MS });
  const parts = token.split(".");
  assert.equal(parts.length, 3);
  assert.deepEqual(decodeJwtPart(parts[0]), { alg: "HS256", typ: "JWT" });

  const verified = await verifySessionToken(TEST_SECRET, token, NOW_MS);
  assert.ok(verified);
  assert.deepEqual(verified, { ...claims, sv: 1, iat: NOW_SECONDS, exp: NOW_SECONDS + 7 * 86_400 });

  const mailboxToken = await signSessionToken(
    TEST_SECRET,
    { sub: "7", role: "mailbox", mailboxId: 7, mailboxAddress: "a@example.com", av: 0 },
    { expireDays: 1, nowMs: NOW_MS },
  );
  const mailboxPayload = await verifySessionToken(TEST_SECRET, mailboxToken, NOW_MS);
  assert.ok(mailboxPayload);
  assert.equal(mailboxPayload.role, "mailbox");
  assert.equal(mailboxPayload.mailboxAddress, "a@example.com");
  assert.equal(mailboxPayload.exp, NOW_SECONDS + 86_400);
});

test("verifySessionToken rejects wrong secret, tampering, and malformed tokens", async () => {
  const claims: SessionClaims = { sub: "1", role: "admin", username: "admin", userId: 1, av: 0 };
  const token = await signSessionToken(TEST_SECRET, claims, { expireDays: 7, nowMs: NOW_MS });
  const [headerPart, payloadPart, signaturePart] = token.split(".");
  assert.equal(await verifySessionToken("other-secret", token, NOW_MS), null);

  const payload = decodeJwtPart(payloadPart) as Record<string, unknown>;
  const tamperedPayload = Buffer.from(JSON.stringify({ ...payload, av: 99 })).toString("base64url");
  assert.equal(await verifySessionToken(TEST_SECRET, `${headerPart}.${tamperedPayload}.${signaturePart}`, NOW_MS), null);

  const flipped = signaturePart.endsWith("A") ? "B" : "A";
  const tamperedSignature = signaturePart.slice(0, -1) + flipped + signaturePart.slice(-1);
  assert.equal(await verifySessionToken(TEST_SECRET, `${headerPart}.${payloadPart}.${tamperedSignature}`, NOW_MS), null);

  for (const malformed of ["", "not-a-jwt", "a.b", "a.b.c", "a.b.c.d", "!!!.???.###"]) {
    assert.equal(await verifySessionToken(TEST_SECRET, malformed, NOW_MS), null, `malformed=${malformed}`);
  }
});

test("verifySessionToken enforces header alg, expiration boundary, and payload shape", async () => {
  const validPayload = {
    sub: "1", role: "admin", username: "admin", userId: 1, av: 0,
    sv: 1, iat: NOW_SECONDS, exp: NOW_SECONDS + 3600,
  };
  const noneAlgToken = craftJwt(TEST_SECRET, { alg: "none", typ: "JWT" }, validPayload);
  assert.equal(await verifySessionToken(TEST_SECRET, noneAlgToken, NOW_MS), null);

  const validCrafted = craftJwt(TEST_SECRET, { alg: "HS256", typ: "JWT" }, validPayload);
  assert.ok(await verifySessionToken(TEST_SECRET, validCrafted, NOW_MS));
  const expMs = validPayload.exp * 1000;
  assert.ok(await verifySessionToken(TEST_SECRET, validCrafted, expMs - 1000));
  assert.equal(await verifySessionToken(TEST_SECRET, validCrafted, expMs), null);

  const invalidPayloads: unknown[] = [
    { ...validPayload, role: "owner" },
    { ...validPayload, sub: "" },
    { ...validPayload, av: -1 },
    { ...validPayload, av: "0" },
    { ...validPayload, username: 123 },
    { ...validPayload, userId: "1" },
    { sub: "1", role: "user", av: 0, iat: NOW_SECONDS },
  ];
  for (const payload of invalidPayloads) {
    const crafted = craftJwt(TEST_SECRET, { alg: "HS256", typ: "JWT" }, payload);
    assert.equal(await verifySessionToken(TEST_SECRET, crafted, NOW_MS), null);
  }
});

test("tokens issued before the session version field existed are rejected by verifySessionToken and cleared at the API layer", async () => {
  // 升级前签发的凭证没有 sv：签名有效也必须按未登录处理。
  const legacyPayload = {
    sub: "1", role: "admin", username: "admin", userId: 1, av: 0,
    iat: NOW_SECONDS, exp: NOW_SECONDS + 3600,
  };
  const legacyToken = craftJwt(TEST_SECRET, { alg: "HS256", typ: "JWT" }, legacyPayload);
  assert.equal(await verifySessionToken(TEST_SECRET, legacyToken, NOW_MS), null);

  // 接口层：需要登录的接口返回 401，并清除 Cookie。
  const app = createTestApp(createTestEnv({ JWT_TOKEN: TEST_SECRET }));
  app.cookies.set(SESSION_COOKIE_NAME, legacyToken);
  const response = await jsonRequest(app, "/api/mailboxes");
  assert.deepEqual([response.status, response.body.ok ? "" : response.body.error.code], [401, "UNAUTHORIZED"]);
  assert.ok(response.headers.getSetCookie().join(";").includes("Max-Age=0"));
  assert.equal(app.cookies.get(SESSION_COOKIE_NAME), undefined);
});

test("verifySessionToken rejects tokens whose session version differs from the current one", async () => {
  const current = { sub: "1", role: "user", username: "alice", userId: 1, av: 0, iat: NOW_SECONDS, exp: NOW_SECONDS + 3600 };
  for (const sv of [0, 2, "1"]) {
    const crafted = craftJwt(TEST_SECRET, { alg: "HS256", typ: "JWT" }, { ...current, sv });
    assert.equal(await verifySessionToken(TEST_SECRET, crafted, NOW_MS), null, `sv=${String(sv)}`);
  }
});

test("username validation normalizes and rejects @ and reserved admin names", () => {
  assert.equal(normalizeUsername("  AdMiN  "), "admin");
  assert.equal(validateUsername("  Alice_1 "), "alice_1");
  assert.equal(validateUsername("alice", { reservedNames: ["admin"] }), "alice");

  assertValidationError(() => validateUsername(123));
  assertValidationError(() => validateUsername("   "));
  assertValidationError(() => validateUsername("alice@example.com"), /@/);
  assertValidationError(() => validateUsername(" Admin ", { reservedNames: ["admin"] }), /管理员/);
  assertValidationError(() => validateUsername("admin", { reservedNames: ["  ADMIN "] }), /管理员/);
});

test("email validation normalizes and enforces format and length limits", () => {
  assert.equal(normalizeEmail("  User@Example.COM "), "user@example.com");
  assert.equal(validateEmail("  User@Example.COM "), "user@example.com");

  for (const valid of ["user@example.com", "a@b.c", "first_last-1@sub.example.org"]) {
    assert.equal(isValidEmail(valid), true, `expected valid: ${valid}`);
  }
  const invalidEmails = [
    "", "user", "user@", "@example.com", "user@localhost", "user name@example.com",
    "user@exa mple.com", "user@-example.com", "user@example..com", "user@@example.com",
    `${"a".repeat(65)}@example.com`,
    `${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.com`,
  ];
  for (const candidate of invalidEmails) {
    assert.equal(isValidEmail(candidate), false, `expected invalid: ${candidate}`);
  }
  assertValidationError(() => validateEmail("not-an-email"), /格式/);
  assertValidationError(() => validateEmail(42));
});

test("integer and id parameter parsing validate ranges and reject non-integers", () => {
  assert.equal(parseIntParam(null, { fallback: 50 }), 50);
  assert.equal(parseIntParam(undefined, { fallback: 50 }), 50);
  assert.equal(parseIntParam("", { fallback: 50 }), 50);
  assert.equal(parseIntParam("   ", { fallback: 50 }), 50);
  assert.equal(parseIntParam("10", { fallback: 50, min: 1, max: 200 }), 10);
  assert.equal(parseIntParam(" 200 ", { fallback: 50, min: 1, max: 200 }), 200);
  assert.equal(parseIntParam("0", { fallback: 5, min: 0 }), 0);

  assertValidationError(() => parseIntParam("abc", { fallback: 50 }));
  assertValidationError(() => parseIntParam("1.5", { fallback: 50 }));
  assertValidationError(() => parseIntParam("1e3", { fallback: 50 }));
  assertValidationError(() => parseIntParam("201", { fallback: 50, max: 200 }));
  assertValidationError(() => parseIntParam("-1", { fallback: 50, min: 0 }));
  assertValidationError(() => parseIntParam("99999999999999999999", { fallback: 50 }));

  assert.equal(parseIdParam("7"), 7);
  assertValidationError(() => parseIdParam("0"), /正整数/);
  assertValidationError(() => parseIdParam("-3"), /正整数/);
  assertValidationError(() => parseIdParam("abc"));
  assertValidationError(() => parseIdParam(""));
  assertValidationError(() => parseIdParam(undefined));
});

test("password validation requires at least six characters without trimming", () => {
  assert.equal(validatePassword("123456"), "123456");
  assert.equal(validatePassword("  pass  "), "  pass  ");
  assert.equal(validatePassword("密码六个字符"), "密码六个字符");
  assertValidationError(() => validatePassword("12345"), /6/);
  assertValidationError(() => validatePassword(""));
  assertValidationError(() => validatePassword(123456));
  assertValidationError(() => validatePassword("12345", "新密码"), /新密码/);
});

