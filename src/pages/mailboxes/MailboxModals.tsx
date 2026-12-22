import { useState } from "react";
import { Modal } from "../../components/Modal.tsx";

export function ForwardTargetModal({ title, initial, allowClear = true, onSave, onClose }: {
  title: string;
  initial: string;
  allowClear?: boolean;
  onSave: (target: string | null) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");

  const submit = () => {
    const target = value.trim();
    if (target && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setError("邮箱格式不正确");
      return;
    }
    onSave(target || null);
  };

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost push-left" disabled={!allowClear} onClick={() => onSave(null)}>清除转发</button>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={submit}>保存</button>
        </>
      }
    >
      <div className="form-grid">
        <label className="form-row">
          <span className="form-label">转发到</span>
          <input
            className="input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="dest@example.com"
            autoFocus
            onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
          />
        </label>
        {error && <div className="form-error">{error}</div>}
      </div>
    </Modal>
  );
}

export function ChangePasswordModal({ address, onSave, onClose }: {
  address: string;
  onSave: (password: string) => Promise<void>;
  onClose: () => void;
}) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    if (saving) return;
    if (password.length < 6) { setError("密码长度至少 6 位"); return; }
    setSaving(true);
    try {
      await onSave(password);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="修改邮箱密码"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={() => { void submit(); }} disabled={saving}>
            {saving ? "保存中…" : "保存"}
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="form-row">
          <span className="form-label">邮箱</span>
          <span className="form-static mono">{address}</span>
        </div>
        <label className="form-row">
          <span className="form-label">新密码</span>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="至少 6 位"
            autoFocus
          />
        </label>
        {error && <div className="form-error">{error}</div>}
      </div>
    </Modal>
  );
}
