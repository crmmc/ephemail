/**
 * 前端兜底验证码提取。
 * 后端 verification_code 为空时由邮件详情/列表调用。
 */
// 退化输入（如正文全为 a）会让正则耗时随长度平方增长；验证码不会出现在长文本尾部，进入正则前先截断
export const VERIFICATION_CODE_INPUT_LIMIT = 20_000;

export function extractCode(text: string | null | undefined): string {
  if (!text) return "";

  // 先剔除 HTML 标签、邮箱地址与 URL，避免其中的数字串被兜底规则误判
  const source = String(text)
    .slice(0, VERIFICATION_CODE_INPUT_LIMIT)
    // 排除 < 让每个起点只扫到下一个 < 或 >；原 [^>]* 遇到没有 > 的 < 会扫到末尾再逐字回溯
    .replace(/<[^<>]*>/g, " ")
    // 起始边界让引擎只在连续串的起点尝试，否则一长串不含 @ 的字符会触发平方级回溯
    .replace(/(?<![A-Za-z0-9._%+'-])[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bwww\.\S+/gi, " ");

  const keywords =
    "(?:验证码|校验码|激活码|one[-\\s]?time\\s+code|verification\\s+code|security\\s+code|two[-\\s]?factor|2fa|otp|login\\s+code|code)";
  const notFollowAlnum = "(?![0-9A-Za-z])";

  // 1) 关键词附近的 4-8 位纯数字
  let match = source.match(
    new RegExp(
      `${keywords}[^0-9A-Za-z]{0,20}(?:is(?:\\s*[:：])?|[:：]|为|是)?[^0-9A-Za-z]{0,10}(\\d{4,8})${notFollowAlnum}`,
      "i",
    ),
  );
  if (match) return match[1];

  // 2) 关键词附近的空格/横杠分隔数字（兼容 8 8 2 9 1 3、458-291、12 34 56 分组写法）
  match = source.match(
    new RegExp(
      `${keywords}[^0-9A-Za-z]{0,20}(?:is(?:\\s*[:：])?|[:：]|为|是)?[^0-9A-Za-z]{0,10}(\\d+(?:[ \\t-]\\d+)+)`,
      "i",
    ),
  );
  if (match) {
    const digits = match[1].replace(/\D/g, "");
    if (digits.length >= 4 && digits.length <= 8) return digits;
  }

  // 3) 关键词附近的 4-8 位字母数字混合
  match = source.match(
    new RegExp(
      `${keywords}[^0-9A-Za-z]{0,40}((?=[0-9A-Za-z]*\\d)[0-9A-Za-z]{4,8})${notFollowAlnum}`,
      "i",
    ),
  );
  if (match) return match[1];

  // 4) 兜底：独立成词的 6 位数字（避开邮箱、URL、版本号、时间戳）
  match = source.match(/(?<![\w@.:/-])(\d{6})(?![\w@.:/-])/);
  if (match) return match[1];

  // 5) 空格/横杠分隔的 6-8 位数字
  match = source.match(/(?<![\w@.:/-])(\d(?:[ \t-]\d){5,7})(?![\w@.:/-])/);
  if (match) {
    const digits = match[1].replace(/\D/g, "");
    if (digits.length >= 4 && digits.length <= 8) return digits;
  }

  return "";
}
