import { useState } from "react";
import { Modal } from "../../components/Modal.tsx";
import type { ManagedMailbox } from "../../types.ts";

export default function MailboxEditModal({ mailbox, defaultViewWindowHours, onSave, onClose }: {
  mailbox: ManagedMailbox;
  defaultViewWindowHours: number;
  onSave: (hours: number | null) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(mailbox.viewWindowHours === null ? "" : String(mailbox.viewWindowHours));
  const [error, setError] = useState("");

  const submit = () => {
    const raw = value.trim();
    if (!raw) {
      onSave(null);
      return;
    }
    const num = Number(raw);
    if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
      setError("请输入不小于 0 的整数（0 表示不限制）");
      return;
    }
    onSave(num);
  };

  return (
    <Modal
      title="编辑邮箱"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={submit}>保存</button>
        </>
      }
    >
      <div className="form-grid">
        <div className="form-row">
          <span className="form-label">邮箱</span>
          <span className="form-static mono">{mailbox.address}</span>
        </div>
        <label className="form-row">
          <span className="form-label">查看窗口</span>
          <input
            className="input"
            type="number"
            min={0}
            value={value}
            onChange={(e) => { setValue(e.target.value); setError(""); }}
            placeholder={`跟随全局默认（${defaultViewWindowHours} 小时）`}
          />
        </label>
        <p className="form-hint">
          仅作用于该邮箱的单独登录（邮箱用户）视角；留空跟随系统设置的全局默认（{defaultViewWindowHours} 小时），填写 0 表示不限制。
        </p>
        {error && <div className="form-error">{error}</div>}
      </div>
    </Modal>
  );
}
