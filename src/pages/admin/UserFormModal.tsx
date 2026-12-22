import { useState, type FormEvent } from "react";
import { Modal } from "../../components/Modal.tsx";
import type { User } from "../../types.ts";

export interface UserFormValues {
  username: string;
  password: string;
  mailboxLimit: number;
  canSend: boolean;
}

interface Props {
  mode: "create" | "edit";
  user?: User;
  onClose: () => void;
  onSave: (values: UserFormValues) => Promise<void>;
  onDelete?: () => void;
}

export default function UserFormModal({ mode, user, onClose, onSave, onDelete }: Props) {
  const isAdminEdit = mode === "edit" && user?.role === "admin";
  const [username, setUsername] = useState(user?.username ?? "");
  const [password, setPassword] = useState("");
  const [mailboxLimit, setMailboxLimit] = useState(user?.mailboxLimit ?? 10);
  const [canSend, setCanSend] = useState(user?.canSend ?? false);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (submitting) return;
    const trimmedUsername = username.trim().toLowerCase();
    if (!isAdminEdit && !trimmedUsername) {
      setError("用户名不能为空");
      return;
    }
    if (mode === "create" && password.length < 6) {
      setError("密码长度至少 6 位");
      return;
    }
    if (mode === "edit" && password !== "" && password.length < 6) {
      setError("密码长度至少 6 位");
      return;
    }
    if (isAdminEdit && password.length < 6) {
      setError("请输入至少 6 位的新密码");
      return;
    }
    if (!isAdminEdit && (!Number.isSafeInteger(mailboxLimit) || mailboxLimit < 0)) {
      setError("邮箱上限必须为非负整数");
      return;
    }
    setError("");
    setSubmitting(true);
    try {
      await onSave({
        username: isAdminEdit ? (user?.username ?? "") : trimmedUsername,
        password,
        mailboxLimit: Number.isSafeInteger(mailboxLimit) ? mailboxLimit : 0,
        canSend,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
      setSubmitting(false);
    }
  };

  const title = mode === "create" ? "创建用户" : isAdminEdit ? "修改管理员密码" : "编辑用户";

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          {mode === "edit" && onDelete && (
            <button className="btn btn-danger-ghost push-left" onClick={onDelete}>删除用户</button>
          )}
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn btn-primary" onClick={() => { void submit(); }} disabled={submitting}>
            {submitting ? "保存中…" : mode === "create" ? "创建" : "保存"}
          </button>
        </>
      }
    >
      <form className="form-grid" onSubmit={submit}>
        {isAdminEdit ? (
          <div className="form-row">
            <span className="form-label">用户名</span>
            <span className="form-static mono">{user?.username ?? ""}</span>
          </div>
        ) : (
          <div className="form-row">
            <label className="form-label" htmlFor="user-form-username">用户名</label>
            <input
              id="user-form-username"
              className="input"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="字母 / 数字"
              autoFocus
            />
          </div>
        )}
        <div className="form-row">
          <label className="form-label" htmlFor="user-form-password">
            {mode === "create" ? "密码" : "新密码"}
          </label>
          <input
            id="user-form-password"
            className="input"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={mode === "create" || isAdminEdit ? "至少 6 位" : "留空则不修改"}
          />
        </div>
        {mode === "edit" && !isAdminEdit && password !== "" && (
          <p className="form-hint">保存后该用户的全部 API 密钥会被吊销。</p>
        )}
        {!isAdminEdit && (
          <>
            <div className="form-row">
              <label className="form-label" htmlFor="user-form-limit">邮箱上限</label>
              <input
                id="user-form-limit"
                className="input"
                type="number"
                min={0}
                value={mailboxLimit}
                onChange={(event) => setMailboxLimit(Number(event.target.value))}
              />
            </div>
            <div className="form-row">
              <span className="form-label">发信权限</span>
              <label className="check-form-row">
                <input
                  type="checkbox"
                  checked={canSend}
                  onChange={(event) => setCanSend(event.target.checked)}
                />
                <span>允许发信</span>
              </label>
            </div>
          </>
        )}
        {isAdminEdit && <p className="form-hint">管理员账号不可删除、用户名不可修改，仅可修改密码。保存后需要重新登录，你的全部 API 密钥会被吊销。</p>}
        {error && <div className="form-error">{error}</div>}
      </form>
    </Modal>
  );
}
