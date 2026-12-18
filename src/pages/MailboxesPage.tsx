import Icon from "../components/Icon.tsx";
import { ConfirmDialog } from "../components/Modal.tsx";
import GenerateMailboxModal from "../components/GenerateMailboxModal.tsx";
import BindUserModal from "./mailboxes/BindUserModal.tsx";
import MailboxEditModal from "./mailboxes/MailboxEditModal.tsx";
import MailboxesBatchBar from "./mailboxes/MailboxesBatchBar.tsx";
import MailboxesDialogs from "./mailboxes/MailboxesDialogs.tsx";
import MailboxesGrid from "./mailboxes/MailboxesGrid.tsx";
import MailboxesTable from "./mailboxes/MailboxesTable.tsx";
import MailboxesToolbar from "./mailboxes/MailboxesToolbar.tsx";
import { useMailboxesPage } from "./mailboxes/useMailboxesPage.ts";

export default function MailboxesPage() {
  const page = useMailboxesPage();
  const selectedCount = page.selectedMailboxes.length;

  return (
    <div className="page-container">
      <div className="page-head">
        <h1>邮箱管理</h1>
        <div className="page-actions">
          <button className="btn btn-primary" onClick={() => page.setGenerateOpen(true)}>
            <Icon name="plus" size={14} />生成邮箱
          </button>
          <button className="btn" onClick={() => { void page.refresh(); }}>
            <Icon name="refresh" size={14} />刷新
          </button>
        </div>
      </div>

      <MailboxesToolbar
        isAdmin={page.isAdmin}
        searchInput={page.searchInput}
        onSearchChange={page.setSearchInput}
        userFilter={page.userFilter}
        onUserFilterChange={page.setUserFilter}
        users={page.users}
        domains={page.domains}
        domain={page.domain}
        onDomainChange={page.setDomain}
        loginFilter={page.loginFilter}
        onLoginFilterChange={page.setLoginFilter}
        favoriteFilter={page.favoriteFilter}
        onFavoriteFilterChange={page.setFavoriteFilter}
        forwardFilter={page.forwardFilter}
        onForwardFilterChange={page.setForwardFilter}
        view={page.view}
        onViewChange={page.setView}
      />

      {selectedCount > 0 && (
        <MailboxesBatchBar
          selectedCount={selectedCount}
          isAdmin={page.isAdmin}
          selectedHasOwner={page.selectedHasOwner}
          allSelectedOwned={page.allSelectedOwned}
          isBatchPending={page.isBatchPending}
          onBind={() => page.setBindOpen(true)}
          onUnbind={() => { void page.runBatch("unbind"); }}
          onAllow={() => { void page.runBatch("allow"); }}
          onDeny={() => { void page.runBatch("deny"); }}
          onFavorite={() => { void page.runBatch("favorite"); }}
          onUnfavorite={() => { void page.runBatch("unfavorite"); }}
          onForward={page.openForwardBatch}
          onClearForward={() => { void page.runBatch("clearForward"); }}
          onClearSelection={page.clearSelection}
        />
      )}

      {page.view === "table" ? (
        <MailboxesTable
          items={page.items}
          selected={page.selectedIds}
          showOwner={page.isAdmin}
          canPin={page.isOwnMailbox}
          emptyText={page.emptyText}
          hasMore={page.hasNextPage}
          loadingMore={page.isFetchingNextPage}
          onLoadMore={page.loadMore}
          onToggle={page.toggleSelected}
          onToggleAll={page.toggleAll}
          onPin={page.togglePin}
          onEdit={page.setEditTarget}
          onForward={page.openForwardSingle}
          onPassword={page.setPasswordTarget}
          onReset={page.setResetTarget}
          onDelete={page.setDeleteTarget}
        />
      ) : (
        <>
          <MailboxesGrid
            items={page.items}
            selected={page.selectedIds}
            showOwner={page.isAdmin}
            canPin={page.isOwnMailbox}
            emptyText={page.emptyText}
            onToggle={page.toggleSelected}
            onPin={page.togglePin}
            onEdit={page.setEditTarget}
            onForward={page.openForwardSingle}
            onPassword={page.setPasswordTarget}
            onReset={page.setResetTarget}
            onDelete={page.setDeleteTarget}
          />
          <div className="toolbar sub-toolbar">
            <span className="muted">已加载 {page.items.length} 个邮箱</span>
            <span className="spacer" />
            {page.hasNextPage && (
              <button className="btn btn-sm" onClick={page.loadMore} disabled={page.isFetchingNextPage}>
                {page.isFetchingNextPage ? "加载中…" : "加载更多"}
              </button>
            )}
          </div>
        </>
      )}

      <MailboxesDialogs
        forward={page.forwardTarget}
        password={page.passwordTarget}
        reset={page.resetTarget}
        remove={page.deleteTarget}
        onCloseForward={() => page.setForwardTarget(null)}
        onSaveForward={(target) => { void page.saveForward(target); }}
        onClosePassword={() => page.setPasswordTarget(null)}
        onSavePassword={(password) => { void page.savePassword(password); }}
        onCloseReset={() => page.setResetTarget(null)}
        onConfirmReset={() => {
          const target = page.resetTarget;
          if (target !== null) void page.handleReset(target);
        }}
        onCloseDelete={() => page.setDeleteTarget(null)}
        onConfirmDelete={() => {
          const target = page.deleteTarget;
          if (target !== null) void page.handleDelete(target);
        }}
      />
      {page.generateOpen && <GenerateMailboxModal onClose={() => page.setGenerateOpen(false)} />}
      {page.editTarget && (
        <MailboxEditModal
          mailbox={page.editTarget}
          defaultViewWindowHours={page.defaultViewWindowHours}
          onClose={() => page.setEditTarget(null)}
          onSave={(hours) => { void page.saveEdit(hours); }}
        />
      )}
      {page.bindOpen && (
        <BindUserModal
          mailboxes={page.selectedMailboxes}
          onNext={page.startBind}
          onClose={() => page.setBindOpen(false)}
        />
      )}
      {page.bindConfirm && (
        <ConfirmDialog
          title="确认绑定"
          message={
            `确定将选中的 ${page.bindConfirm.total} 个邮箱绑定给 ${page.bindConfirm.user.username}？` +
            `其中转移 ${page.bindConfirm.transferred} 个、无主 ${page.bindConfirm.unowned} 个、` +
            `已属于该用户 ${page.bindConfirm.alreadyOwned} 个。` +
            (page.bindConfirm.transferred > 0 ? "转移后原用户将失去这些邮箱的访问权限。" : "")
          }
          confirmText="确认绑定"
          danger={page.bindConfirm.transferred > 0}
          onConfirm={() => { void page.executeBind(); }}
          onClose={() => page.setBindConfirm(null)}
        />
      )}
    </div>
  );
}
