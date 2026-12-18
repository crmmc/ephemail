const R2_DELETE_CHUNK_SIZE = 500;

export interface EmlBucket {
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | string,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete(keys: string | string[]): Promise<void>;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function safeMailboxSegment(address: string): string {
  return address.toLowerCase().replace(/[^a-z0-9@._-]/g, "");
}

export function buildEmlObjectKey(address: string, timestamp: number, uuid: string = crypto.randomUUID()): string {
  const date = new Date(timestamp);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  return `eml/${year}/${month}/${day}/${safeMailboxSegment(address)}/${timestamp}-${uuid}.eml`;
}

export async function putEmlObject(
  bucket: EmlBucket,
  key: string,
  bytes: ArrayBuffer | Uint8Array | string,
): Promise<void> {
  await bucket.put(key, bytes, { httpMetadata: { contentType: "message/rfc822" } });
}

export async function getEmlObject(bucket: EmlBucket, key: string): Promise<ArrayBuffer | null> {
  if (key === "") return null;
  const object = await bucket.get(key);
  if (object === null) return null;
  return object.arrayBuffer();
}

export async function deleteEmlObjects(bucket: EmlBucket, keys: readonly string[]): Promise<void> {
  const uniqueKeys = [...new Set(keys.filter((key) => key !== ""))];
  for (let index = 0; index < uniqueKeys.length; index += R2_DELETE_CHUNK_SIZE) {
    await bucket.delete(uniqueKeys.slice(index, index + R2_DELETE_CHUNK_SIZE));
  }
}
