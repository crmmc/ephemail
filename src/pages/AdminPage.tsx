import { Navigate } from "react-router";
import Icon from "../components/Icon.tsx";
import { ConfirmDialog } from "../components/Modal.tsx";
import { formatDateTime } from "../utils/format.ts";
import UserDrawer from "./admin/UserDrawer.tsx";
import UserFormModal from "./admin/UserFormModal.tsx";
import { useAdminPage } from "./admin/useAdminPage.ts";

export default function AdminPage() {
  const page = useAdminPage();
  if (!page.isAdmin) return <Navigate to="/" replace />;

  return (
    <div className="page-container">
      <div className="page-head">
        <h1>用户管理</h1>
        <div className="page-actions">
          <button className="btn" onClick={() => { void page.refresh(); }}>
            <Icon name="refresh" size={14} />刷新
          </button>
          <button className="btn btn-primary" onClick={() => page.setForm({ mode: "create" })}>
            <Icon name="plus" size={14} />创建用户
          </button>
        </div>
      </div>

      <div className="stats-grid">
        {page.statsCards.map((card) => (
          <div key={card.label} className="stat-card">
            <div className="stat-label">{card.label}</div>
            <div className="stat-value">{card.value ?? "—"}</div>
          </div>
        ))}
      </div>
      {page.statsError && <div className="form-error">统计加载失败：{page.statsError}</div>}

      <div className="toolbar">
        <div className="search-box">
          <Icon name="search" size={14} />
          <input
            className="input"
            value={page.searchInput}
            onChange={(event) => page.setSearchInput(event.target.value)}
            placeholder="搜索用户名"
            aria-label="搜索用户名"
          />
        </div>
        <span className="spacer" />
      </div>

      <div className="panel-box">
        <div className="table-scroll">
          <table className="data-table">
            <thead>
              <tr>
                <th>用户名</th><th>角色</th><th>邮箱数</th><th>允许发件</th><th>创建时间</th><th className="col-actions">操作</th>
              </tr>
            </thead>
            <tbody>
              {page.users.length === 0 && (
                <tr><td colSpan={6} className="table-empty">{page.emptyText}</td></tr>
              )}
              {page.users.map((user) => (
                <tr key={user.id}>
                  <td><strong>{user.username}</strong></td>
                  <td>
                    <span className={`badge ${user.role === "admin" ? "badge-blue" : "badge-muted"}`}>
                      {user.role === "admin" ? "超级管理员" : "普通用户"}
                    </span>
                  </td>
                  <td>
                    {user.mailboxCount} / {user.role === "admin" ? "不限" : user.mailboxLimit}
                  </td>
                  <td>
                    <span className={`badge ${user.canSend ? "badge-ok" : "badge-muted"}`}>
                      {user.canSend ? "允许" : "禁止"}
                    </span>
                  </td>
                  <td className="muted">{formatDateTime(user.createdAt)}</td>
                  <td className="col-actions">
                    <button className="btn btn-sm" onClick={() => page.setViewingId(user.id)}>查看邮箱</button>{" "}
                    <button className="btn btn-sm" onClick={() => page.setForm({ mode: "edit", user })}>
                      <Icon name="edit" size={13} />编辑
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="table-foot">
          <span className="muted">已加载 {page.users.length} 个用户</span>
          {page.hasNextPage && (
            <button className="btn btn-sm" onClick={page.loadMore} disabled={page.isFetchingNextPage}>
              {page.isFetchingNextPage ? "加载中…" : "加载更多"}
            </button>
          )}
        </div>
      </div>

      {page.viewing && (
        <UserDrawer user={page.viewing} onClose={() => page.setViewingId(null)} />
      )}
      {page.form && (
        <UserFormModal
          mode={page.form.mode}
          user={page.form.user}
          onClose={() => page.setForm(null)}
          onSave={page.saveUser}
          onDelete={page.form.mode === "edit" && page.form.user?.role !== "admin" ? page.requestDeleteFromForm : undefined}
        />
      )}
      {page.deleteTarget && (
        <ConfirmDialog
          title="删除用户"
          message={
            `确定删除用户 ${page.deleteTarget.username}？其邮箱绑定关系将一并解除，邮箱、邮件与原始 EML 保留并变为无主邮箱，` +
            "邮箱的登录密码、已登录会话与转发设置会一并清除；该用户名下的全部 API 密钥将被吊销。"
          }
          confirmText="删除"
          onConfirm={() => {
            const target = page.deleteTarget;
            if (target !== null) void page.confirmDelete(target);
          }}
          onClose={() => page.setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
