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
  onSavePassword: (password: string) => Promise<void>;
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
      {/* key 按邮箱切换：批量设密时逐个换目标，避免上一个邮箱的密码输入残留在下一个弹窗里。 */}
      {password && (
        <ChangePasswordModal key={password.id} address={password.address} onClose={onClosePassword} onSave={onSavePassword} />
      )}
      {reset && (
        <ConfirmDialog
          title="重置邮箱密码"
          message={`确定重置 ${reset.address} 的密码？重置后将清除密码并关闭登录，该邮箱已登录的会话将失效；重新开启登录前需要先设置新密码。`}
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
