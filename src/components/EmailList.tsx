import type { ListItem } from "../types.ts";
import Icon from "./Icon.tsx";

export default function EmailList({ items, selectedId, onSelect, emptyText, hasMore = false, loadingMore = false, onLoadMore }: {
  items: ListItem[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  emptyText: string;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}) {
  if (items.length === 0) {
    return (
      <div className="mail-list">
        <div className="empty-state">
          <Icon name="inbox" size={36} />
          <div>{emptyText}</div>
        </div>
      </div>
    );
  }
  return (
    <div className="mail-list">
      {items.map((item) => {
        const unread = item.isRead === false;
        return (
          <button
            key={item.id}
            type="button"
            className={`mail-item${item.id === selectedId ? " active" : ""}`}
            onClick={() => onSelect(item.id)}
          >
            <div className="mail-item-top">
              <span className={`unread-dot${unread ? " show" : ""}`} />
              <span className={`mail-sender${unread ? " unread" : ""}`}>{item.title}</span>
              {item.code && <span className="badge badge-code">{item.code}</span>}
              <span className="mail-time">{item.time}</span>
            </div>
            <div className={`mail-subject${unread ? " unread" : ""}`}>{item.subject}</div>
            <div className="mail-preview">{item.preview}</div>
          </button>
        );
      })}
      {hasMore && onLoadMore && (
        <div className="mail-list-more">
          <button className="btn btn-sm btn-ghost" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? "加载中…" : "加载更早邮件"}
          </button>
        </div>
      )}
    </div>
  );
}
