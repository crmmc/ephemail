import { extractEmail } from "../../worker/lib/email-address.ts";

export interface RawEmlInput {
  from?: string;
  to?: string;
  subject?: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
}

export function buildRawEml(input: RawEmlInput = {}): string {
  const headers: string[] = [
    `From: ${input.from ?? "sender@example.com"}`,
    `To: ${input.to ?? "dest@example.com"}`,
    `Subject: ${input.subject ?? "Test subject"}`,
    "MIME-Version: 1.0",
  ];
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    headers.push(`${name}: ${value}`);
  }

  if (input.text !== undefined && input.html !== undefined) {
    const boundary = "ephemail-test-boundary";
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const body = [
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      input.text,
      `--${boundary}`,
      "Content-Type: text/html; charset=utf-8",
      "",
      input.html,
      `--${boundary}--`,
      "",
    ].join("\r\n");
    return `${headers.join("\r\n")}\r\n\r\n${body}`;
  }

  if (input.html !== undefined) {
    headers.push("Content-Type: text/html; charset=utf-8");
    return `${headers.join("\r\n")}\r\n\r\n${input.html}`;
  }

  headers.push("Content-Type: text/plain; charset=utf-8");
  return `${headers.join("\r\n")}\r\n\r\n${input.text ?? ""}`;
}

export interface FakeEmailMessage {
  readonly to: string;
  readonly from: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize: number;
  readonly canBeForwarded: boolean;
  readonly rejectedReasons: string[];
  readonly forwardedTargets: string[];
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<{ messageId: string }>;
}

export interface FakeEmailMessageOptions {
  raw: string | ReadableStream<Uint8Array>;
  to?: string;
  from?: string;
  headers?: Record<string, string>;
  rawSize?: number;
  forwardImpl?: (target: string) => void | Promise<void>;
  canBeForwarded?: boolean;
}

function encode(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function stringStream(value: string): ReadableStream<Uint8Array> {
  const bytes = encode(value);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

export function createFailingRawStream(message = "raw stream failed"): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error(message));
    },
  });
}

export function buildDeepNestedEml(depth = 260): string {
  let part = "Content-Type: text/plain; charset=utf-8\r\n\r\nleaf";
  for (let index = depth - 1; index >= 0; index -= 1) {
    const boundary = `b${index}`;
    part =
      `Content-Type: multipart/mixed; boundary="${boundary}"\r\n\r\n` +
      `--${boundary}\r\n${part}\r\n--${boundary}--`;
  }
  return (
    "From: sender@example.com\r\nTo: deep@example.com\r\nSubject: Plain fallback\r\n" +
    `MIME-Version: 1.0\r\n${part}`
  );
}

function parseRawHeaders(raw: string): Headers {
  const headers = new Headers();
  const separator = raw.search(/\r?\n\r?\n/);
  const block = separator === -1 ? raw : raw.slice(0, separator);
  let name = "";
  let value = "";

  const flush = (): void => {
    if (name !== "") headers.set(name, value.trim());
    name = "";
    value = "";
  };

  for (const line of block.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && name !== "") {
      value += ` ${line.trim()}`;
      continue;
    }
    flush();
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    name = line.slice(0, colon).trim();
    value = line.slice(colon + 1).trim();
  }
  flush();
  return headers;
}

export function createFakeEmailMessage(options: FakeEmailMessageOptions): FakeEmailMessage {
  const rawText = typeof options.raw === "string" ? options.raw : null;
  const headers = rawText === null ? new Headers() : parseRawHeaders(rawText);
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    headers.set(name, value);
  }

  let rawStream: ReadableStream<Uint8Array>;
  let rawSize: number;
  if (typeof options.raw === "string") {
    rawStream = stringStream(options.raw);
    rawSize = options.rawSize ?? encode(options.raw).byteLength;
  } else {
    rawStream = options.raw;
    rawSize = options.rawSize ?? 0;
  }

  const rejectedReasons: string[] = [];
  const forwardedTargets: string[] = [];

  return {
    to: options.to ?? extractEmail(headers.get("to")),
    from: options.from ?? extractEmail(headers.get("from")),
    headers,
    raw: rawStream,
    rawSize,
    canBeForwarded: options.canBeForwarded ?? true,
    rejectedReasons,
    forwardedTargets,
    setReject(reason: string): void {
      rejectedReasons.push(reason);
    },
    async forward(rcptTo: string): Promise<{ messageId: string }> {
      forwardedTargets.push(rcptTo);
      if (options.forwardImpl !== undefined) await options.forwardImpl(rcptTo);
      return { messageId: `fake-forward-${forwardedTargets.length}` };
    },
  };
}
