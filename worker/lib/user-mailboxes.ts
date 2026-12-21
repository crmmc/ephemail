import { ApiError } from "./errors.ts";
import { revokeMailboxAccessStatements } from "./mailbox-admin.ts";
import { isValidEmail, normalizeEmail } from "./validation.ts";

export interface AssignMailboxResult {
  address: string;
  success: boolean;
  reason?: string;
}

interface AssignTargetRow {
  id: number;
  role: string;
  mailbox_limit: number;
}

const REASON_INVALID_ADDRESS = "邮箱地址格式不正确";
const REASON_MISSING_MAILBOX = "邮箱不存在，请先在生成邮箱中创建";
const REASON_OTHER_OWNER = "邮箱已属于其他用户，请在邮箱管理中转移绑定";
const REASON_QUOTA_EXCEEDED = "邮箱数量已达上限";

async function bindUnownedMailbox(
  db: D1Database,
  target: AssignTargetRow,
  mailboxId: number,
  now: number,
): Promise<void> {
  const isUnlimited = target.role === "admin";
  const baseSql =
    "INSERT INTO user_mailboxes (user_id, mailbox_id, is_pinned, is_favorite, created_at) " +
    "SELECT ?, ?, 0, 0, ? WHERE NOT EXISTS (SELECT 1 FROM user_mailboxes WHERE mailbox_id = ?)";
  const statement = isUnlimited
    ? db.prepare(baseSql).bind(target.id, mailboxId, now, mailboxId)
    : db
        .prepare(`${baseSql} AND (SELECT COUNT(*) FROM user_mailboxes WHERE user_id = ?) < ?`)
        .bind(target.id, mailboxId, now, mailboxId, target.id, target.mailbox_limit);
  await statement.run();
}

/**
 * 用户抽屉批量分配：只接受已存在的邮箱，不自动创建；已有他人绑定的邮箱不转移。
 */
export async function assignMailboxesToUser(
  db: D1Database,
  userId: number,
  inputAddresses: readonly string[],
): Promise<{ results: AssignMailboxResult[]; assignedCount: number }> {
  const target = await db
    .prepare("SELECT id, role, mailbox_limit FROM users WHERE id = ?")
    .bind(userId)
    .first<AssignTargetRow>();
  if (target === null) throw new ApiError("NOT_FOUND", "用户不存在", 404);

  const results: AssignMailboxResult[] = [];
  const seen = new Set<string>();
  const now = Date.now();

  for (const rawAddress of inputAddresses) {
    const address = normalizeEmail(rawAddress);
    if (seen.has(address)) continue;
    seen.add(address);

    if (!isValidEmail(address)) {
      results.push({ address, success: false, reason: REASON_INVALID_ADDRESS });
      continue;
    }

    const mailbox = await db
      .prepare("SELECT id FROM mailboxes WHERE address = ?")
      .bind(address)
      .first<{ id: number }>();
    if (mailbox === null) {
      results.push({ address, success: false, reason: REASON_MISSING_MAILBOX });
      continue;
    }

    const owner = await db
      .prepare("SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?")
      .bind(mailbox.id)
      .first<{ user_id: number }>();
    if (owner !== null) {
      if (owner.user_id === target.id) results.push({ address, success: true });
      else results.push({ address, success: false, reason: REASON_OTHER_OWNER });
      continue;
    }

    await bindUnownedMailbox(db, target, mailbox.id, now);
    const currentOwner = await db
      .prepare("SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?")
      .bind(mailbox.id)
      .first<{ user_id: number }>();
    if (currentOwner === null) {
      results.push({ address, success: false, reason: REASON_QUOTA_EXCEEDED });
      continue;
    }
    if (currentOwner.user_id === target.id) results.push({ address, success: true });
    else results.push({ address, success: false, reason: REASON_OTHER_OWNER });
  }

  const assignedCount = results.filter((result) => result.success).length;
  return { results, assignedCount };
}

export async function unbindMailboxFromUser(
  db: D1Database,
  userId: number,
  mailboxId: number,
): Promise<void> {
  const user = await db.prepare("SELECT id FROM users WHERE id = ?").bind(userId).first<{ id: number }>();
  if (user === null) throw new ApiError("NOT_FOUND", "用户不存在", 404);
  const mailbox = await db
    .prepare("SELECT id FROM mailboxes WHERE id = ?")
    .bind(mailboxId)
    .first<{ id: number }>();
  if (mailbox === null) throw new ApiError("NOT_FOUND", "邮箱不存在", 404);
  // batch 是原子的，撤销不能等 DELETE 结果再决定：绑定不存在就先返回，不碰邮箱凭据。
  const binding = await db
    .prepare("SELECT mailbox_id FROM user_mailboxes WHERE user_id = ? AND mailbox_id = ?")
    .bind(userId, mailboxId)
    .first<{ mailbox_id: number }>();
  if (binding === null) throw new ApiError("NOT_FOUND", "该邮箱未绑定此用户", 404);
  await db.batch([
    db.prepare("DELETE FROM user_mailboxes WHERE user_id = ? AND mailbox_id = ?").bind(userId, mailboxId),
    ...revokeMailboxAccessStatements(db, [mailboxId]),
  ]);
}
