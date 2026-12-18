import Icon from "../../components/Icon.tsx";
import AutoRefreshToggle from "../../components/AutoRefreshToggle.tsx";

interface Props {
  address: string;
  messageCount: number;
  sentCount: number;
  folder: "inbox" | "sent";
  canSend: boolean;
  hasForward: boolean;
  isFavorite: boolean;
  autoRefresh: boolean;
  refreshing: boolean;
  onCopy: () => void;
  onOpenSidebar: () => void;
  onSwitchFolder: (folder: "inbox" | "sent") => void;
  onToggleAutoRefresh: (checked: boolean) => void;
  onRefresh: () => void;
  onCompose: () => void;
  onForward: () => void;
  onToggleFavorite: () => void;
  onClear: () => void;
}

export default function WorkbenchMailHeader({
  address,
  messageCount,
  sentCount,
  folder,
  canSend,
  hasForward,
  isFavorite,
  autoRefresh,
  refreshing,
  onCopy,
  onOpenSidebar,
  onSwitchFolder,
  onToggleAutoRefresh,
  onRefresh,
  onCompose,
  onForward,
  onToggleFavorite,
  onClear,
}: Props) {
  return (
    <div className="mail-header">
      <div className="mail-addr-row">
        <button className="btn btn-ghost btn-icon sidebar-toggle" onClick={onOpenSidebar} aria-label="打开邮箱列表">
          <Icon name="menu" />
        </button>
        <span className="mail-addr" title={address}>{address}</span>
        <button className="icon-btn" title="复制地址" aria-label="复制地址" onClick={onCopy}>
          <Icon name="copy" size={15} />
        </button>
      </div>
      <div className="mail-tabs-row">
        <div className="seg" role="tablist">
          <button
            className={folder === "inbox" ? "active" : ""}
            role="tab"
            aria-selected={folder === "inbox"}
            onClick={() => onSwitchFolder("inbox")}
          >
            收件箱 ({messageCount})
          </button>
          <button
            className={folder === "sent" ? "active" : ""}
            role="tab"
            aria-selected={folder === "sent"}
            onClick={() => onSwitchFolder("sent")}
          >
            发件箱 ({sentCount})
          </button>
        </div>
        <span className="spacer" />
        {folder === "inbox" && (
          <AutoRefreshToggle checked={autoRefresh} onChange={onToggleAutoRefresh} />
        )}
        <button className="btn btn-sm" onClick={onRefresh} disabled={refreshing}>
          <Icon name="refresh" size={14} />{refreshing ? "刷新中…" : "刷新"}
        </button>
      </div>
      <div className="mail-actions">
        {canSend && (
          <button className="btn btn-primary btn-sm" onClick={onCompose}>
            <Icon name="send" size={14} />写信
          </button>
        )}
        <button className="btn btn-sm" onClick={onForward}>
          <Icon name="forward" size={14} />转发{hasForward ? " ✓" : ""}
        </button>
        <button className="btn btn-sm" onClick={onToggleFavorite}>
          <Icon name="star" size={14} />{isFavorite ? "已收藏" : "收藏"}
        </button>
        <button className="btn btn-sm" onClick={onClear}>
          <Icon name="trash" size={14} />清空
        </button>
      </div>
    </div>
  );
}
