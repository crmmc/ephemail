export interface TestR2HttpMetadata {
  contentType?: string;
  contentLanguage?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  cacheControl?: string;
  cacheExpiry?: Date;
}

export interface TestR2PutOptions {
  httpMetadata?: TestR2HttpMetadata;
  customMetadata?: Record<string, string>;
}

export interface TestR2Object {
  readonly key: string;
  readonly size: number;
  readonly etag: string;
  readonly uploaded: Date;
  readonly httpMetadata?: TestR2HttpMetadata;
  readonly customMetadata?: Record<string, string>;
  writeHttpMetadata(headers: Headers): void;
}

export interface TestR2ObjectBody extends TestR2Object {
  arrayBuffer(): Promise<ArrayBuffer>;
  bytes(): Promise<Uint8Array>;
  text(): Promise<string>;
}

export type R2Operation =
  | { op: "put"; key: string; size: number; contentType: string | null }
  | { op: "get"; key: string; found: boolean }
  | { op: "delete"; keys: string[] }
  | { op: "head"; key: string; found: boolean };

interface StoredObject {
  bytes: Uint8Array;
  etag: string;
  uploaded: Date;
  httpMetadata?: TestR2HttpMetadata;
  customMetadata?: Record<string, string>;
}

async function encodeValue(value: unknown): Promise<Uint8Array> {
  if (value === null || value === undefined) return new Uint8Array();
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  if (ArrayBuffer.isView(value)) {
    const view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return new Uint8Array(view);
  }
  if (value instanceof Blob) return new Uint8Array(await value.arrayBuffer());
  if (value instanceof ReadableStream) {
    return new Uint8Array(await new Response(value).arrayBuffer());
  }
  throw new TypeError("MemoryR2.put: unsupported value type");
}

function toMetadata(key: string, stored: StoredObject): TestR2Object {
  return {
    key,
    size: stored.bytes.byteLength,
    etag: stored.etag,
    uploaded: stored.uploaded,
    httpMetadata: stored.httpMetadata,
    customMetadata: stored.customMetadata,
    writeHttpMetadata(headers: Headers): void {
      const metadata = stored.httpMetadata;
      if (metadata?.contentType !== undefined) headers.set("content-type", metadata.contentType);
      if (metadata?.contentDisposition !== undefined) headers.set("content-disposition", metadata.contentDisposition);
      if (metadata?.cacheControl !== undefined) headers.set("cache-control", metadata.cacheControl);
    },
  };
}

function toBody(key: string, stored: StoredObject): TestR2ObjectBody {
  return {
    ...toMetadata(key, stored),
    async arrayBuffer(): Promise<ArrayBuffer> {
      return new Uint8Array(stored.bytes).buffer;
    },
    async bytes(): Promise<Uint8Array> {
      return new Uint8Array(stored.bytes);
    },
    async text(): Promise<string> {
      return new TextDecoder().decode(stored.bytes);
    },
  };
}

export class MemoryR2 {
  private readonly objects = new Map<string, StoredObject>();
  private etagCounter = 0;
  readonly ops: R2Operation[] = [];

  async put(key: string, value: unknown, options?: TestR2PutOptions): Promise<TestR2Object> {
    const bytes = await encodeValue(value);
    this.etagCounter += 1;
    const stored: StoredObject = {
      bytes,
      etag: `test-etag-${this.etagCounter}`,
      uploaded: new Date(),
      httpMetadata: options?.httpMetadata,
      customMetadata: options?.customMetadata,
    };
    this.objects.set(key, stored);
    this.ops.push({
      op: "put",
      key,
      size: bytes.byteLength,
      contentType: options?.httpMetadata?.contentType ?? null,
    });
    return toMetadata(key, stored);
  }

  async get(key: string): Promise<TestR2ObjectBody | null> {
    const stored = this.objects.get(key);
    this.ops.push({ op: "get", key, found: stored !== undefined });
    if (stored === undefined) return null;
    return toBody(key, stored);
  }

  async head(key: string): Promise<TestR2Object | null> {
    const stored = this.objects.get(key);
    this.ops.push({ op: "head", key, found: stored !== undefined });
    if (stored === undefined) return null;
    return toMetadata(key, stored);
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = typeof keys === "string" ? [keys] : [...keys];
    this.ops.push({ op: "delete", keys: list });
    for (const key of list) this.objects.delete(key);
  }

  keys(): string[] {
    return [...this.objects.keys()];
  }

  has(key: string): boolean {
    return this.objects.has(key);
  }

  clearOps(): void {
    this.ops.length = 0;
  }
}
