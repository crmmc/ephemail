import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DANGEROUS_TAGS,
  DANGEROUS_TAG_NAMES,
  buildCsp,
  isAllowedDataImageUrl,
  isDataUrl,
  isDangerousAttributeName,
  isDangerousTag,
  isDangerousUrl,
  isHttpUrl,
  isLinkAttribute,
  isUrlAttribute,
} from "../src/utils/emailSandboxPolicy.ts";

test("isDangerousTag matches dangerous tags case-insensitively", () => {
  const tags = [
    "script",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "base",
    "meta",
    "link",
    "form",
    "input",
    "button",
    "select",
    "textarea",
    "svg",
    "math",
    "video",
    "audio",
    "source",
    "track",
    "template",
    "noscript",
  ];
  for (const tag of tags) {
    assert.equal(isDangerousTag(tag), true, tag);
    assert.equal(isDangerousTag(tag.toUpperCase()), true, tag);
  }
  assert.equal(isDangerousTag("p"), false);
  assert.equal(isDangerousTag("div"), false);
  assert.equal(isDangerousTag("img"), false);
  assert.equal(isDangerousTag("a"), false);
});

test("DANGEROUS_TAGS selector lists every dangerous tag once", () => {
  const parts = DANGEROUS_TAGS.split(",").map((part) => part.trim());
  for (const tag of DANGEROUS_TAG_NAMES) assert.ok(parts.includes(tag), tag);
  assert.equal(new Set(parts).size, parts.length);
});

test("isDangerousAttributeName blocks event handlers, style and scrub attributes", () => {
  const attributes = [
    "onclick",
    "onerror",
    "onload",
    "style",
    "srcdoc",
    "formaction",
    "action",
    "ping",
    "background",
    "contenteditable",
    "autofocus",
    "srcset",
  ];
  for (const name of attributes) assert.equal(isDangerousAttributeName(name), true, name);
  assert.equal(isDangerousAttributeName("ONERROR"), true);
  assert.equal(isDangerousAttributeName("href"), false);
  assert.equal(isDangerousAttributeName("src"), false);
  assert.equal(isDangerousAttributeName("alt"), false);
});

test("isLinkAttribute only strips navigation attributes on a and area", () => {
  for (const name of ["href", "target", "rel", "download"]) {
    assert.equal(isLinkAttribute("A", name), true, name);
    assert.equal(isLinkAttribute("area", name), true, name);
  }
  assert.equal(isLinkAttribute("a", "title"), false);
  assert.equal(isLinkAttribute("img", "href"), false);
  assert.equal(isLinkAttribute("div", "href"), false);
});

test("isUrlAttribute covers href, src and xlink:href", () => {
  assert.equal(isUrlAttribute("href"), true);
  assert.equal(isUrlAttribute("SRC"), true);
  assert.equal(isUrlAttribute("xlink:href"), true);
  assert.equal(isUrlAttribute("data-src"), false);
});

test("isDangerousUrl detects javascript, vbscript and data:text/html schemes", () => {
  assert.equal(isDangerousUrl("javascript:alert(1)"), true);
  assert.equal(isDangerousUrl("java\nscript:alert(1)"), true);
  assert.equal(isDangerousUrl("vbscript:msgbox(1)"), true);
  assert.equal(isDangerousUrl(" data:text/html;base64,PHNjcmlwdD4="), true);
  assert.equal(isDangerousUrl("https://example.com/path"), false);
  assert.equal(isDangerousUrl("/relative/path"), false);
});

test("isHttpUrl only accepts http and https links", () => {
  assert.equal(isHttpUrl("https://example.com"), true);
  assert.equal(isHttpUrl("HTTP://example.com"), true);
  assert.equal(isHttpUrl("javascript:alert(1)"), false);
  assert.equal(isHttpUrl("mailto:user@example.com"), false);
});

test("data URLs only allow raster image types for inline src", () => {
  assert.equal(isDataUrl("data:image/png;base64,AAAA"), true);
  assert.equal(isDataUrl("https://example.com/pixel.png"), false);
  assert.equal(isAllowedDataImageUrl("data:image/png;base64,AAAA"), true);
  assert.equal(isAllowedDataImageUrl("data:image/jpeg;base64,AAAA"), true);
  assert.equal(isAllowedDataImageUrl("data:image/jpg,AAAA"), true);
  assert.equal(isAllowedDataImageUrl("data:image/gif;base64,AAAA"), true);
  assert.equal(isAllowedDataImageUrl("data:image/webp;base64,AAAA"), true);
  assert.equal(isAllowedDataImageUrl("data:image/avif;base64,AAAA"), true);
  assert.equal(isAllowedDataImageUrl("data:image/bmp;base64,AAAA"), true);
  assert.equal(isAllowedDataImageUrl("data:image/svg+xml;base64,AAAA"), false);
  assert.equal(isAllowedDataImageUrl("data:text/html;base64,AAAA"), false);
});

test("buildCsp blocks scripts and all external resources by default", () => {
  const csp = buildCsp(false);
  assert.ok(csp.includes("default-src 'none'"));
  assert.ok(csp.includes("script-src 'none'"));
  assert.ok(csp.includes("object-src 'none'"));
  assert.ok(csp.includes("frame-src 'none'"));
  assert.ok(csp.includes("connect-src 'none'"));
  assert.ok(csp.includes("form-action 'none'"));
  assert.ok(csp.includes("base-uri 'none'"));
  assert.ok(csp.includes("worker-src 'none'"));
  assert.ok(csp.includes("style-src 'nonce-ephemailsafe'"));
  assert.ok(csp.includes("img-src data:"));
  assert.ok(!csp.includes("https:"));
  assert.ok(!csp.includes("http:"));
});

test("buildCsp allows only remote images when enabled", () => {
  const csp = buildCsp(true);
  assert.ok(csp.includes("img-src data: https: http:"));
  assert.ok(!csp.includes("img-src data:;"));
  assert.ok(csp.includes("script-src 'none'"));
  assert.ok(csp.includes("style-src 'nonce-ephemailsafe'"));
  assert.ok(csp.includes("connect-src 'none'"));
});

test("buildCsp keeps the trusted stylesheet nonce and data font/media allowances", () => {
  assert.equal(
    buildCsp(false),
    "default-src 'none'; script-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'none'; " +
      "connect-src 'none'; form-action 'none'; base-uri 'none'; style-src 'nonce-ephemailsafe'; " +
      "img-src data:; font-src data:; media-src data:",
  );
});
