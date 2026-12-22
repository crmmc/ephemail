import Icon from "../../components/Icon.tsx";
import type { ManagedMailbox } from "../../types.ts";
import { formatDateTime } from "../../utils/format.ts";

interface Props {
  items: ManagedMailbox[];
  selected: Set<number>;
  showOwner: boolean;
  canPin: (mailbox: ManagedMailbox) => boolean;
  emptyText: string;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onToggle: (id: number) => void;
  onToggleAll: () => void;
  onPin: (mailbox: ManagedMailbox) => void;
  onEdit: (mailbox: ManagedMailbox) => void;
  onForward: (mailbox: ManagedMailbox) => void;
  onPassword: (mailbox: ManagedMailbox) => void;
  onReset: (mailbox: ManagedMailbox) => void;
  onDelete: (mailbox: ManagedMailbox) => void;
}

export default function MailboxesTable({
  items,
  selected,
  showOwner,
  canPin,
  emptyText,
  hasMore,
  loadingMore,
  onLoadMore,
  onToggle,
  onToggleAll,
  onPin,
  onEdit,
  onForward,
  onPassword,
  onReset,
  onDelete,
}: Props) {
  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id));
  const columnCount = showOwner ? 7 : 6;

  return (
    <div className="panel-box">
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th className="col-check">
                <input type="checkbox" checked={allSelected} onChange={onToggleAll} aria-label="全选" />
              </th>
              <th>邮箱地址</th>
              {showOwner && <th>所属用户</th>}
              <th>状态</th>
              <th>转发到</th>
              <th>创建时间</th>
              <th className="col-actions">操作</th>
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr><td colSpan={columnCount} className="table-empty">{emptyText}</td></tr>
            )}
            {items.map((mailbox) => (
              <tr key={mailbox.id}>
                <td className="col-check">
                  <input
                    type="checkbox"
                    checked={selected.has(mailbox.id)}
                    onChange={() => onToggle(mailbox.id)}
                    aria-label={`选择 ${mailbox.address}`}
                  />
                </td>
                <td>
                  <div className="addr-cell">
                    <code className="inline-code">{mailbox.address}</code>
                    {mailbox.isPinned && <span className="mini-flag" title="已置顶"><Icon name="pin" size={12} /></span>}
                    {mailbox.isFavorite && <span className="mini-flag star" title="已收藏"><Icon name="star" size={12} /></span>}
                  </div>
                </td>
                {showOwner && (
                  <td>
                    {mailbox.owner
                      ? <span className="owner-name">{mailbox.owner.username}</span>
                      : <span className="faint">无主邮箱</span>}
                  </td>
                )}
                <td>
                  <span className={`badge ${mailbox.canLogin ? "badge-ok" : "badge-muted"}`}>
                    {mailbox.canLogin ? "可登录" : "禁止登录"}
                  </span>
                  {mailbox.passwordIsDefault && <span className="badge badge-warn">未设密码</span>}
                </td>
                <td>
                  {mailbox.forwardTo
                    ? <span className="mono small" title={mailbox.forwardTo}>{mailbox.forwardTo}</span>
                    : <span className="faint">—</span>}
                </td>
                <td className="muted">{formatDateTime(mailbox.createdAt)}</td>
                <td className="col-actions">
                  <div className="row-actions">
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
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-foot">
        <span className="muted">已加载 {items.length} 个邮箱</span>
        {hasMore && (
          <button className="btn btn-sm" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? "加载中…" : "加载更多"}
          </button>
        )}
      </div>
    </div>
  );
}
