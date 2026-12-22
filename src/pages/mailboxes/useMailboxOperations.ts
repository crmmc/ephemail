import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  useBatchMailboxes,
  useDeleteMailbox,
  useResetMailboxPassword,
  useSetMailboxPassword,
  useUpdateMailbox,
  useUpdateMailboxBinding,
} from "../../hooks/useMailboxes.ts";
import type { MailboxBatchAction, ManagedMailbox, User } from "../../types.ts";
import { errorMessage } from "../../utils/emailListItems.ts";

export interface ForwardDialogTarget {
  mailboxes: ManagedMailbox[];
  initial: string;
  title: string;
}

export interface BindConfirmState {
  user: User;
  total: number;
  transferred: number;
  unowned: number;
  alreadyOwned: number;
}

interface OperationsParams {
  selectedMailboxes: ManagedMailbox[];
  setSelectedIds: Dispatch<SetStateAction<Set<number>>>;
  allSelectedOwned: boolean;
  selectedHasOwner: boolean;
  isOwnMailbox: (mailbox: ManagedMailbox) => boolean;
  showToast: (message: string) => void;
}

export function useMailboxOperations({
  selectedMailboxes,
  setSelectedIds,
  allSelectedOwned,
  selectedHasOwner,
  isOwnMailbox,
  showToast,
}: OperationsParams) {
  const [forwardTarget, setForwardTarget] = useState<ForwardDialogTarget | null>(null);
  const [passwordTarget, setPasswordTarget] = useState<ManagedMailbox | null>(null);
  // 批量放行前还需设密的邮箱；非 null 表示处于「设密完成后放行」流程，空数组表示设密已完成待放行。
  const [allowQueue, setAllowQueue] = useState<ManagedMailbox[] | null>(null);
  // 「设密后放行」流程的编号：取消或重新开始都会换号，进行中的保存在请求返回后发现编号变了就不再继续。
  const allowFlowRef = useRef(0);
  const [resetTarget, setResetTarget] = useState<ManagedMailbox | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ManagedMailbox | null>(null);
  const [editTarget, setEditTarget] = useState<ManagedMailbox | null>(null);
  const [bindOpen, setBindOpen] = useState(false);
  const [bindConfirm, setBindConfirm] = useState<BindConfirmState | null>(null);

  const batchMutation = useBatchMailboxes();
  const updateMailboxMutation = useUpdateMailbox();
  const passwordMutation = useSetMailboxPassword();
  const resetMutation = useResetMailboxPassword();
  const deleteMutation = useDeleteMailbox();
  const bindingMutation = useUpdateMailboxBinding();

  const executeBatch = async (action: MailboxBatchAction, extra: { forwardTo?: string } = {}) => {
    try {
      const result = await batchMutation.mutateAsync({
        ids: selectedMailboxes.map((item) => item.id),
        action,
        ...extra,
      });
      if ("updated" in result) showToast(`已更新 ${result.updated} 个邮箱`);
      else if ("unbound" in result) {
        showToast(`已解绑 ${result.unbound} 个邮箱（变回无主，密码与转发已清除）`);
      }
      setSelectedIds(new Set());
    } catch (err) {
      showToast(errorMessage(err, "操作失败"));
    }
  };

  const runBatch = async (action: MailboxBatchAction, extra: { forwardTo?: string } = {}) => {
    if (selectedMailboxes.length === 0) return;
    if ((action === "favorite" || action === "unfavorite") && !allSelectedOwned) {
      showToast("仅可收藏当前用户名下的邮箱");
      return;
    }
    if (action === "unbind" && !selectedHasOwner) {
      showToast("所选邮箱均为无主邮箱，无需解绑");
      return;
    }
    if (action === "allow") {
      // 后端对未设密码的邮箱整体拒绝放行：先逐个引导设密，全部设完再提交。
      const withoutPassword = selectedMailboxes.filter((item) => item.passwordIsDefault);
      if (withoutPassword.length > 0) {
        const [first, ...rest] = withoutPassword;
        if (first === undefined) return;
        allowFlowRef.current += 1;
        setAllowQueue(rest);
        setPasswordTarget(first);
        return;
      }
    }
    await executeBatch(action, extra);
  };

  const startBind = (target: User) => {
    const total = selectedMailboxes.length;
    if (total === 0) return;
    const transferred = selectedMailboxes.filter(
      (item) => item.owner !== null && item.owner.id !== target.id,
    ).length;
    const unowned = selectedMailboxes.filter((item) => item.owner === null).length;
    const alreadyOwned = total - transferred - unowned;
    if (target.role !== "admin" && target.mailboxCount + transferred + unowned > target.mailboxLimit) {
      showToast(`该用户邮箱配额不足，最多还可绑定 ${Math.max(0, target.mailboxLimit - target.mailboxCount)} 个`);
      return;
    }
    setBindOpen(false);
    setBindConfirm({ user: target, total, transferred, unowned, alreadyOwned });
  };

  const executeBind = async () => {
    if (bindConfirm === null) return;
    try {
      const result = await batchMutation.mutateAsync({
        ids: selectedMailboxes.map((item) => item.id),
        action: "bind",
        targetUserId: bindConfirm.user.id,
      });
      if ("bound" in result) {
        const parts = [`已绑定 ${result.bound} 个邮箱给 ${bindConfirm.user.username}`];
        if (result.transferred > 0) parts.push(`其中转移 ${result.transferred} 个`);
        if (result.alreadyOwned > 0) parts.push(`${result.alreadyOwned} 个已属于该用户`);
        showToast(parts.join("，"));
      }
      setSelectedIds(new Set());
      setBindConfirm(null);
    } catch (err) {
      showToast(errorMessage(err, "绑定失败"));
    }
  };

  const openForwardSingle = (mailbox: ManagedMailbox) => {
    setForwardTarget({ mailboxes: [mailbox], initial: mailbox.forwardTo ?? "", title: "设置转发地址" });
  };

  const openForwardBatch = () => {
    setForwardTarget({ mailboxes: selectedMailboxes, initial: "", title: "批量设置转发" });
  };

  const saveForward = async (target: string | null) => {
    if (forwardTarget === null) return;
    try {
      if (forwardTarget.mailboxes.length === 1) {
        const only = forwardTarget.mailboxes[0];
        if (only === undefined) return;
        await updateMailboxMutation.mutateAsync({ id: only.id, patch: { forwardTo: target } });
      } else {
        await batchMutation.mutateAsync({
          ids: forwardTarget.mailboxes.map((item) => item.id),
          action: target === null ? "clearForward" : "forward",
          ...(target !== null ? { forwardTo: target } : {}),
        });
        setSelectedIds(new Set());
      }
      setForwardTarget(null);
      showToast(target === null ? "已清除转发设置" : "转发地址已更新");
    } catch (err) {
      showToast(errorMessage(err, "保存失败"));
    }
  };

  const savePassword = async (password: string) => {
    if (passwordTarget === null) return;
    const flow = allowFlowRef.current;
    try {
      await passwordMutation.mutateAsync({ id: passwordTarget.id, password });
      if (allowFlowRef.current !== flow) return;
      showToast("密码已修改");
      const [next, ...rest] = allowQueue ?? [];
      if (next !== undefined) {
        setAllowQueue(rest);
        setPasswordTarget(next);
        return;
      }
      setPasswordTarget(null);
      if (allowQueue === null) return;
      setAllowQueue(null);
      await executeBatch("allow");
    } catch (err) {
      showToast(errorMessage(err, "密码修改失败"));
    }
  };

  // 取消改密弹窗：同时放弃「设密后放行」流程，不提交任何放行请求。
  const closePassword = () => {
    allowFlowRef.current += 1;
    setPasswordTarget(null);
    setAllowQueue(null);
  };

  const handleReset = async (target: ManagedMailbox) => {
    try {
      await resetMutation.mutateAsync(target.id);
      showToast("密码已重置");
    } catch (err) {
      showToast(errorMessage(err, "重置失败"));
    }
  };

  const handleDelete = async (target: ManagedMailbox) => {
    try {
      await deleteMutation.mutateAsync(target.id);
      setSelectedIds((prev) => {
        if (!prev.has(target.id)) return prev;
        const next = new Set(prev);
        next.delete(target.id);
        return next;
      });
      showToast("邮箱已删除");
    } catch (err) {
      showToast(errorMessage(err, "删除失败"));
    }
  };

  const saveEdit = async (hours: number | null) => {
    if (editTarget === null) return;
    try {
      await updateMailboxMutation.mutateAsync({ id: editTarget.id, patch: { viewWindowHours: hours } });
      setEditTarget(null);
      showToast("邮箱设置已保存");
    } catch (err) {
      showToast(errorMessage(err, "保存失败"));
    }
  };

  const togglePin = (mailbox: ManagedMailbox) => {
    if (!isOwnMailbox(mailbox) || bindingMutation.isPending) return;
    bindingMutation.mutate(
      { id: mailbox.id, patch: { isPinned: !mailbox.isPinned } },
      {
        onSuccess: (result) => showToast(result.isPinned ? "已置顶邮箱" : "已取消置顶"),
        onError: (err) => showToast(err.message),
      },
    );
  };

  return {
    forwardTarget,
    setForwardTarget,
    openForwardSingle,
    openForwardBatch,
    saveForward,
    passwordTarget,
    setPasswordTarget,
    savePassword,
    closePassword,
    resetTarget,
    setResetTarget,
    handleReset,
    deleteTarget,
    setDeleteTarget,
    handleDelete,
    editTarget,
    setEditTarget,
    saveEdit,
    togglePin,
    bindOpen,
    setBindOpen,
    bindConfirm,
    setBindConfirm,
    startBind,
    executeBind,
    runBatch,
    isBatchPending: batchMutation.isPending,
  };
}
