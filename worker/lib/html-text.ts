/**
 * HTML 转纯文本：收信摘要、发件摘要与验证码提取共用的线性实现。
 */

const SCRIPT_BLOCK_OPEN = /<script/gi;
const SCRIPT_BLOCK_CLOSE = /<\/script>/gi;
const STYLE_BLOCK_OPEN = /<style/gi;
const STYLE_BLOCK_CLOSE = /<\/style>/gi;

/** 去掉 script/style 块，其余标签换成空格；耗时只随长度线性增长。不解码 HTML 实体。 */
export function htmlToText(html: string): string {
  const stripped = stripBlocks(
    stripBlocks(html, SCRIPT_BLOCK_OPEN, SCRIPT_BLOCK_CLOSE),
    STYLE_BLOCK_OPEN,
    STYLE_BLOCK_CLOSE,
  );
  // 排除 < 让每个起点只扫到下一个 < 或 >；原 [^>]+ 遇到没有 > 的 < 会扫到末尾再逐字回溯
  return stripped.replace(/<[^<>]+>/g, " ");
}

// 原 [\s\S]*? 正则在有起始标签但没有闭合标签时，每个起点都扫到末尾；按 lastIndex 推进只扫一遍
function stripBlocks(value: string, open: RegExp, close: RegExp): string {
  let kept = "";
  let cursor = 0;
  for (;;) {
    open.lastIndex = cursor;
    const openMatch = open.exec(value);
    if (!openMatch) break;
    close.lastIndex = openMatch.index + openMatch[0].length;
    const closeMatch = close.exec(value);
    if (!closeMatch) break;
    // 与原正则的 " " 替换一致：块两侧的数字不因剔除而粘连成一个新串
    kept += `${value.slice(cursor, openMatch.index)} `;
    cursor = closeMatch.index + closeMatch[0].length;
  }
  return kept + value.slice(cursor);
}
