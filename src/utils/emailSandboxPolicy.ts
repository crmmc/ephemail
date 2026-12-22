export const DANGEROUS_TAG_NAMES = [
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
  // 脚本关闭时内容按标记解析，重新解析时 </noscript> 会提前闭合，把后面的文本变成真实元素。
  "noscript",
] as const;

export const DANGEROUS_TAGS = DANGEROUS_TAG_NAMES.join(", ");

const DANGEROUS_TAG_SET: ReadonlySet<string> = new Set<string>(DANGEROUS_TAG_NAMES);

const DANGEROUS_ATTRIBUTE_NAMES = new Set([
  "style",
  "srcdoc",
  "formaction",
  "action",
  "ping",
  "background",
  "contenteditable",
  "autofocus",
  "srcset",
]);

const LINK_ATTRIBUTE_NAMES = new Set(["href", "target", "rel", "download"]);
const URL_ATTRIBUTE_NAMES = new Set(["href", "src", "xlink:href"]);
const BAD_URL = /(javascript|vbscript|data:text\/html)/i;
const ALLOWED_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|avif|bmp)[;,]/;

export function isDangerousTag(tagName: string): boolean {
  return DANGEROUS_TAG_SET.has(tagName.trim().toLowerCase());
}

export function isDangerousAttributeName(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  return normalized.startsWith("on") || DANGEROUS_ATTRIBUTE_NAMES.has(normalized);
}

export function isLinkAttribute(tagName: string, name: string): boolean {
  const tag = tagName.trim().toUpperCase();
  return (tag === "A" || tag === "AREA") && LINK_ATTRIBUTE_NAMES.has(name.trim().toLowerCase());
}

export function isUrlAttribute(name: string): boolean {
  return URL_ATTRIBUTE_NAMES.has(name.trim().toLowerCase());
}

export function isDangerousUrl(value: string): boolean {
  return BAD_URL.test(value.replace(/\s+/g, ""));
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

export function isDataUrl(value: string): boolean {
  return /^data:/i.test(value.trim());
}

export function isAllowedDataImageUrl(value: string): boolean {
  return ALLOWED_DATA_IMAGE.test(value.trim());
}

export function buildCsp(allowRemoteImages: boolean): string {
  const imgSrc = allowRemoteImages ? "img-src data: https: http:" : "img-src data:";
  return [
    "default-src 'none'",
    "script-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "style-src 'nonce-ephemailsafe'",
    imgSrc,
    "font-src data:",
    "media-src data:",
  ].join("; ");
}
