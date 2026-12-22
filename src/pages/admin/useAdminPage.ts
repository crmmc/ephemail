import { useMemo, useState } from "react";
import { useDebouncedValue } from "../../hooks/useDebouncedValue.ts";
import { useSession } from "../../hooks/useSession.ts";
import { useAdminStats, useCreateUser, useDeleteUser, useUpdateUser, useUsers } from "../../hooks/useUsers.ts";
import { useUiState } from "../../state/UiState.tsx";
import type { UpdateUserInput, User } from "../../types.ts";
import { errorMessage } from "../../utils/emailListItems.ts";
import type { UserFormValues } from "./UserFormModal.tsx";

export interface UserFormState {
  mode: "create" | "edit";
  user?: User;
}

export function useAdminPage() {
  const sessionQuery = useSession();
  const { showToast } = useUiState();
  const session = sessionQuery.data?.authenticated === true ? sessionQuery.data : null;
  const isAdmin = session?.role === "admin";
  const [searchInput, setSearchInput] = useState("");
  const search = useDebouncedValue(searchInput.trim(), 200);
  const [viewingId, setViewingId] = useState<number | null>(null);
  const [form, setForm] = useState<UserFormState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);

  const usersQuery = useUsers(search, isAdmin === true);
  const statsQuery = useAdminStats(isAdmin === true);
  const createUser = useCreateUser();
  const updateUser = useUpdateUser();
  const deleteUser = useDeleteUser();

  const users = useMemo(() => usersQuery.data?.pages.flatMap((page) => page.items) ?? [], [usersQuery.data]);
  const viewing = viewingId === null ? null : users.find((user) => user.id === viewingId) ?? null;
  const stats = statsQuery.data;
  const statsCards = [
    { label: "用户总数", value: stats?.users },
    { label: "管理员", value: stats?.admins },
    { label: "可发件用户", value: stats?.canSendUsers },
    { label: "邮箱总数", value: stats?.mailboxes },
  ];

  const emptyText = usersQuery.isPending
    ? "加载中…"
    : usersQuery.isError
      ? usersQuery.error.message
      : "没有匹配的用户";

  const refresh = async () => {
    const [usersResult] = await Promise.all([usersQuery.refetch(), statsQuery.refetch()]);
    showToast(usersResult.error?.message ?? "已刷新");
  };

  const loadMore = () => {
    usersQuery.fetchNextPage().catch((err: unknown) => showToast(errorMessage(err, "加载失败")));
  };

  const saveUser = async (values: UserFormValues) => {
    if (form?.mode === "create") {
      await createUser.mutateAsync({
        username: values.username,
        password: values.password,
        mailboxLimit: values.mailboxLimit,
        canSend: values.canSend,
      });
      showToast("用户已创建");
      setForm(null);
      return;
    }
    const target = form?.user;
    if (target === undefined) return;
    let patch: UpdateUserInput;
    if (target.role === "admin") {
      patch = { password: values.password };
    } else {
      patch = { username: values.username, mailboxLimit: values.mailboxLimit, canSend: values.canSend };
      if (values.password !== "") patch.password = values.password;
    }
    await updateUser.mutateAsync({ id: target.id, patch });
    showToast(
      target.role === "admin"
        ? "管理员密码已更新，API 密钥已吊销，请重新登录"
        : patch.password !== undefined
          ? "用户已更新，密码已重置，其 API 密钥已吊销"
          : "用户已更新",
    );
    setForm(null);
  };

  const requestDeleteFromForm = () => {
    const target = form?.user;
    if (target === undefined || target.role === "admin") return;
    setDeleteTarget(target);
    setForm(null);
  };

  const confirmDelete = async (target: User) => {
    if (target.role === "admin") return;
    try {
      await deleteUser.mutateAsync(target.id);
      if (viewingId === target.id) setViewingId(null);
      showToast("用户已删除");
    } catch (err) {
      showToast(errorMessage(err, "删除失败"));
    }
  };

  return {
    isAdmin,
    searchInput,
    setSearchInput,
    users,
    emptyText,
    hasNextPage: usersQuery.hasNextPage,
    isFetchingNextPage: usersQuery.isFetchingNextPage,
    loadMore,
    refresh,
    statsCards,
    statsError: statsQuery.error?.message ?? null,
    viewing,
    viewingId,
    setViewingId,
    form,
    setForm,
    saveUser,
    deleteTarget,
    setDeleteTarget,
    requestDeleteFromForm,
    confirmDelete,
  };
}
