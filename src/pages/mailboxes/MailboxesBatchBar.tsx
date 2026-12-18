interface Props {
  selectedCount: number;
  isAdmin: boolean;
  selectedHasOwner: boolean;
  allSelectedOwned: boolean;
  isBatchPending: boolean;
  onBind: () => void;
  onUnbind: () => void;
  onAllow: () => void;
  onDeny: () => void;
  onFavorite: () => void;
  onUnfavorite: () => void;
  onForward: () => void;
  onClearForward: () => void;
  onClearSelection: () => void;
}

export default function MailboxesBatchBar({
  selectedCount,
  isAdmin,
  selectedHasOwner,
  allSelectedOwned,
  isBatchPending,
  onBind,
  onUnbind,
  onAllow,
  onDeny,
  onFavorite,
  onUnfavorite,
  onForward,
  onClearForward,
  onClearSelection,
}: Props) {
  return (
    <div className="batch-bar">
      <span className="batch-count">已选 {selectedCount} 项</span>
      {isAdmin && (
        <>
          <button className="btn btn-sm" onClick={onBind}>绑定用户</button>
          <button
            className="btn btn-sm"
            disabled={!selectedHasOwner || isBatchPending}
            title={selectedHasOwner ? undefined : "所选邮箱均为无主邮箱"}
            onClick={onUnbind}
          >
            解绑
          </button>
        </>
      )}
      <button className="btn btn-sm" disabled={isBatchPending} onClick={onAllow}>放行登录</button>
      <button className="btn btn-sm" disabled={isBatchPending} onClick={onDeny}>禁止登录</button>
      <button
        className="btn btn-sm"
        disabled={!allSelectedOwned || isBatchPending}
        title={allSelectedOwned ? undefined : "仅可收藏当前用户名下的邮箱"}
        onClick={onFavorite}
      >
        收藏
      </button>
      <button
        className="btn btn-sm"
        disabled={!allSelectedOwned || isBatchPending}
        title={allSelectedOwned ? undefined : "仅可收藏当前用户名下的邮箱"}
        onClick={onUnfavorite}
      >
        取消收藏
      </button>
      <button className="btn btn-sm" disabled={isBatchPending} onClick={onForward}>设置转发</button>
      <button className="btn btn-sm" disabled={isBatchPending} onClick={onClearForward}>清除转发</button>
      {!allSelectedOwned && <span className="muted small">仅本人名下邮箱可收藏</span>}
      <span className="spacer" />
      <button className="btn btn-sm btn-ghost" onClick={onClearSelection}>取消选择</button>
    </div>
  );
}
