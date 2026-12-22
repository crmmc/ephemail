import { normalizeEmailAlias } from "./email-address.ts";
import { isValidEmail, normalizeEmail } from "./validation.ts";

export type ClaimMailboxStatus = "created" | "claimed" | "exists" | "failed";

export interface ClaimMailboxResult {
  address: string;
  status: ClaimMailboxStatus;
  mailboxId?: number;
  reason?: string;
  code?: "MAILBOX_LIMIT_EXCEEDED" | "CONFLICT" | "VALIDATION_ERROR";
}

interface ClaimUserRow {
  id: number;
  role: "admin" | "user";
  mailbox_limit: number;
}

interface ParsedAddress {
  address: string;
  localPart: string;
  domain: string;
}

function parseClaimAddress(rawAddress: string): ParsedAddress | null {
  const address = normalizeEmail(rawAddress);
  if (!isValidEmail(address)) return null;
  // 会被别名归一化改写的地址（本地部分含 . + -）创建后收不到寄给它的信，入站会投递到归一化地址。
  if (normalizeEmailAlias(address) !== address) return null;
  const atIndex = address.lastIndexOf("@");
  return { address, localPart: address.slice(0, atIndex), domain: address.slice(atIndex + 1) };
}

async function findBindingOwner(db: D1Database, mailboxId: number): Promise<number | null> {
  const row = await db
    .prepare("SELECT user_id FROM user_mailboxes WHERE mailbox_id = ?")
    .bind(mailboxId)
    .first<{ user_id: number }>();
  return row === null ? null : row.user_id;
}

async function claimExistingMailbox(
  db: D1Database,
  mailboxId: number,
  address: string,
  userId: number,
  isUnlimited: boolean,
): Promise<ClaimMailboxResult> {
  const ownerId = await findBindingOwner(db, mailboxId);
  if (ownerId !== null) {
    if (ownerId === userId) return { address, status: "exists", mailboxId };
    return { address, status: "failed", reason: "邮箱已属于其他用户", code: "CONFLICT" };
  }
  // 无主邮箱是管理侧的概念：普通用户认领会连带拿到全部历史邮件，只能由管理员分配。
  if (!isUnlimited) {
    return { address, status: "failed", reason: "邮箱已存在且无主，请联系管理员分配", code: "CONFLICT" };
  }

  const now = Date.now();
  const result = await db
    .prepare(
      "INSERT INTO user_mailboxes (user_id, mailbox_id, is_pinned, is_favorite, created_at) " +
        "SELECT ?, ?, 0, 0, ? WHERE NOT EXISTS (SELECT 1 FROM user_mailboxes WHERE mailbox_id = ?)",
    )
    .bind(userId, mailboxId, now, mailboxId)
    .run();
  if (result.meta.changes === 1) return { address, status: "claimed", mailboxId };

  // 条件插入失败说明并发认领先一步，重读绑定状态区分归属。
  const currentOwnerId = await findBindingOwner(db, mailboxId);
  if (currentOwnerId !== null) {
    if (currentOwnerId === userId) return { address, status: "exists", mailboxId };
    return { address, status: "failed", reason: "邮箱已属于其他用户", code: "CONFLICT" };
  }
  return { address, status: "failed", reason: "认领邮箱失败，请重试" };
}

/**
 * 统一创建/认领逻辑（内部接口与 /api/v1 共用）：
 * 不存在则创建并绑定；已属于本人则幂等成功；属于他人或配额不足则失败；
 * 存在且无主时只有管理员能认领，普通用户失败。
 */
export async function createOrClaimMailbox(
  db: D1Database,
  rawAddress: string,
  userId: number,
  allowedDomains: readonly string[],
): Promise<ClaimMailboxResult> {
  const parsed = parseClaimAddress(rawAddress);
  if (parsed === null) {
    return {
      address: normalizeEmail(rawAddress),
      status: "failed",
      reason: "邮箱地址格式不正确",
      code: "VALIDATION_ERROR",
    };
  }
  const { address, localPart, domain } = parsed;
  if (!allowedDomains.includes(domain)) {
    return { address, status: "failed", reason: "邮箱域名不在允许列表中", code: "VALIDATION_ERROR" };
  }

  const user = await db
    .prepare("SELECT id, role, mailbox_limit FROM users WHERE id = ?")
    .bind(userId)
    .first<ClaimUserRow>();
  if (user === null) return { address, status: "failed", reason: "用户不存在" };

  const isUnlimited = user.role === "admin";
  const existing = await db.prepare("SELECT id FROM mailboxes WHERE address = ?").bind(address).first<{ id: number }>();
  if (existing !== null) {
    return claimExistingMailbox(db, existing.id, address, userId, isUnlimited);
  }

  const now = Date.now();
  const unlimitedFlag = isUnlimited ? 1 : 0;
  const limit = user.mailbox_limit;
  // 两条语句在同一事务内：先按配额条件插入邮箱，再按配额/唯一条件绑定，避免并发超卖或失败留下孤儿邮箱。
  // 非管理员只绑定本事务刚创建的邮箱（created_at = now），并发收信在此期间建出的无主邮箱交给 claimExistingMailbox 拒绝。
  // shortcut: 同一毫秒内建出的邮箱会被当成本事务创建的，窗口只有一次查询；需要更严格时改用单独的创建标记列。
  const results = await db.batch([
    db
      .prepare(
        "INSERT INTO mailboxes (address, local_part, domain, password_hash, can_login, forward_to, " +
          "view_window_hours, auth_version, message_count, unread_count, created_at) " +
          "SELECT ?, ?, ?, NULL, 0, NULL, NULL, 0, 0, 0, ? " +
          "WHERE NOT EXISTS (SELECT 1 FROM mailboxes WHERE address = ?) " +
          "AND (? = 1 OR (SELECT COUNT(*) FROM user_mailboxes WHERE user_id = ?) < ?)",
      )
      .bind(address, localPart, domain, now, address, unlimitedFlag, userId, limit),
    db
      .prepare(
        "INSERT INTO user_mailboxes (user_id, mailbox_id, is_pinned, is_favorite, created_at) " +
          "SELECT ?, m.id, 0, 0, ? FROM mailboxes m " +
          "WHERE m.address = ? " +
          "AND (? = 1 OR m.created_at = ?) " +
          "AND NOT EXISTS (SELECT 1 FROM user_mailboxes um WHERE um.mailbox_id = m.id) " +
          "AND (? = 1 OR (SELECT COUNT(*) FROM user_mailboxes WHERE user_id = ?) < ?)",
      )
      .bind(userId, now, address, unlimitedFlag, now, unlimitedFlag, userId, limit),
  ]);
  const created = (results[0]?.meta.changes ?? 0) === 1;
  const bound = (results[1]?.meta.changes ?? 0) === 1;
  if (created && bound) {
    return { address, status: "created", mailboxId: results[0]?.meta.last_row_id };
  }
  if (!created && bound) {
    const row = await db.prepare("SELECT id FROM mailboxes WHERE address = ?").bind(address).first<{ id: number }>();
    if (row !== null) return { address, status: "claimed", mailboxId: row.id };
  }

  const mailboxNow = await db.prepare("SELECT id FROM mailboxes WHERE address = ?").bind(address).first<{ id: number }>();
  if (mailboxNow !== null) {
    return claimExistingMailbox(db, mailboxNow.id, address, userId, isUnlimited);
  }
  if (!isUnlimited) {
    return { address, status: "failed", reason: "邮箱数量已达上限", code: "MAILBOX_LIMIT_EXCEEDED" };
  }
  return { address, status: "failed", reason: "创建邮箱失败，请重试" };
}
