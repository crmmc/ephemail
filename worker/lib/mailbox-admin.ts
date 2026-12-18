import type { SessionContext } from "../types.ts";
import { hashPassword } from "./crypto.ts";
import { ApiError } from "./errors.ts";
import type { BindingPatch, MailboxMetadataPatch } from "./mailbox-input.ts";
import { loadManagedMailbox } from "./mailbox-queries.ts";
import { resolveMailboxManageAccess, resolveOwnMailboxBinding, type ManagedMailbox } from "./mailboxes.ts";

export async function updateMailboxMetadata(
  db: D1Database,
  session: SessionContext,
  mailboxId: number,
  patch: MailboxMetadataPatch,
): Promise<ManagedMailbox> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权管理邮箱", 403);
  await resolveMailboxManageAccess(db, session, mailboxId);

  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.forwardTo !== undefined) {
    sets.push("forward_to = ?");
    params.push(patch.forwardTo);
  }
  if (patch.viewWindowHours !== undefined) {
    sets.push("view_window_hours = ?");
    params.push(patch.viewWindowHours);
  }
  if (patch.canLogin !== undefined) {
    sets.push("can_login = ?");
    params.push(patch.canLogin ? 1 : 0);
    if (!patch.canLogin) sets.push("auth_version = auth_version + 1");
  }
  if (sets.length > 0) {
    await db
      .prepare(`UPDATE mailboxes SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params, mailboxId)
      .run();
  }

  const updated = await loadManagedMailbox(db, mailboxId, session.userId);
  if (updated === null) throw new ApiError("NOT_FOUND", "邮箱不存在", 404);
  return updated;
}

export async function setMailboxPassword(
  db: D1Database,
  session: SessionContext,
  mailboxId: number,
  password: string,
): Promise<void> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权管理邮箱", 403);
  await resolveMailboxManageAccess(db, session, mailboxId);
  const passwordHash = await hashPassword(password);
  await db
    .prepare("UPDATE mailboxes SET password_hash = ?, auth_version = auth_version + 1 WHERE id = ?")
    .bind(passwordHash, mailboxId)
    .run();
}

export async function resetMailboxPassword(
  db: D1Database,
  session: SessionContext,
  mailboxId: number,
): Promise<void> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权管理邮箱", 403);
  await resolveMailboxManageAccess(db, session, mailboxId);
  await db
    .prepare("UPDATE mailboxes SET password_hash = NULL, auth_version = auth_version + 1 WHERE id = ?")
    .bind(mailboxId)
    .run();
}

export async function updateMailboxBinding(
  db: D1Database,
  session: SessionContext,
  mailboxId: number,
  patch: BindingPatch,
): Promise<{ id: number; isPinned: boolean; isFavorite: boolean }> {
  if (session.role === "mailbox") throw new ApiError("FORBIDDEN", "无权操作该邮箱", 403);
  const binding = await resolveOwnMailboxBinding(db, session, mailboxId);
  const isPinned = patch.isPinned ?? binding.isPinned;
  const isFavorite = patch.isFavorite ?? binding.isFavorite;

  if (patch.isPinned !== undefined || patch.isFavorite !== undefined) {
    await db
      .prepare("UPDATE user_mailboxes SET is_pinned = ?, is_favorite = ? WHERE mailbox_id = ? AND user_id = ?")
      .bind(isPinned ? 1 : 0, isFavorite ? 1 : 0, mailboxId, session.userId)
      .run();
  }
  return { id: mailboxId, isPinned, isFavorite };
}
