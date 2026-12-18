import { useState } from "react";
import { Modal } from "../../components/Modal.tsx";
import { useUpdateMailboxPassword } from "../../hooks/useSession.ts";
import { useUiState } from "../../state/UiState.tsx";

export default function MailboxPasswordModal({ address, passwordIsDefault, onClose }: {
  address: string;
  passwordIsDefault: boolean;
  onClose: () => void;
}) {
  const updatePassword = useUpdateMailboxPassword();
  const { showToast } = useUiState();
  const [currentPwd, setCurrentPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");
  const [error, setError] = useState("");

  const save = async () => {
    if (updatePassword.isPending) return;
    if (!currentPwd || !newPwd) { setError("请填写当前密码和新密码"); return; }
    if (newPwd.length < 6) { setError("新密码长度至少 6 位"); return; }
    if (newPwd !== confirmPwd) { setError("两次输入的新密码不一致"); return; }
    setError("");
    try {
      await updatePassword.mutateAsync({ currentPassword: currentPwd, newPassword: newPwd });
      showToast("密码已修改");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "密码修改失败");
    }
  };

  return (
    <Modal
      title="修改密码"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={() => { void save(); }} disabled={updatePassword.isPending}>
            {updatePassword.isPending ? "保存中…" : "保存"}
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
          <span className="form-label">当前密码</span>
          <input className="input" type="password" value={currentPwd} onChange={(e) => setCurrentPwd(e.target.value)} />
        </label>
        <label className="form-row">
          <span className="form-label">新密码</span>
          <input className="input" type="password" value={newPwd} onChange={(e) => setNewPwd(e.target.value)} placeholder="至少 6 位" />
        </label>
        <label className="form-row">
          <span className="form-label">确认新密码</span>
          <input className="input" type="password" value={confirmPwd} onChange={(e) => setConfirmPwd(e.target.value)} />
        </label>
        {error && <div className="form-error">{error}</div>}
        {passwordIsDefault && <p className="form-hint">当前未设置密码，默认密码等于邮箱地址。</p>}
      </div>
    </Modal>
  );
}
