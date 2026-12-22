import { useMemo, useState } from "react";
import { useManagedMailboxes } from "../../hooks/useMailboxes.ts";
import { useAssignUserMailboxes, useUnbindUserMailbox } from "../../hooks/useUsers.ts";
import { useUiState } from "../../state/UiState.tsx";
import type { ManagedMailbox, ManagedMailboxFilters, User } from "../../types.ts";
import { errorMessage } from "../../utils/emailListItems.ts";
import { splitAddressTokens } from "../../utils/mailboxInput.ts";

const MAX_ASSIGN_ADDRESSES = 100;

export interface AssignFailure {
  address: string;
  reason: string;
}

export function useUserDrawer(user: User) {
  const { showToast } = useUiState();
  const filters = useMemo<ManagedMailboxFilters>(
    () => ({
      query: "",
      userFilter: String(user.id),
      domain: "",
      loginFilter: "",
      favoriteFilter: "",
      forwardFilter: "",
    }),
    [user.id],
  );
  const mailboxesQuery = useManagedMailboxes(filters);
  const assignMutation = useAssignUserMailboxes();
  const unbindMutation = useUnbindUserMailbox();
  const [addressesText, setAddressesText] = useState("");
  const [assignSummary, setAssignSummary] = useState("");
  const [assignFailures, setAssignFailures] = useState<AssignFailure[]>([]);
  const [assignError, setAssignError] = useState("");
  const [unbindTarget, setUnbindTarget] = useState<ManagedMailbox | null>(null);

  const mailboxes = useMemo(
    () => mailboxesQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [mailboxesQuery.data],
  );

  const updateAddressesText = (value: string) => {
    setAddressesText(value);
    setAssignError("");
    setAssignFailures([]);
    setAssignSummary("");
  };

  const assign = async () => {
    if (assignMutation.isPending) return;
    const tokens = splitAddressTokens(addressesText).map((token) => token.toLowerCase());
    if (tokens.length === 0) {
      setAssignError("请输入邮箱地址，每行一个");
      return;
    }
    const unique = Array.from(new Set(tokens));
    if (unique.length > MAX_ASSIGN_ADDRESSES) {
      setAssignError(`单次最多分配 ${MAX_ASSIGN_ADDRESSES} 个邮箱`);
      return;
    }
    setAssignError("");
    setAssignFailures([]);
    setAssignSummary("");
    try {
      const response = await assignMutation.mutateAsync({ userId: user.id, addresses: unique });
      const failures = response.results
        .filter((item) => !item.success)
        .map((item) => ({ address: item.address, reason: item.reason ?? "分配失败" }));
      setAssignFailures(failures);
      setAssignSummary(
        response.assignedCount > 0
          ? `已分配 ${response.assignedCount} 个邮箱${failures.length > 0 ? `，${failures.length} 个失败` : ""}`
          : `没有分配成功的邮箱${failures.length > 0 ? `（${failures.length} 个失败）` : ""}`,
      );
      if (response.assignedCount > 0) {
        setAddressesText("");
        showToast(
          failures.length > 0
            ? `已分配 ${response.assignedCount} 个，失败 ${failures.length} 个`
            : `已分配 ${response.assignedCount} 个邮箱`,
        );
      } else {
        showToast(failures.length > 0 ? `分配失败 ${failures.length} 个` : "分配失败");
      }
    } catch (err) {
      const message = errorMessage(err, "分配失败");
      setAssignError(message);
      showToast(message);
    }
  };

  const confirmUnbind = async (target: ManagedMailbox) => {
    try {
      await unbindMutation.mutateAsync({ userId: user.id, mailboxId: target.id });
      showToast("已解绑，邮箱变回无主，密码与转发已清除");
    } catch (err) {
      showToast(errorMessage(err, "解绑失败"));
    }
  };

  const loadMore = () => {
    mailboxesQuery.fetchNextPage().catch((err: unknown) => showToast(errorMessage(err, "加载失败")));
  };

  return {
    addressesText,
    updateAddressesText,
    assign,
    assignSummary,
    assignFailures,
    assignError,
    isAssigning: assignMutation.isPending,
    mailboxes,
    mailboxesQuery,
    loadMore,
    unbindTarget,
    setUnbindTarget,
    confirmUnbind,
  };
}
