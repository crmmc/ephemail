import { useState, type FormEvent } from "react";
import { useSendEmail } from "../hooks/useSent.ts";
import { useUiState } from "../state/UiState.tsx";
import Icon from "./Icon.tsx";
import { Modal } from "./Modal.tsx";

export default function ComposeModal({ address, onClose }: { address: string; onClose: () => void }) {
  const sendMutation = useSendEmail();
  const { showToast } = useUiState();
  const [fromName, setFromName] = useState("");
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState("");

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (sendMutation.isPending) return;
    if (!to.trim()) { setError("请填写收件人"); return; }
    if (!subject.trim()) { setError("请填写主题"); return; }
    if (!body.trim()) { setError("请填写邮件内容"); return; }
    setError("");
    try {
      await sendMutation.mutateAsync({
        from: address,
        fromName: fromName.trim() === "" ? null : fromName.trim(),
        to: to.trim(),
        subject: subject.trim(),
        text: body,
      });
      showToast("邮件已发送");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "发送失败");
    }
  };

  return (
    <Modal
      title="写邮件"
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>取消</button>
          <button className="btn btn-primary" type="submit" form="compose-form" disabled={sendMutation.isPending}>
            <Icon name="send" size={14} />{sendMutation.isPending ? "发送中…" : "发送"}
          </button>
        </>
      }
    >
      <form id="compose-form" className="form-grid" onSubmit={submit}>
        <div className="form-row">
          <span className="form-label">发件人</span>
          <span className="form-static mono">{address}</span>
        </div>
        <label className="form-row">
          <span className="form-label">发件名称</span>
          <input className="input" value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="可选" />
        </label>
        <label className="form-row">
          <span className="form-label">收件人 *</span>
          <input className="input" value={to} onChange={(e) => setTo(e.target.value)} placeholder="foo@example.com, bar@example.com" />
        </label>
        <label className="form-row">
          <span className="form-label">主题 *</span>
          <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="邮件主题" />
        </label>
        <label className="form-row">
          <span className="form-label">内容</span>
          <textarea className="textarea" rows={8} value={body} onChange={(e) => setBody(e.target.value)} placeholder="请输入邮件内容" />
        </label>
        {error && <div className="form-error">{error}</div>}
      </form>
    </Modal>
  );
}
