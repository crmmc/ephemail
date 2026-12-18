const PASSWORD_HASH_PREFIX = "pbkdf2:sha256:";
const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;
const SALT_LENGTH = SALT_BYTES;
const HASH_LENGTH = HASH_BITS / 8;

export const API_KEY_PREFIX = "fm_";
export const API_KEY_RANDOM_LENGTH = 32;
const API_KEY_PREFIX_LENGTH = 7;

const BASE62_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const BASE62_LIMIT = 256 - (256 % BASE62_ALPHABET.length);

const textEncoder = new TextEncoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

// 常量时间比较，避免逐字节提前返回泄露匹配长度。
function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

async function derivePasswordHash(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    key,
    HASH_BITS,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derivePasswordHash(password, salt);
  return `${PASSWORD_HASH_PREFIX}${bytesToBase64(salt)}:${bytesToBase64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored.startsWith(PASSWORD_HASH_PREFIX)) return false;
  const parts = stored.slice(PASSWORD_HASH_PREFIX.length).split(":");
  if (parts.length !== 2) return false;
  const [saltPart, hashPart] = parts;
  if (saltPart.length === 0 || hashPart.length === 0) return false;
  let salt: Uint8Array;
  let expectedHash: Uint8Array;
  try {
    salt = base64ToBytes(saltPart);
    expectedHash = base64ToBytes(hashPart);
  } catch {
    return false;
  }
  if (salt.length !== SALT_LENGTH || expectedHash.length !== HASH_LENGTH) return false;
  const actualHash = await derivePasswordHash(password, salt);
  return timingSafeEqual(actualHash, expectedHash);
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === "string" ? textEncoder.encode(input) : input;
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

export function randomBase62(length: number): string {
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new RangeError("length must be a non-negative integer");
  }
  const output: string[] = [];
  while (output.length < length) {
    const buffer = crypto.getRandomValues(new Uint8Array(length - output.length));
    for (const byte of buffer) {
      if (byte >= BASE62_LIMIT) continue;
      output.push(BASE62_ALPHABET[byte % BASE62_ALPHABET.length]);
      if (output.length === length) break;
    }
  }
  return output.join("");
}

export function generateApiKey(): string {
  return `${API_KEY_PREFIX}${randomBase62(API_KEY_RANDOM_LENGTH)}`;
}

export function apiKeyPrefix(fullKey: string): string {
  return fullKey.slice(0, API_KEY_PREFIX_LENGTH);
}

export function hashApiKey(fullKey: string): Promise<string> {
  return sha256Hex(fullKey);
}
