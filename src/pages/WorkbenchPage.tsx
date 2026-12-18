import type { ReactNode } from "react";
import ComposeModal from "../components/ComposeModal.tsx";
import EmailList from "../components/EmailList.tsx";
import ForwardModal from "../components/ForwardModal.tsx";
import GenerateMailboxModal from "../components/GenerateMailboxModal.tsx";
import HistorySidebar from "../components/HistorySidebar.tsx";
import Icon from "../components/Icon.tsx";
import MailReaderPane from "../components/MailReaderPane.tsx";
import { ConfirmDialog } from "../components/Modal.tsx";
import WorkbenchMailHeader from "./workbench/WorkbenchMailHeader.tsx";
import { useWorkbench } from "./workbench/useWorkbench.ts";

export default function WorkbenchPage() {
  const {
    sidebarInput,
    setSidebarInput,
    sidebarOpen,
    setSidebarOpen,
    generateOpen,
    setGenerateOpen,
    composeOpen,
    setComposeOpen,
    forwardOpen,
    setForwardOpen,
    confirmClear,
    setConfirmClear,
    confirmDeleteEmail,
    setConfirmDeleteEmail,
    folder,
    switchFolder,
    selectedId,
    setSelectedId,
    hasSelection,
    activeMailbox,
    isResolvingMailbox,
    allMailboxesQuery,
    sidebarMailboxesQuery,
    emailsQuery,
    sentQuery,
    sentItems,
    inboxListItems,
    sentListItems,
    canSend,
    autoRefresh,
    setAutoRefresh,
    refreshing,
    selectMailbox,
    handleMailboxDeleted,
    selectItem,
    refresh,
    copyAddress,
    toggleFavorite,
    updateForwardTo,
    deleteSelected,
    clearCurrentMailbox,
    downloadEml,
    loadMore,
  } = useWorkbench();

  let content: ReactNode;
  if (activeMailbox === null && allMailboxesQuery.isError) {
    content = (
      <div className="empty-page">
        <p>{allMailboxesQuery.error?.message ?? "加载失败"}</p>
        <button className="btn" onClick={() => { void allMailboxesQuery.refetch(); }}>重试</button>
      </div>
    );
  } else if (activeMailbox === null && isResolvingMailbox) {
    content = <div className="empty-page"><div>加载中…</div></div>;
  } else if (activeMailbox === null) {
    content = (
      <div className="empty-page">
        <Icon name="inbox" size={40} />
        <p>当前还没有邮箱，生成一个开始收信吧。</p>
        <button className="btn btn-primary" onClick={() => setGenerateOpen(true)}>
          <Icon name="plus" size={14} />生成邮箱
        </button>
      </div>
    );
  } else {
    const address = activeMailbox.address;
    const inboxEmptyText = emailsQuery.isLoading
      ? "加载中…"
      : emailsQuery.error !== null
        ? emailsQuery.error.message
        : "暂无邮件";
    const sentEmptyText = sentQuery.isPending
      ? "加载中…"
      : sentQuery.isError
        ? (sentQuery.error?.message ?? "加载失败")
        : "暂无发件记录";
    content = (
      <div className={`workbench${hasSelection ? " reader-open" : ""}`}>
        <aside className={`side-panel${sidebarOpen ? " open" : ""}`}>
          <div className="side-generate">
            <button className="btn btn-primary" onClick={() => setGenerateOpen(true)}>
              <Icon name="plus" size={15} />生成邮箱
            </button>
          </div>
          <HistorySidebar
            query={sidebarInput}
            onQueryChange={setSidebarInput}
            currentMailboxId={activeMailbox.id}
            onSelect={selectMailbox}
            onDeleted={handleMailboxDeleted}
            mailboxesQuery={sidebarMailboxesQuery}
          />
        </aside>
        {sidebarOpen && <div className="side-scrim" aria-hidden="true" onClick={() => setSidebarOpen(false)} />}

        <section className="mail-pane">
          <WorkbenchMailHeader
            address={address}
            messageCount={activeMailbox.messageCount}
            sentCount={sentItems.length}
            folder={folder}
            canSend={canSend}
            hasForward={activeMailbox.forwardTo !== null && activeMailbox.forwardTo !== ""}
            isFavorite={activeMailbox.isFavorite}
            autoRefresh={autoRefresh}
            refreshing={refreshing}
            onCopy={copyAddress}
            onOpenSidebar={() => setSidebarOpen(true)}
            onSwitchFolder={switchFolder}
            onToggleAutoRefresh={setAutoRefresh}
            onRefresh={() => { void refresh(); }}
            onCompose={() => setComposeOpen(true)}
            onForward={() => setForwardOpen(true)}
            onToggleFavorite={toggleFavorite}
            onClear={() => setConfirmClear(true)}
          />
          <EmailList
            items={folder === "inbox" ? inboxListItems : sentListItems}
            selectedId={selectedId}
            onSelect={selectItem}
            emptyText={folder === "inbox" ? inboxEmptyText : sentEmptyText}
            hasMore={folder === "inbox" ? emailsQuery.hasMoreBefore : sentQuery.hasNextPage}
            loadingMore={folder === "inbox" ? emailsQuery.isLoadingOlder : sentQuery.isFetchingNextPage}
            onLoadMore={loadMore}
          />
        </section>

        <main className="reader-pane">
          <MailReaderPane
            folder={folder}
            emailId={hasSelection ? selectedId : null}
            onBack={() => setSelectedId(null)}
            onDelete={() => setConfirmDeleteEmail(true)}
            onDownload={(id) => { void downloadEml(id); }}
          />
        </main>

        {composeOpen && <ComposeModal address={address} onClose={() => setComposeOpen(false)} />}
        {forwardOpen && (
          <ForwardModal
            mailboxId={activeMailbox.id}
            address={address}
            forwardTo={activeMailbox.forwardTo}
            onClose={() => setForwardOpen(false)}
            onSaved={(forwardTo) => updateForwardTo(activeMailbox.id, forwardTo)}
          />
        )}
        {confirmClear && (
          <ConfirmDialog
            title="清空邮件"
            message={`确定清空 ${address} 收件箱中的全部邮件？`}
            confirmText="清空"
            onConfirm={() => { void clearCurrentMailbox(); }}
            onClose={() => setConfirmClear(false)}
          />
        )}
        {confirmDeleteEmail && (
          <ConfirmDialog
            title="删除邮件"
            message="确定删除这封邮件？删除后无法恢复。"
            confirmText="删除"
            onConfirm={() => { void deleteSelected(); }}
            onClose={() => setConfirmDeleteEmail(false)}
          />
        )}
      </div>
    );
  }

  return (
    <>
      {content}
      {generateOpen && <GenerateMailboxModal onClose={() => setGenerateOpen(false)} />}
    </>
  );
}
