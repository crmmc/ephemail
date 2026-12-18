import { useEffect, useMemo, useState } from "react";
import { useDebouncedValue } from "../../hooks/useDebouncedValue.ts";
import { useDomains, useManagedMailboxes } from "../../hooks/useMailboxes.ts";
import { useSession } from "../../hooks/useSession.ts";
import { useUsers } from "../../hooks/useUsers.ts";
import { useUiState } from "../../state/UiState.tsx";
import type { ManagedMailbox, ManagedMailboxFilters, YesNoFilter } from "../../types.ts";
import { errorMessage } from "../../utils/emailListItems.ts";
import { useMailboxOperations } from "./useMailboxOperations.ts";

export function useMailboxesPage() {
  const sessionQuery = useSession();
  const { showToast } = useUiState();
  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  const isAdmin = session?.role === "admin";
  const sessionUsername = session?.username ?? "";
  const defaultViewWindowHours = session?.defaultViewWindowHours ?? 24;

  const [searchInput, setSearchInput] = useState("");
  const query = useDebouncedValue(searchInput.trim(), 200);
  const [userFilter, setUserFilter] = useState("all");
  const [domain, setDomain] = useState("");
  const [loginFilter, setLoginFilter] = useState<YesNoFilter>("");
  const [favoriteFilter, setFavoriteFilter] = useState<YesNoFilter>("");
  const [forwardFilter, setForwardFilter] = useState<YesNoFilter>("");
  const [view, setView] = useState<"table" | "grid">("table");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [generateOpen, setGenerateOpen] = useState(false);

  const filters = useMemo<ManagedMailboxFilters>(
    () => ({
      query,
      userFilter: isAdmin ? userFilter : "all",
      domain,
      loginFilter,
      favoriteFilter,
      forwardFilter,
    }),
    [query, isAdmin, userFilter, domain, loginFilter, favoriteFilter, forwardFilter],
  );

  const domainsQuery = useDomains();
  const domains = useMemo(() => domainsQuery.data ?? [], [domainsQuery.data]);
  const usersQuery = useUsers("", isAdmin);
  const users = useMemo(() => usersQuery.data?.pages.flatMap((page) => page.items) ?? [], [usersQuery.data]);
  const mailboxesQuery = useManagedMailboxes(filters);
  const items = useMemo(() => mailboxesQuery.data?.pages.flatMap((page) => page.items) ?? [], [mailboxesQuery.data]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [filters]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const existing = new Set(items.map((item) => item.id));
      const next = new Set(Array.from(prev).filter((id) => existing.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const selectedMailboxes = useMemo(
    () => items.filter((item) => selectedIds.has(item.id)),
    [items, selectedIds],
  );
  const allSelected = items.length > 0 && items.every((item) => selectedIds.has(item.id));
  const selectedHasOwner = selectedMailboxes.some((item) => item.owner !== null);
  const isOwnMailbox = (mailbox: ManagedMailbox): boolean =>
    mailbox.owner !== null && mailbox.owner.username === sessionUsername;
  const allSelectedOwned = selectedMailboxes.length > 0 && selectedMailboxes.every(isOwnMailbox);

  const toggleSelected = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        if (allSelected) next.delete(item.id);
        else next.add(item.id);
      }
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const operations = useMailboxOperations({
    selectedMailboxes,
    setSelectedIds,
    allSelectedOwned,
    selectedHasOwner,
    isOwnMailbox,
    showToast,
  });

  const refresh = async () => {
    const results = await Promise.all([mailboxesQuery.refetch(), domainsQuery.refetch()]);
    if (isAdmin) await usersQuery.refetch();
    const failure = results.find((result) => result.error !== null);
    showToast(failure?.error?.message ?? "已刷新");
  };

  const loadMore = () => {
    mailboxesQuery.fetchNextPage().catch((err: unknown) => showToast(errorMessage(err, "加载失败")));
  };

  const emptyText = mailboxesQuery.isPending
    ? "加载中…"
    : mailboxesQuery.isError
      ? mailboxesQuery.error.message
      : "没有匹配的邮箱";

  return {
    ...operations,
    isAdmin,
    defaultViewWindowHours,
    searchInput,
    setSearchInput,
    userFilter,
    setUserFilter,
    domain,
    setDomain,
    domains,
    loginFilter,
    setLoginFilter,
    favoriteFilter,
    setFavoriteFilter,
    forwardFilter,
    setForwardFilter,
    view,
    setView,
    users,
    items,
    emptyText,
    hasNextPage: mailboxesQuery.hasNextPage,
    isFetchingNextPage: mailboxesQuery.isFetchingNextPage,
    loadMore,
    refresh,
    selectedIds,
    selectedMailboxes,
    allSelected,
    selectedHasOwner,
    allSelectedOwned,
    isOwnMailbox,
    toggleSelected,
    toggleAll,
    clearSelection,
    generateOpen,
    setGenerateOpen,
  };
}
