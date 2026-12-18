import {
  DANGEROUS_TAGS,
  buildCsp,
  isAllowedDataImageUrl,
  isDataUrl,
  isDangerousAttributeName,
  isDangerousUrl,
  isHttpUrl,
  isLinkAttribute,
  isUrlAttribute,
} from "./emailSandboxPolicy.ts";

/**
 * 将邮件 HTML 转成安全的隔离文档：
 * 1. 清洗危险标签、事件属性和危险链接；
 * 2. 移除邮件全部 CSS（style 标签与 style 属性），只保留沙箱自带的受信任基础样式；
 * 3. 通过 CSP 禁止脚本与一切外部资源（仅允许显示图片时放开远程图片）；
 * 4. 外层 iframe 使用 sandbox=""（无任何权限）再兜底一层。
 */
export function buildSafeEmailDocument(html: string, { allowRemoteImages }: { allowRemoteImages: boolean }): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");

  doc.querySelectorAll("style").forEach((el) => el.remove());

  doc.body.querySelectorAll(DANGEROUS_TAGS).forEach((el) => el.remove());

  doc.body.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim();
      if (isDangerousAttributeName(name)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (isLinkAttribute(el.tagName, name)) {
        if (name === "href" && isHttpUrl(value)) el.setAttribute("title", value);
        el.removeAttribute(attr.name);
        continue;
      }
      if (isUrlAttribute(name) && isDangerousUrl(value)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === "src" && isDataUrl(value) && !isAllowedDataImageUrl(value)) {
        el.removeAttribute(attr.name);
      }
    }
  });

  const csp = buildCsp(allowRemoteImages);

  return (
    "<!doctype html>" +
    `<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style nonce="ephemailsafe">html,body{margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif;font-size:14px;line-height:1.65;color:#1f2328;background:#fff;word-break:break-word}img{max-width:100%;height:auto}</style>` +
    `</head><body>${doc.body.innerHTML}</body></html>`
  );
}
