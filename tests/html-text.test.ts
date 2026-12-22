import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { parseInboundEmail } from "../worker/email/parser.ts";
import { extractEmail } from "../worker/lib/email-address.ts";
import { htmlToText } from "../worker/lib/html-text.ts";
import { buildSentPreview } from "../worker/lib/sent.ts";
import { buildRawEml } from "./harness/mail.ts";

const MILLION = 1_000_000;
const TIME_LIMIT_MS = 200;
// 改动前的平方级实现在 1MB 输入上要跑二十分钟以上，node --test 的超时打断不了同步的正则：先用 4 万字符预检，超时就判失败
const PRECHECK_LENGTH = 40_000;

async function minElapsed(fn: () => unknown, runs = 5): Promise<number> {
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await fn();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

// ---- htmlToText ----

test("htmlToText: 标签换成空格，不合并空白也不裁剪", () => {
  assert.equal(htmlToText("<p>Hello <b>world</b></p>"), " Hello  world  ");
});

test("htmlToText: script 与 style 块连同内容一起剥掉", () => {
  assert.equal(htmlToText("<p>Hello</p><script>bad()</script>"), " Hello  ");
  assert.equal(htmlToText("<style>x{}</style>ok"), " ok");
});

test("htmlToText: 块没有闭合标签时整段保留", () => {
  assert.equal(htmlToText("<script>no close<p>keep</p>"), " no close keep ");
});

test("htmlToText: 标签内部的 < 不会提前结束标签，<a<b> 只剥掉 <b>", () => {
  assert.equal(htmlToText("<a<b>"), "<a ");
});

test("htmlToText: 空标签 <> 保留原样", () => {
  assert.equal(htmlToText("a<>b"), "a<>b");
});

test("htmlToText: 不解码 HTML 实体", () => {
  assert.equal(htmlToText("<p>a&amp;b&nbsp;c</p>"), " a&amp;b&nbsp;c ");
});

test("buildSentPreview: 发件摘要不再包含 script 块的内容", () => {
  assert.equal(buildSentPreview(null, "<p>Hello</p><script>bad()</script>"), "Hello");
});

// ---- 三处调用方在退化输入（全是 <）下的耗时 ----

const CALLERS: Array<[string, (input: string) => unknown]> = [
  ["收信摘要", (html) => parseInboundEmail(new TextEncoder().encode(buildRawEml({ html })).buffer)],
  ["发件摘要", (html) => buildSentPreview(null, html)],
  ["地址提取", extractEmail],
];

for (const [label, run] of CALLERS) {
  test(`${label}：1MB 个 < 低于 ${TIME_LIMIT_MS} ms`, async () => {
    const precheck = await minElapsed(() => run("<".repeat(PRECHECK_LENGTH)), 1);
    assert.ok(precheck < TIME_LIMIT_MS, `${PRECHECK_LENGTH} 字符已耗时 ${precheck.toFixed(0)} ms，实现仍是平方级`);
    const elapsed = await minElapsed(() => run("<".repeat(MILLION)));
    assert.ok(elapsed < TIME_LIMIT_MS, `1MB 耗时 ${elapsed.toFixed(0)} ms`);
  });

  test(`${label}：输入从 2 万增到 4 万字符，耗时不超过 3 倍`, async () => {
    const short = await minElapsed(() => run("<".repeat(20_000)));
    const long = await minElapsed(() => run("<".repeat(PRECHECK_LENGTH)));
    assert.ok(long <= short * 3, `${short.toFixed(2)} ms → ${long.toFixed(2)} ms`);
  });
}

test("收信摘要：起始标签多而没有闭合标签时，输入翻倍耗时不超过 3 倍", async () => {
  // 全是 < 的输入碰不到块剥离；旧的懒惰块正则在这种输入上每个起点都扫到末尾，翻倍耗时变 4 倍
  const run = (count: number) =>
    parseInboundEmail(new TextEncoder().encode(buildRawEml({ html: "<script>".repeat(count) })).buffer);
  const short = await minElapsed(() => run(10_000));
  const long = await minElapsed(() => run(20_000));
  assert.ok(long <= short * 3, `${short.toFixed(2)} ms → ${long.toFixed(2)} ms`);
});
