import { useState } from "react";
import { useUpdateMailbox } from "../hooks/useMailboxes.ts";
import { useUiState } from "../state/UiState.tsx";
import { Modal } from "./Modal.tsx";

export default function ForwardModal({ mailboxId, address, forwardTo, onClose, onSaved }: {
  mailboxId: number;
  address: string;
  forwardTo: string | null;
  onClose: () => void;
  onSaved?: (forwardTo: string | null) => void;
}) {
  const updateMailbox = useUpdateMailbox();
  const { showToast } = useUiState();
  const [value, setValue] = useState(forwardTo ?? "");
  const [error, setError] = useState("");

  const save = async (target: string | null) => {
    if (updateMailbox.isPending) return;
    setError("");
    try {
      await updateMailbox.mutateAsync({ id: mailboxId, patch: { forwardTo: target } });
      onSaved?.(target);
      showToast(target ? "转发地址已更新" : "已清除转发设置");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    }
  };

  const submit = () => {
    const target = value.trim();
    if (target && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setError("转发地址格式不正确");
      return;
    }
    void save(target || null);
  };

  return (
    <Modal
      title="转发设置"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost push-left" onClick={() => { void save(null); }} disabled={!forwardTo || updateMailbox.isPending}>
            清除转发
          </button>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={submit} disabled={updateMailbox.isPending}>保存</button>
        </>
      }
    >
      <div className="form-grid">
        <div className="form-row">
          <span className="form-label">邮箱</span>
          <span className="form-static mono">{address}</span>
        </div>
        <label className="form-row">
          <span className="form-label">转发到</span>
          <input className="input" value={value} onChange={(e) => setValue(e.target.value)} placeholder="dest@example.com" />
        </label>
        <p className="form-hint">
          收到的邮件会同时保留在收件箱并自动转发到该地址（目标地址需先在 Cloudflare Email Routing 中验证）。
        </p>
        {error && <div className="form-error">{error}</div>}
      </div>
    </Modal>
  );
}
