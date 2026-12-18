import { ConfirmDialog } from "../../components/Modal.tsx";
import type { ManagedMailbox } from "../../types.ts";
import { ChangePasswordModal, ForwardTargetModal } from "./MailboxModals.tsx";

interface Props {
  forward: { mailboxes: ManagedMailbox[]; initial: string; title: string } | null;
  password: ManagedMailbox | null;
  reset: ManagedMailbox | null;
  remove: ManagedMailbox | null;
  onCloseForward: () => void;
  onSaveForward: (target: string | null) => void;
  onClosePassword: () => void;
  onSavePassword: (password: string) => void;
  onCloseReset: () => void;
  onConfirmReset: () => void;
  onCloseDelete: () => void;
  onConfirmDelete: () => void;
}

export default function MailboxesDialogs({
  forward,
  password,
  reset,
  remove,
  onCloseForward,
  onSaveForward,
  onClosePassword,
  onSavePassword,
  onCloseReset,
  onConfirmReset,
  onCloseDelete,
  onConfirmDelete,
}: Props) {
  return (
    <>
      {forward && (
        <ForwardTargetModal
          title={forward.title}
          initial={forward.initial}
          allowClear={forward.mailboxes.length === 1 ? Boolean(forward.initial) : true}
          onClose={onCloseForward}
          onSave={onSaveForward}
        />
      )}
      {password && (
        <ChangePasswordModal address={password.address} onClose={onClosePassword} onSave={onSavePassword} />
      )}
      {reset && (
        <ConfirmDialog
          title="重置邮箱密码"
          message={`确定重置 ${reset.address} 的密码？重置后密码恢复为邮箱地址本身，该邮箱已登录的会话将失效。`}
          confirmText="重置"
          onConfirm={onConfirmReset}
          onClose={onCloseReset}
        />
      )}
      {remove && (
        <ConfirmDialog
          title="删除邮箱"
          message={`确定删除 ${remove.address}？其下所有邮件记录与原始 EML 文件将一并删除，且无法恢复。`}
          confirmText="删除"
          onConfirm={onConfirmDelete}
          onClose={onCloseDelete}
        />
      )}
    </>
  );
}
