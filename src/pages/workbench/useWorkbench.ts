import { useEffect, useMemo, useRef, useState } from "react";
import { useEmails } from "../../hooks/useEmails.ts";
import { useMyMailboxes, useUpdateMailboxBinding } from "../../hooks/useMailboxes.ts";
import { useDeleteSent, useSentEmails } from "../../hooks/useSent.ts";
import { useSession } from "../../hooks/useSession.ts";
import { useUiState } from "../../state/UiState.tsx";
import type { MailboxOwn } from "../../types.ts";
import { downloadEmailEml } from "../../utils/download.ts";
import { errorMessage, inboxListItem, sentListItem } from "../../utils/emailListItems.ts";

export type WorkbenchFolder = "inbox" | "sent";

export function useWorkbench() {
  const sessionQuery = useSession();
  const { showToast } = useUiState();
  const [sidebarInput, setSidebarInput] = useState("");
  const [sidebarQuery, setSidebarQuery] = useState("");
  const [currentMailbox, setCurrentMailbox] = useState<MailboxOwn | null>(null);
  const deletedIdsRef = useRef<Set<number>>(new Set());
  const [folder, setFolder] = useState<WorkbenchFolder>("inbox");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const [forwardOpen, setForwardOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmDeleteEmail, setConfirmDeleteEmail] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setSidebarQuery(sidebarInput.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [sidebarInput]);

  const sidebarMailboxesQuery = useMyMailboxes(sidebarQuery);
  const allMailboxesQuery = useMyMailboxes("");
  const sidebarItems = useMemo(
    () => sidebarMailboxesQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [sidebarMailboxesQuery.data],
  );
  const allItems = useMemo(
    () => allMailboxesQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [allMailboxesQuery.data],
  );

  useEffect(() => {
    if (currentMailbox !== null || allMailboxesQuery.isPending) return;
    const next = allItems.find((mailbox) => !deletedIdsRef.current.has(mailbox.id));
    if (next !== undefined) setCurrentMailbox(next);
  }, [currentMailbox, allMailboxesQuery.isPending, allItems]);

  const activeMailbox = useMemo(() => {
    if (currentMailbox === null) return null;
    return (
      allItems.find((mailbox) => mailbox.id === currentMailbox.id) ??
      sidebarItems.find((mailbox) => mailbox.id === currentMailbox.id) ??
      currentMailbox
    );
  }, [currentMailbox, allItems, sidebarItems]);

  const address = activeMailbox?.address ?? "";
  const isResolvingMailbox =
    activeMailbox === null &&
    (allMailboxesQuery.isPending || allItems.some((mailbox) => !deletedIdsRef.current.has(mailbox.id)));
  const emailsQuery = useEmails(address, { autoRefresh: autoRefresh && folder === "inbox" });
  const sentQuery = useSentEmails(address);
  const deleteSentMutation = useDeleteSent();
  const bindingMutation = useUpdateMailboxBinding();
  const emails = emailsQuery.emails;
  const sentItems = useMemo(
    () => sentQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [sentQuery.data],
  );

  useEffect(() => {
    setSelectedId(null);
  }, [address]);

  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  const canSend = session !== null && (session.role === "admin" || session.canSend === true);
  const inboxListItems = [...emails].reverse().map(inboxListItem);
  const sentListItems = sentItems.map(sentListItem);
  const hasInboxSelection = folder === "inbox" && selectedId !== null && emails.some((email) => email.id === selectedId);
  const hasSentSelection = folder === "sent" && selectedId !== null && sentItems.some((email) => email.id === selectedId);
  const hasSelection = hasInboxSelection || hasSentSelection;

  const selectMailbox = (mailbox: MailboxOwn) => {
    setCurrentMailbox(mailbox);
    setSidebarOpen(false);
  };

  const handleMailboxDeleted = (mailbox: MailboxOwn) => {
    deletedIdsRef.current.add(mailbox.id);
    setCurrentMailbox((prev) => (prev !== null && prev.id === mailbox.id ? null : prev));
  };

  const selectItem = (id: number) => {
    setSelectedId(id);
    if (folder !== "inbox") return;
    const target = emails.find((email) => email.id === id);
    if (target !== undefined && !target.isRead) {
      emailsQuery.markRead(id).catch((err: unknown) => {
        showToast(errorMessage(err, "标记已读失败"));
      });
    }
  };

  const switchFolder = (next: WorkbenchFolder) => {
    setFolder(next);
    setSelectedId(null);
  };

  const refresh = async () => {
    setRefreshing(true);
    try {
      if (folder === "inbox") {
        await emailsQuery.refresh();
        await allMailboxesQuery.refetch();
      } else {
        await sentQuery.refetch();
      }
      showToast("已刷新");
    } catch (err) {
      showToast(errorMessage(err, "刷新失败"));
    } finally {
      setRefreshing(false);
    }
  };

  const copyAddress = () => {
    const clipboard = navigator.clipboard;
    if (clipboard === undefined) {
      showToast("复制失败，请手动复制");
      return;
    }
    clipboard.writeText(address).then(
      () => showToast("已复制邮箱地址"),
      () => showToast("复制失败，请手动复制"),
    );
  };

  const toggleFavorite = () => {
    if (activeMailbox === null || bindingMutation.isPending) return;
    bindingMutation.mutate(
      { id: activeMailbox.id, patch: { isFavorite: !activeMailbox.isFavorite } },
      {
        onSuccess: (result) => {
          setCurrentMailbox((prev) =>
            prev !== null && prev.id === result.id ? { ...prev, isFavorite: result.isFavorite } : prev,
          );
          showToast(result.isFavorite ? "已收藏邮箱" : "已取消收藏");
        },
        onError: (error) => showToast(error.message),
      },
    );
  };

  const updateForwardTo = (mailboxId: number, forwardTo: string | null) => {
    setCurrentMailbox((prev) => (prev !== null && prev.id === mailboxId ? { ...prev, forwardTo } : prev));
  };

  const deleteSelected = async () => {
    if (selectedId === null) return;
    try {
      if (folder === "inbox") await emailsQuery.deleteEmail(selectedId);
      else await deleteSentMutation.mutateAsync(selectedId);
      setSelectedId(null);
      showToast("邮件已删除");
    } catch (err) {
      showToast(errorMessage(err, "删除失败"));
    }
  };

  const clearCurrentMailbox = async () => {
    if (address === "") return;
    try {
      await emailsQuery.clearMailbox();
      setSelectedId(null);
      showToast("已清空邮件");
    } catch (err) {
      showToast(errorMessage(err, "清空失败"));
    }
  };

  const downloadEml = async (id: number) => {
    try {
      await downloadEmailEml(id);
    } catch (err) {
      showToast(errorMessage(err, "下载失败"));
    }
  };

  const loadMore = () => {
    if (folder === "inbox") {
      void emailsQuery.loadOlder().catch((err: unknown) => showToast(errorMessage(err, "加载失败")));
      return;
    }
    void sentQuery.fetchNextPage().catch((err: unknown) => showToast(errorMessage(err, "加载失败")));
  };

  return {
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
  };
}
