import { useState } from "react";
import type { InfiniteData, UseInfiniteQueryResult } from "@tanstack/react-query";
import { useDeleteMailbox, useQuota, useUpdateMailboxBinding } from "../hooks/useMailboxes.ts";
import { useUiState } from "../state/UiState.tsx";
import type { MailboxOwn, MyMailboxesPage } from "../types.ts";
import Icon from "./Icon.tsx";
import { ConfirmDialog } from "./Modal.tsx";

interface Props {
  query: string;
  onQueryChange: (query: string) => void;
  currentMailboxId: number | null;
  onSelect: (mailbox: MailboxOwn) => void;
  onDeleted: (mailbox: MailboxOwn) => void;
  mailboxesQuery: UseInfiniteQueryResult<InfiniteData<MyMailboxesPage, string | null>, Error>;
}

export default function HistorySidebar({
  query,
  onQueryChange,
  currentMailboxId,
  onSelect,
  onDeleted,
  mailboxesQuery,
}: Props) {
  const quotaQuery = useQuota();
  const bindingMutation = useUpdateMailboxBinding();
  const deleteMutation = useDeleteMailbox();
  const { showToast } = useUiState();
  const [deleteTarget, setDeleteTarget] = useState<MailboxOwn | null>(null);

  const items = mailboxesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const quota = quotaQuery.data;
  const used = quota?.used ?? items.length;
  const limitText = quota === undefined ? "—" : quota.limit === null ? "不限" : String(quota.limit);

  const toggleBinding = (mailbox: MailboxOwn, patch: { isPinned?: boolean; isFavorite?: boolean }) => {
    bindingMutation.mutate(
      { id: mailbox.id, patch },
      { onError: (error) => showToast(error.message) },
    );
  };

  const confirmDelete = async (target: MailboxOwn) => {
    try {
      await deleteMutation.mutateAsync(target.id);
      showToast("邮箱已删除");
      onDeleted(target);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败");
    }
  };

  return (
    <section className="history-panel">
      <div className="history-head">
        <div className="section-title">我的邮箱</div>
        <div className="search-box">
          <Icon name="search" size={14} />
          <input
            className="input"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="搜索我的邮箱"
            aria-label="搜索我的邮箱"
          />
        </div>
      </div>
      <div className="history-list">
        {mailboxesQuery.isPending && <div className="history-empty">加载中…</div>}
        {mailboxesQuery.isError && (
          <div className="history-empty">
            <div>{mailboxesQuery.error?.message ?? "加载失败"}</div>
            <button className="btn btn-sm" onClick={() => { void mailboxesQuery.refetch(); }}>重试</button>
          </div>
        )}
        {!mailboxesQuery.isPending && !mailboxesQuery.isError && items.length === 0 && (
          <div className="history-empty">{query.trim() ? "没有匹配的邮箱" : "还没有邮箱"}</div>
        )}
        {items.map((mailbox) => (
          <div
            key={mailbox.id}
            className={`mb-item${mailbox.id === currentMailboxId ? " active" : ""}`}
            onClick={() => onSelect(mailbox)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelect(mailbox);
              }
            }}
          >
            <span className="mb-addr" title={mailbox.address}>{mailbox.address}</span>
            <span className="mb-actions">
              <button
                className={`icon-btn${mailbox.isPinned ? " on" : ""}`}
                title={mailbox.isPinned ? "取消置顶" : "置顶"}
                aria-label={mailbox.isPinned ? "取消置顶" : "置顶"}
                onClick={(e) => { e.stopPropagation(); toggleBinding(mailbox, { isPinned: !mailbox.isPinned }); }}
              >
                <Icon name="pin" size={13} />
              </button>
              <button
                className={`icon-btn${mailbox.isFavorite ? " star-on" : ""}`}
                title={mailbox.isFavorite ? "取消收藏" : "收藏"}
                aria-label={mailbox.isFavorite ? "取消收藏" : "收藏"}
                onClick={(e) => { e.stopPropagation(); toggleBinding(mailbox, { isFavorite: !mailbox.isFavorite }); }}
              >
                <Icon name="star" size={13} />
              </button>
              <button
                className="icon-btn danger"
                title="删除邮箱"
                aria-label="删除邮箱"
                onClick={(e) => { e.stopPropagation(); setDeleteTarget(mailbox); }}
              >
                <Icon name="trash" size={13} />
              </button>
            </span>
          </div>
        ))}
      </div>
      {mailboxesQuery.hasNextPage && (
        <div className="history-pager">
          <button
            className="btn btn-sm"
            disabled={mailboxesQuery.isFetchingNextPage}
            onClick={() => { void mailboxesQuery.fetchNextPage(); }}
          >
            {mailboxesQuery.isFetchingNextPage ? "加载中…" : "加载更多"}
          </button>
        </div>
      )}
      <div className="history-foot">
        <span>已用 {used} / {limitText}</span>
        <span className="faint">已加载 {items.length} 个</span>
      </div>
      {deleteTarget && (
        <ConfirmDialog
          title="删除邮箱"
          message={`确定删除 ${deleteTarget.address}？该邮箱下的邮件与原始 EML 将一并清除。`}
          confirmText="删除"
          onConfirm={() => { void confirmDelete(deleteTarget); }}
          onClose={() => setDeleteTarget(null)}
        />
      )}
    </section>
  );
}
