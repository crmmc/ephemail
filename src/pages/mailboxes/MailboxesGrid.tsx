import Icon from "../../components/Icon.tsx";
import type { ManagedMailbox } from "../../types.ts";

interface Props {
  items: ManagedMailbox[];
  selected: Set<number>;
  showOwner: boolean;
  canPin: (mailbox: ManagedMailbox) => boolean;
  emptyText: string;
  onToggle: (id: number) => void;
  onPin: (mailbox: ManagedMailbox) => void;
  onEdit: (mailbox: ManagedMailbox) => void;
  onForward: (mailbox: ManagedMailbox) => void;
  onPassword: (mailbox: ManagedMailbox) => void;
  onReset: (mailbox: ManagedMailbox) => void;
  onDelete: (mailbox: ManagedMailbox) => void;
}

export default function MailboxesGrid({
  items,
  selected,
  showOwner,
  canPin,
  emptyText,
  onToggle,
  onPin,
  onEdit,
  onForward,
  onPassword,
  onReset,
  onDelete,
}: Props) {
  if (items.length === 0) {
    return <div className="empty-state">{emptyText}</div>;
  }

  return (
    <div className="mb-grid">
      {items.map((mailbox) => (
        <div key={mailbox.id} className={`mb-card${selected.has(mailbox.id) ? " selected" : ""}`}>
          <div className="mb-card-head">
            <input
              type="checkbox"
              checked={selected.has(mailbox.id)}
              onChange={() => onToggle(mailbox.id)}
              aria-label={`选择 ${mailbox.address}`}
            />
            <code className="inline-code" title={mailbox.address}>{mailbox.address}</code>
          </div>
          <div className="mb-card-badges">
            <span className={`badge ${mailbox.canLogin ? "badge-ok" : "badge-muted"}`}>
              {mailbox.canLogin ? "可登录" : "禁止登录"}
            </span>
            {mailbox.passwordIsDefault && <span className="badge badge-warn">未设密码</span>}
            {mailbox.isPinned && <span className="badge badge-blue">置顶</span>}
            {mailbox.isFavorite && <span className="badge badge-warn">收藏</span>}
          </div>
          {showOwner && (
            <div className="mb-card-meta">
              所属用户：
              {mailbox.owner
                ? <span className="owner-name">{mailbox.owner.username}</span>
                : <span className="faint">无主邮箱</span>}
            </div>
          )}
          <div className="mb-card-meta">转发：{mailbox.forwardTo ?? "—"}</div>
          <div className="mb-card-actions">
            {canPin(mailbox) && (
              <button
                className="btn btn-sm btn-ghost"
                title={mailbox.isPinned ? "取消置顶" : "置顶"}
                aria-label={mailbox.isPinned ? `取消置顶 ${mailbox.address}` : `置顶 ${mailbox.address}`}
                onClick={() => onPin(mailbox)}
              >
                <Icon name="pin" size={13} />
              </button>
            )}
            <button className="btn btn-sm" onClick={() => onEdit(mailbox)}>编辑</button>
            <button className="btn btn-sm" onClick={() => onForward(mailbox)}>转发</button>
            <button className="btn btn-sm" onClick={() => onPassword(mailbox)}>改密</button>
            <button className="btn btn-sm" onClick={() => onReset(mailbox)}>重置</button>
            <button className="btn btn-sm btn-danger-ghost" onClick={() => onDelete(mailbox)}>删除</button>
          </div>
        </div>
      ))}
    </div>
  );
}
