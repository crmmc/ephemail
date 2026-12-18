export const API_ENDPOINTS: ReadonlyArray<readonly [string, string, string]> = [
  ["GET", "/api/v1/domains", "获取可用邮箱域名列表"],
  ["POST", "/api/v1/mailboxes", "创建或认领邮箱（随机 / 指定 local）"],
  ["GET", "/api/v1/mailboxes", "获取当前 Key 所属用户的邮箱列表"],
  ["DELETE", "/api/v1/mailboxes?address=", "删除当前用户名下的邮箱（同时清理邮件与原始 EML）"],
  ["GET", "/api/v1/emails?mailbox=&after_id=&limit=", "增量获取邮件与验证码，不触发已读写入"],
  ["GET", "/api/v1/wait?mailbox=&after_id=&timeout=25", "长轮询等待新邮件或验证码，超时返回空"],
  ["GET", "/api/v1/emails/:id", "获取邮件正文详情"],
  ["GET", "/api/v1/emails/:id/raw", "下载原始 EML 文件（base64 信封）"],
  ["DELETE", "/api/v1/emails/:id", "删除单封邮件"],
  ["DELETE", "/api/v1/emails?mailbox=", "清空指定邮箱的全部邮件"],
];
