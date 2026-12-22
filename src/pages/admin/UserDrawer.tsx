import Icon from "../../components/Icon.tsx";
import { ConfirmDialog, Drawer } from "../../components/Modal.tsx";
import type { User } from "../../types.ts";
import { useUserDrawer } from "./useUserDrawer.ts";

export default function UserDrawer({ user, onClose }: { user: User; onClose: () => void }) {
  const drawer = useUserDrawer(user);
  const limitText = user.role === "admin" ? "不限" : String(user.mailboxLimit);

  return (
    <>
      <Drawer
        title={`${user.username} 的邮箱`}
        subtitle={`已分配 ${user.mailboxCount} / ${limitText}`}
        onClose={onClose}
      >
        <div className="drawer-add">
          <div className="section-title">分配邮箱</div>
          <textarea
            className="textarea"
            rows={3}
            value={drawer.addressesText}
            onChange={(event) => drawer.updateAddressesText(event.target.value)}
            placeholder={"name@example.com\nname2@example.com"}
            aria-label="分配邮箱地址"
          />
          <div className="drawer-assign-actions">
            <p className="form-hint">
              仅分配已存在的邮箱，不存在的邮箱不会自动创建；已属于其他用户的邮箱不会自动转移，超出配额或失败的邮箱会列出原因。
            </p>
            <button
              className="btn btn-primary btn-sm"
              onClick={() => { void drawer.assign(); }}
              disabled={drawer.isAssigning}
            >
              <Icon name="plus" size={14} />{drawer.isAssigning ? "分配中…" : "分配"}
            </button>
          </div>
          {drawer.assignError && <div className="form-error">{drawer.assignError}</div>}
          {drawer.assignSummary && <p className="form-hint">{drawer.assignSummary}</p>}
          {drawer.assignFailures.length > 0 && (
            <div className="gen-result gen-result-warn">
              <div className="gen-result-title">以下 {drawer.assignFailures.length} 个地址分配失败</div>
              <ul className="gen-result-failed">
                {drawer.assignFailures.map((item) => (
                  <li key={item.address}>
                    <code>{item.address}</code>
                    <span>{item.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className="drawer-list">
          <div className="section-title">已分配邮箱</div>
          {drawer.mailboxesQuery.isPending && <div className="history-empty">加载中…</div>}
          {drawer.mailboxesQuery.isError && <div className="form-error">{drawer.mailboxesQuery.error.message}</div>}
          {!drawer.mailboxesQuery.isPending && !drawer.mailboxesQuery.isError && drawer.mailboxes.length === 0 && (
            <div className="history-empty">该用户还没有分配邮箱</div>
          )}
          {drawer.mailboxes.map((mailbox) => (
            <div key={mailbox.id} className="drawer-item">
              <span className="mono ellipsis" title={mailbox.address}>{mailbox.address}</span>
              <button
                className="btn btn-sm btn-danger-ghost"
                onClick={() => drawer.setUnbindTarget(mailbox)}
              >
                解绑
              </button>
            </div>
          ))}
          {drawer.mailboxesQuery.hasNextPage && (
            <button
              className="btn btn-sm"
              onClick={drawer.loadMore}
              disabled={drawer.mailboxesQuery.isFetchingNextPage}
            >
              {drawer.mailboxesQuery.isFetchingNextPage ? "加载中…" : "加载更多"}
            </button>
          )}
        </div>
      </Drawer>
      {drawer.unbindTarget && (
        <ConfirmDialog
          title="解绑邮箱"
          message={`确定解除 ${drawer.unbindTarget.address} 与该用户的绑定？邮箱和邮件保留并变回无主邮箱；该邮箱的登录密码、已登录会话与转发设置会一并清除。`}
          confirmText="解绑"
          onConfirm={() => {
            const target = drawer.unbindTarget;
            if (target !== null) void drawer.confirmUnbind(target);
          }}
          onClose={() => drawer.setUnbindTarget(null)}
        />
      )}
    </>
  );
}
