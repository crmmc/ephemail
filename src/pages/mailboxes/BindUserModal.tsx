import { useMemo, useState } from "react";
import { useDebouncedValue } from "../../hooks/useDebouncedValue.ts";
import { useUsers } from "../../hooks/useUsers.ts";
import { Modal } from "../../components/Modal.tsx";
import type { ManagedMailbox, User } from "../../types.ts";

interface Props {
  mailboxes: ManagedMailbox[];
  onNext: (user: User) => void;
  onClose: () => void;
}

export default function BindUserModal({ mailboxes, onNext, onClose }: Props) {
  const [searchInput, setSearchInput] = useState("");
  const query = useDebouncedValue(searchInput.trim(), 200);
  const usersQuery = useUsers(query);
  const users = useMemo(() => usersQuery.data?.pages.flatMap((page) => page.items) ?? [], [usersQuery.data]);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);

  const visibleUsers = useMemo(() => {
    if (selectedUser === null || users.some((user) => user.id === selectedUser.id)) return users;
    return [selectedUser, ...users];
  }, [users, selectedUser]);
  const selected = selectedUser === null
    ? null
    : (users.find((user) => user.id === selectedUser.id) ?? selectedUser);
  const newly = selected === null
    ? 0
    : mailboxes.filter((mailbox) => mailbox.owner?.id !== selected.id).length;
  const isUnlimited = selected?.role === "admin";
  const remaining = selected === null || isUnlimited
    ? null
    : Math.max(0, selected.mailboxLimit - selected.mailboxCount);
  const overLimit = remaining !== null && newly > remaining;
  const limitText = selected === null
    ? ""
    : isUnlimited
      ? "不限"
      : `${selected.mailboxLimit}`;

  return (
    <Modal
      title="绑定用户"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button
            className="btn btn-primary"
            disabled={selected === null || overLimit}
            onClick={() => { if (selected !== null) onNext(selected); }}
          >
            下一步
          </button>
        </>
      }
    >
      <div className="form-grid">
        <div className="form-row">
          <span className="form-label">邮箱数量</span>
          <span className="form-static">{mailboxes.length} 个</span>
        </div>
        <div className="form-row">
          <label className="form-label" htmlFor="bind-user-search">搜索用户</label>
          <input
            id="bind-user-search"
            className="input"
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="输入用户名筛选"
          />
        </div>
        <div className="form-row">
          <label className="form-label" htmlFor="bind-user-select">绑定用户</label>
          <select
            id="bind-user-select"
            className="select"
            value={selected?.id ?? ""}
            disabled={usersQuery.isPending || visibleUsers.length === 0}
            onChange={(event) => {
              const id = Number(event.target.value);
              setSelectedUser(visibleUsers.find((user) => user.id === id) ?? null);
            }}
          >
            <option value="">{usersQuery.isPending ? "加载中…" : "请选择用户"}</option>
            {visibleUsers.map((user) => (
              <option key={user.id} value={user.id}>
                {user.username}（已绑定 {user.mailboxCount}/{user.role === "admin" ? "不限" : user.mailboxLimit}）
              </option>
            ))}
          </select>
        </div>
        {usersQuery.isError && <div className="form-error">{usersQuery.error.message}</div>}
        {selected !== null && (
          <p className={overLimit ? "form-error" : "form-hint"}>
            目标用户配额：{selected.mailboxCount} / {limitText}；本次需新增绑定 {newly} 个
            {remaining === null
              ? "，管理员不限配额。"
              : overLimit
                ? `，超出配额（最多还可绑定 ${remaining} 个）。`
                : `，绑定后剩余 ${remaining - newly} 个。`}
          </p>
        )}
        <p className="form-hint">
          所选邮箱将统一绑定到该用户：无主邮箱会直接绑定，已归属其他用户的邮箱会转移绑定关系（原用户失去访问权限）。
        </p>
      </div>
    </Modal>
  );
}
