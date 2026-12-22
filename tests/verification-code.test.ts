import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { extractCode } from "../src/utils/verificationCode.ts";
import { VERIFICATION_CODE_INPUT_LIMIT, extractVerificationCode } from "../worker/lib/verification-code.ts";

const MILLION = 1_000_000;
const DEGENERATE_TIME_LIMIT_MS = 200;

// PRD 列出的 1MB 退化输入：每种都会让某个正则在每个起点扫到末尾
const DEGENERATE_INPUTS: Array<[string, (length: number) => string]> = [
  ["全 a", (n) => "a".repeat(n)],
  ["全 <", (n) => "<".repeat(n)],
  ["重复 <script", (n) => "<script".repeat(Math.ceil(n / 7)).slice(0, n)],
  ["超长无空格串", (n) => "x1y2z3-abc_def.ghi+jkl%mno'pqr".repeat(Math.ceil(n / 30)).slice(0, n)],
];

// 后端三个字段都放退化输入，覆盖 stripNoise 与 stripHtml 的全部正则
const runBackend = (input: string) => extractVerificationCode({ subject: input, text: input, html: input });

function minElapsed(fn: () => unknown, runs = 5): number {
  let best = Infinity;
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    fn();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

// ---- 截断线以内：现有提取结果不变 ----

test("截断线以内：主题中的验证码照常提取", () => {
  const subject = "a".repeat(VERIFICATION_CODE_INPUT_LIMIT - 40) + " Your code 739513 expires soon";
  assert.ok(subject.length <= VERIFICATION_CODE_INPUT_LIMIT);
  assert.equal(extractVerificationCode({ subject, text: "Hello" }), "739513");
});

test("截断线以内：正文中的验证码照常提取", () => {
  const text = "x".repeat(VERIFICATION_CODE_INPUT_LIMIT - 20) + "\n您的验证码是 611407";
  assert.ok(text.length <= VERIFICATION_CODE_INPUT_LIMIT);
  assert.equal(extractVerificationCode({ subject: "", text }), "611407");
});

test("截断线以内：HTML 中的验证码照常提取", () => {
  const html = "<p>" + "y".repeat(VERIFICATION_CODE_INPUT_LIMIT - 60) + "</p><div>Your verification code is <b>482913</b></div>";
  assert.ok(html.length <= VERIFICATION_CODE_INPUT_LIMIT);
  assert.equal(extractVerificationCode({ subject: "", text: "", html }), "482913");
});

test("截断线以内：前端 extractCode 照常提取", () => {
  const text = "z".repeat(VERIFICATION_CODE_INPUT_LIMIT - 30) + "\n您的验证码是 611407";
  assert.ok(text.length <= VERIFICATION_CODE_INPUT_LIMIT);
  assert.equal(extractCode(text), "611407");
});

test("超过截断线的验证码不再提取", () => {
  const padding = "a".repeat(VERIFICATION_CODE_INPUT_LIMIT + 10);
  assert.equal(extractVerificationCode({ subject: padding + " Your code 739513", text: "" }), "");
  assert.equal(extractCode(padding + " 您的验证码是 611407"), "");
});

test("HTML 的 script/style 块剔除后两侧文本不粘连，未闭合时后续内容保留", () => {
  assert.equal(extractVerificationCode({ html: "<p>Code: 1234<script>x</script>56789</p>" }), "1234");
  assert.equal(extractVerificationCode({ html: "<p>验证码：1234<style>x</style>56789</p>" }), "1234");
  assert.equal(extractVerificationCode({ html: "<script>a<script>b</script>Your code 739513" }), "739513");
  assert.equal(extractVerificationCode({ html: "<script>no close<p>Your code 739513</p>" }), "739513");
});

// ---- 退化输入：结果为空且耗时在阈值内 ----

for (const [label, make] of DEGENERATE_INPUTS) {
  const input = make(MILLION);

  test(`1MB ${label}：后端与前端都提取不到验证码`, () => {
    assert.equal(runBackend(input), "");
    assert.equal(extractCode(input), "");
  });

  test(`1MB ${label}：后端耗时低于 ${DEGENERATE_TIME_LIMIT_MS} ms`, () => {
    assert.ok(minElapsed(() => runBackend(input)) < DEGENERATE_TIME_LIMIT_MS);
  });

  test(`1MB ${label}：前端耗时低于 ${DEGENERATE_TIME_LIMIT_MS} ms`, () => {
    assert.ok(minElapsed(() => extractCode(input)) < DEGENERATE_TIME_LIMIT_MS);
  });

  test(`${label}：从 ${VERIFICATION_CODE_INPUT_LIMIT} 增到 ${MILLION} 字符，耗时不超过 3 倍`, () => {
    const short = make(VERIFICATION_CODE_INPUT_LIMIT);
    const shortBackend = minElapsed(() => runBackend(short));
    const longBackend = minElapsed(() => runBackend(input));
    assert.ok(longBackend <= shortBackend * 3, `后端 ${shortBackend.toFixed(2)} ms → ${longBackend.toFixed(2)} ms`);
    const shortFrontend = minElapsed(() => extractCode(short));
    const longFrontend = minElapsed(() => extractCode(input));
    assert.ok(longFrontend <= shortFrontend * 3, `前端 ${shortFrontend.toFixed(2)} ms → ${longFrontend.toFixed(2)} ms`);
  });
}
