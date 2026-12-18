import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import PostalMime from "postal-mime";
import { extractCode } from "../src/utils/verificationCode.ts";
import { extractEmail, getEmailDomain, normalizeEmailAlias, parseMailDomains } from "../worker/lib/email-address.ts";
import { parseForwardRules, resolveForwardTarget, type ForwardRule } from "../worker/lib/forward-rules.ts";
import { extractVerificationCode } from "../worker/lib/verification-code.ts";
import {
  getConfiguredDomains,
  normalizeSendPayload,
  parseProviderConfig,
  resolveProvider,
  selectKeyForDomain,
} from "../worker/email/providers/shared.ts";

// ---- email-address ----

const EXTRACT_CASES: Array<[string, string]> = [
  ["Name <user@example.com>", "user@example.com"],
  ["<user@example.com>", "user@example.com"],
  ["  user@example.com  ", "user@example.com"],
  ["user@example.com extra", "user@example.com"],
  ["", ""],
];
for (const [input, expected] of EXTRACT_CASES) {
  test(`extractEmail: ${JSON.stringify(input)}`, () => {
    assert.equal(extractEmail(input), expected);
  });
}

const ALIAS_CASES: Array<[string, string]> = [
  ["user.name@example.com", "name@example.com"],
  ["user+tag@example.com", "tag@example.com"],
  ["user-tag@example.com", "tag@example.com"],
  ["a.b+c-d@example.com", "d@example.com"],
  ["user@example.com", "user@example.com"],
  ["User.Name@Example.COM", "name@example.com"],
  [".user@example.com", ".user@example.com"],
  ["user.@example.com", "user.@example.com"],
  ["", ""],
];
for (const [input, expected] of ALIAS_CASES) {
  test(`normalizeEmailAlias: ${JSON.stringify(input)}`, () => {
    assert.equal(normalizeEmailAlias(input), expected);
  });
}

test("parseMailDomains splits on comma/whitespace, lowercases and deduplicates", () => {
  assert.deepEqual(parseMailDomains("Example.com, MAIL.test  another.org\nexample.com"), [
    "example.com",
    "mail.test",
    "another.org",
  ]);
  assert.deepEqual(parseMailDomains(""), []);
  assert.deepEqual(parseMailDomains(undefined), []);
});

test("getEmailDomain returns lowercase domain or empty for invalid input", () => {
  assert.equal(getEmailDomain("User@Example.COM"), "example.com");
  assert.equal(getEmailDomain("no-at-sign"), "");
  assert.equal(getEmailDomain("user@"), "");
});

// ---- 前端 extractCode 验证码提取用例 ----

const FRONTEND_CASES = [
  // 误报：邮箱地址 / URL 里的数字串
  { label: "邮箱地址里的 6 位数字", text: "发件人 xxx888888@example.com 正文无验证码", expected: "" },
  { label: "URL 里的 6 位数字", text: "https://example.com/o/123456", expected: "" },
  { label: "邮箱 + 真验证码同时存在", text: "From xxx888888@example.com 您的验证码是 611407", expected: "611407" },
  // 回归保护：逐位分隔写法不能被截断
  { label: "逐位空格 6 位", text: "您的验证码为 8 8 2 9 1 3", expected: "882913" },
  { label: "逐位横杠 6 位", text: "验证码 8-8-2-9-1-3", expected: "882913" },
  { label: "逐位空格 8 位", text: "验证码 1 2 3 4 5 6 7 8", expected: "12345678" },
  { label: "逐位空格 4 位", text: "验证码 1 2 3 4", expected: "1234" },
  // 分组写法
  { label: "分组 3-3 横杠", text: "Verification code: 123-456", expected: "123456" },
  { label: "分组 3 3 空格", text: "code 123 456", expected: "123456" },
  { label: "分组 2-2-2 空格", text: "code 45 82 91", expected: "458291" },
  // 常规场景
  { label: "中文验证码", text: "您的验证码是：123456", expected: "123456" },
  { label: "英文 login code", text: "Your login code is 908172", expected: "908172" },
  { label: "HTML 标签包裹", text: "<p>您的验证码是</p><span>611407</span>", expected: "611407" },
  { label: "字母数字混合", text: "验证码 A1B2C3", expected: "A1B2C3" },
  { label: "空文本", text: "", expected: "" },
];
for (const c of FRONTEND_CASES) {
  test(`extractCode: ${c.label}`, () => {
    assert.equal(extractCode(c.text), c.expected);
  });
}

// ---- 后端 extractVerificationCode 验证码提取用例 ----

const BACKEND_CASES: Array<{ label: string; input: { subject?: string; text?: string; html?: string }; expected: string }> = [
  // 误报：转发邮件头部里的发件人地址 + 正文任意关键词
  { label: "转发头 From 地址 + Subject 含 Security", input: { subject: "", text: "Forwarded message\nFrom: xxx888888@example.com\nSubject: Security alert for your account\n\nHello" }, expected: "" },
  { label: "From 地址 + encoded", input: { subject: "", text: "From: xxx888888@example.com\nThis message is encoded in UTF-8" }, expected: "" },
  { label: "From 地址 + 中文「验证码」", input: { subject: "", text: "From: xxx888888@example.com\n请勿泄露验证码给他人" }, expected: "" },
  { label: "From 地址 + Date 头 + login（日期不得当码）", input: { subject: "", text: "From: xxx888888@example.com\nDate: 2026-10-29\n\nPlease login to continue" }, expected: "" },
  { label: "正文含 URL 数字串", input: { subject: "", text: "Verification link https://example.com/v/123456 expired" }, expected: "" },
  // 常规场景
  { label: "中文验证码", input: { subject: "验证码", text: "您的验证码是 611407，5分钟内有效" }, expected: "611407" },
  { label: "英文 login code", input: { subject: "", text: "Your login code is 908172" }, expected: "908172" },
  { label: "主题里的验证码", input: { subject: "Your code 739513 expires soon", text: "Hello" }, expected: "739513" },
  { label: "空邮件", input: { subject: "", text: "" }, expected: "" },
  { label: "转发邮件中同时含地址与真验证码", input: { subject: "", text: "From: xxx888888@example.com\nSubject: Security alert\n\n您的验证码是 611407" }, expected: "611407" },
];
for (const c of BACKEND_CASES) {
  test(`extractVerificationCode: ${c.label}`, () => {
    assert.equal(extractVerificationCode(c.input), c.expected);
  });
}

test("extractVerificationCode: 仅 HTML 正文也能提取", () => {
  const code = extractVerificationCode({ subject: "", text: "", html: "<div>Your verification code is <b>482913</b></div>" });
  assert.equal(code, "482913");
});

// ---- EML 夹具用例（夹具缺失时 skip，不伪造期望值）----

const EML_FIXTURE_DIR = new URL("./fixtures/eml/", import.meta.url);
const EML_CASES = [
  { file: "html-only.eml", expected: "739513", label: "HTML 验证码 (仅 HTML，无纯文本)" },
  { file: "mixed-language.eml", expected: "538388", label: "中英混合登录验证码" },
  { file: "forwarded.eml", expected: "611407", label: "转发邮件验证码" },
  { file: "english-login.eml", expected: "769683", label: "英文登录验证码" },
];
for (const c of EML_CASES) {
  const fixtureUrl = new URL(c.file, EML_FIXTURE_DIR);
  const isMissing = !existsSync(fixtureUrl);
  test(`EML 验证码：${c.label}`, { skip: isMissing ? `EML 夹具缺失：tests/fixtures/eml/${c.file}` : false }, async () => {
    const email = await PostalMime.parse(readFileSync(fixtureUrl, "utf8"));
    const code = extractVerificationCode({ subject: email.subject || "", text: email.text || "", html: email.html || "" });
    assert.equal(code, c.expected);
  });
}

// ---- forward-rules ----

test("parseForwardRules parses JSON array rules and normalizes prefix/email", () => {
  const rules = parseForwardRules('[{"prefix":"VIP","email":" vip@example.com "},{"prefix":"*","email":"all@example.com"}]');
  assert.deepEqual(rules, [
    { prefix: "vip", email: "vip@example.com" },
    { prefix: "*", email: "all@example.com" },
  ]);
});

test("parseForwardRules parses key=value rules and skips invalid entries", () => {
  assert.deepEqual(parseForwardRules("vip=vip@example.com, *=all@example.com, broken=, =none@example.com"), [
    { prefix: "vip", email: "vip@example.com" },
    { prefix: "*", email: "all@example.com" },
  ]);
});

test("parseForwardRules treats empty/disabled/none/[] as no rules", () => {
  for (const raw of [undefined, null, "", "[]", "disabled", "NONE"]) {
    assert.deepEqual(parseForwardRules(raw), []);
  }
});

test("resolveForwardTarget matches prefixes in order with wildcard fallback", () => {
  const rules: ForwardRule[] = [{ prefix: "vip", email: "vip@example.com" }, { prefix: "*", email: "all@example.com" }];
  assert.equal(resolveForwardTarget("VIP.user", rules), "vip@example.com");
  assert.equal(resolveForwardTarget("normal", rules), "all@example.com");
  assert.equal(resolveForwardTarget("normal", [{ prefix: "vip", email: "vip@example.com" }]), null);
  const wildcardFirst: ForwardRule[] = [{ prefix: "*", email: "all@example.com" }, { prefix: "vip", email: "vip@example.com" }];
  assert.equal(resolveForwardTarget("vip", wildcardFirst), "vip@example.com");
  const shortFirst: ForwardRule[] = [{ prefix: "v", email: "v@example.com" }, { prefix: "vip", email: "vip@example.com" }];
  assert.equal(resolveForwardTarget("vip", shortFirst), "v@example.com");
});

// ---- providers/shared ----

test("parseProviderConfig supports single key, key=value pairs and JSON", () => {
  assert.deepEqual(parseProviderConfig("raw-api-key"), {});
  assert.deepEqual(parseProviderConfig("Example.com=k1, other.com=k2"), {
    "example.com": "k1",
    "other.com": "k2",
  });
  assert.deepEqual(parseProviderConfig('{"Example.com":"k1","other.com":"k2"}'), {
    "example.com": "k1",
    "other.com": "k2",
  });
  assert.deepEqual(parseProviderConfig(""), {});
  assert.deepEqual(parseProviderConfig(undefined), {});
});

test("selectKeyForDomain routes single keys, kv pairs and JSON by sender domain", () => {
  assert.equal(selectKeyForDomain("User@Example.com", "raw-api-key"), "raw-api-key");
  assert.equal(selectKeyForDomain("User@Example.com", "example.com=k1,other.org=k2"), "k1");
  assert.equal(selectKeyForDomain("user@missing.org", "example.com=k1"), "");
  assert.equal(selectKeyForDomain("user@other.com", '{"example.com":"k1","other.com":"k2"}'), "k2");
  assert.equal(selectKeyForDomain("", "example.com=k1"), "");
});

test("getConfiguredDomains lists domains only for keyed configs", () => {
  assert.deepEqual(getConfiguredDomains("raw-api-key"), []);
  assert.deepEqual(getConfiguredDomains("example.com=k1,other.com=k2"), ["example.com", "other.com"]);
  assert.deepEqual(getConfiguredDomains('{"example.com":"k1"}'), ["example.com"]);
  assert.deepEqual(getConfiguredDomains(""), []);
});

test("normalizeSendPayload normalizes recipients, fromName and optional fields", () => {
  const payload = normalizeSendPayload({
    from: "sender@example.com",
    fromName: "  Sender Name  ",
    to: "rcpt@example.com",
    cc: "cc@example.com",
    bcc: ["b1@example.com", "b2@example.com"],
    subject: "你好",
    text: "plain",
    html: "<p>html</p>",
    replyTo: "reply@example.com",
    headers: { "X-Test": "1" },
    attachments: [{ filename: "a.txt" }],
    scheduledAt: 1_700_000_000_000,
  });
  assert.equal(payload.from, "Sender Name <sender@example.com>");
  assert.deepEqual(payload.to, ["rcpt@example.com"]);
  assert.deepEqual(payload.cc, ["cc@example.com"]);
  assert.deepEqual(payload.bcc, ["b1@example.com", "b2@example.com"]);
  assert.equal(payload.reply_to, "reply@example.com");
  assert.deepEqual(payload.headers, { "X-Test": "1" });
  assert.deepEqual(payload.attachments, [{ filename: "a.txt" }]);
  assert.equal(payload.scheduled_at, 1_700_000_000_000);
  assert.equal(payload.subject, "你好");
  assert.equal(payload.text, "plain");
  assert.equal(payload.html, "<p>html</p>");
});

test("normalizeSendPayload keeps bare from when fromName is blank and omits empty options", () => {
  const payload = normalizeSendPayload({ from: "sender@example.com", fromName: "   ", to: ["a@example.com"], subject: "s" });
  assert.equal(payload.from, "sender@example.com");
  assert.deepEqual(payload.to, ["a@example.com"]);
  assert.equal("cc" in payload, false);
  assert.equal("reply_to" in payload, false);
  assert.equal("scheduled_at" in payload, false);
  const empty = normalizeSendPayload();
  assert.deepEqual(empty.to, []);
  assert.equal(empty.from, undefined);
});

test("resolveProvider prefers named domain mappings in SendFlare → Resend → Cyberpersons order", () => {
  assert.deepEqual(
    resolveProvider("user@example.com", {
      resendApiKey: "other.com=r1",
      sendflareApiKey: "example.com=s1",
      cyberpersonsApiKey: "example.com=c1",
    }),
    { provider: "sendflare", apiKey: "s1" },
  );
  assert.deepEqual(
    resolveProvider("user@example.com", { resendApiKey: "example.com=r1", cyberpersonsApiKey: "example.com=c1" }),
    { provider: "resend", apiKey: "r1" },
  );
  assert.deepEqual(resolveProvider("user@example.com", { cyberpersonsApiKey: '{"example.com":"c1"}' }), {
    provider: "cyberpersons",
    apiKey: "c1",
  });
});

test("resolveProvider lets named mappings win over single-key fallbacks", () => {
  assert.deepEqual(
    resolveProvider("user@example.com", { sendflareApiKey: "bare-sf-key", cyberpersonsApiKey: "example.com=c1" }),
    { provider: "cyberpersons", apiKey: "c1" },
  );
});

test("resolveProvider falls back to single keys in SendFlare → Resend → Cyberpersons order", () => {
  assert.deepEqual(
    resolveProvider("user@anywhere.test", { resendApiKey: "bare-resend-key", sendflareApiKey: "bare-sf-key" }),
    { provider: "sendflare", apiKey: "bare-sf-key" },
  );
  assert.deepEqual(
    resolveProvider("user@anywhere.test", { cyberpersonsApiKey: "bare-cyber-key", resendApiKey: "bare-resend-key" }),
    { provider: "resend", apiKey: "bare-resend-key" },
  );
  assert.deepEqual(resolveProvider("user@anywhere.test", { cyberpersonsApiKey: "bare-cyber-key" }), {
    provider: "cyberpersons",
    apiKey: "bare-cyber-key",
  });
});

test("resolveProvider reports missing keys and empty sender clearly", () => {
  assert.throws(
    () => resolveProvider("user@example.com", { resendApiKey: "other.com=r1", sendflareApiKey: "other.com=s1" }),
    /未找到域名对应的发件 API Key: example\.com/,
  );
  assert.throws(() => resolveProvider("", { resendApiKey: "k" }), /发件人地址为空/);
});
