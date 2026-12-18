import { useMemo, useState } from "react";
import type { EmailDetail, SentDetail } from "../types.ts";
import { buildSafeEmailDocument } from "../utils/emailSandbox.ts";
import { formatDateTime } from "../utils/format.ts";
import { extractCode } from "../utils/verificationCode.ts";
import Icon from "./Icon.tsx";

interface Props {
  kind: "inbox" | "sent";
  email: EmailDetail | SentDetail;
  onDelete: () => void;
  onDownload?: () => void;
  onBack: () => void;
}

function sentStatusText(status: SentDetail["status"]): string {
  if (status === "delivered") return "已送达";
  if (status === "queued") return "排队中";
  return "已取消";
}

export function ReaderEmpty() {
  return (
    <div className="reader-empty">
      <Icon name="inbox" size={40} />
      <div>从左侧选择一封邮件阅读</div>
    </div>
  );
}

export function ReaderLoading() {
  return (
    <div className="reader-empty">
      <div>邮件加载中…</div>
    </div>
  );
}

export function ReaderError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="reader-empty">
      <div>{message}</div>
      {onRetry && (
        <button className="btn btn-sm" onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  );
}

export default function EmailReader({ kind, email, onDelete, onDownload, onBack }: Props) {
  const [imagesAllowed, setImagesAllowed] = useState(false);
  const inbox = kind === "inbox" ? (email as EmailDetail) : null;
  const sent = kind === "sent" ? (email as SentDetail) : null;
  const statusText = sent ? sentStatusText(sent.status) : "";
  const code = inbox ? inbox.code || extractCode(inbox.text) || extractCode(inbox.html) : "";
  const receivedTime = inbox ? formatDateTime(inbox.receivedAt) : "";
  const sentTime = sent ? formatDateTime(sent.createdAt) : "";
  const safeDoc = useMemo(
    () => (email.html ? buildSafeEmailDocument(email.html, { allowRemoteImages: imagesAllowed }) : ""),
    [email.html, imagesAllowed],
  );

  return (
    <article className="reader">
      <header className="reader-head">
        <div className="reader-head-top">
          <button className="btn btn-sm reader-back" onClick={onBack}>
            <Icon name="back" size={14} />返回
          </button>
          <h1 className="reader-subject">{email.subject}</h1>
        </div>
        <div className="reader-meta">
          {inbox ? (
            <>
              <div className="meta-row">
                <span className="meta-label">发件人</span>
                <span className="meta-value">
                  {inbox.senderName ? `${inbox.senderName} <${inbox.sender}>` : inbox.sender}
                </span>
              </div>
              <div className="meta-row"><span className="meta-label">收件人</span><span className="meta-value">{inbox.to}</span></div>
              <div className="meta-row"><span className="meta-label">时间</span><span className="meta-value">{receivedTime}</span></div>
            </>
          ) : sent ? (
            <>
              <div className="meta-row">
                <span className="meta-label">发件人</span>
                <span className="meta-value">
                  {sent.fromName ? `${sent.fromName} <${sent.mailbox}>` : sent.mailbox}
                </span>
              </div>
              <div className="meta-row"><span className="meta-label">收件人</span><span className="meta-value">{sent.to}</span></div>
              <div className="meta-row"><span className="meta-label">时间</span><span className="meta-value">{sentTime}</span></div>
              <div className="meta-row">
                <span className="meta-label">状态</span>
                <span className="meta-value">
                  <span className="badge badge-ok">{statusText}</span>{" "}
                  <span className="badge badge-muted">{sent.provider}</span>
                </span>
              </div>
            </>
          ) : null}
        </div>
        <div className="reader-actions">
          {code && <span className="badge badge-code">验证码 {code}</span>}
          {kind === "inbox" && onDownload && (
            <button className="btn btn-sm" onClick={onDownload}>
              <Icon name="download" size={14} />下载 EML
            </button>
          )}
          <button className="btn btn-sm btn-danger-ghost" onClick={onDelete}>
            <Icon name="trash" size={14} />删除
          </button>
        </div>
      </header>
      <div className="reader-body">
        {email.html ? (
          <>
            <div className="image-banner">
              <span>
                {imagesAllowed
                  ? "脚本与 CSS 始终禁止 · 仅远程图片已允许"
                  : "脚本与 CSS 已禁止 · 外部资源默认全部阻止"}
              </span>
              <button className="btn btn-sm" onClick={() => setImagesAllowed((v) => !v)}>
                {imagesAllowed ? "阻止图片" : "显示图片"}
              </button>
            </div>
            <iframe
              className="mail-html-frame"
              title="邮件正文"
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={safeDoc}
            />
          </>
        ) : (
          <pre className="mail-text">{email.text || email.preview || ""}</pre>
        )}
      </div>
    </article>
  );
}
