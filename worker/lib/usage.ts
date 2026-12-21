import type { UserSession } from "../types.ts";
import { ApiError } from "./errors.ts";
import { getSettings } from "./settings.ts";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

// 只声明本模块用到的 D1 子集，单测可直接传入 node:sqlite 适配器。
export interface UsageDbStatement {
  bind(...values: unknown[]): UsageDbStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
}

export interface UsageDb {
  prepare(query: string): UsageDbStatement;
}

export interface UsageResult {
  allowed: boolean;
  retryAfterSeconds: number;
  message: string;
}

export interface ConsumeUsageOptions {
  scope: string;
  amount: number;
  now: number;
  minuteLimit: number;
  /** 省略时只按分钟窗口限制。 */
  dayLimit?: number;
  /** 拒绝提示的主语，如「发信」。 */
  label: string;
}

interface CounterRow {
  minute_start: number;
  minute_count: number;
  day_start: number;
  day_count: number;
}

// 配额超限：路由层据此补 Retry-After 响应头。
export class UsageLimitError extends ApiError {
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super("RATE_LIMITED", message, 429);
    this.name = "UsageLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// 两个窗口同时受 WHERE 约束，同一条语句完成「检查并累加」；changes 为 0 表示未计数（超限）。
const CONSUME_SQL =
  "INSERT INTO usage_counters (scope, minute_start, minute_count, day_start, day_count) VALUES (?, ?, ?, ?, ?) " +
  "ON CONFLICT(scope) DO UPDATE SET " +
  "minute_start = excluded.minute_start, " +
  "minute_count = CASE WHEN usage_counters.minute_start = excluded.minute_start " +
  "THEN usage_counters.minute_count + excluded.minute_count ELSE excluded.minute_count END, " +
  "day_start = excluded.day_start, " +
  "day_count = CASE WHEN usage_counters.day_start = excluded.day_start " +
  "THEN usage_counters.day_count + excluded.day_count ELSE excluded.day_count END " +
  "WHERE (usage_counters.minute_start <> excluded.minute_start OR usage_counters.minute_count + excluded.minute_count <= ?) " +
  "AND (usage_counters.day_start <> excluded.day_start OR usage_counters.day_count + excluded.day_count <= ?)";

function limited(
  label: string,
  now: number,
  minute: number,
  minuteBlocked: boolean,
  day: number,
  dayBlocked: boolean,
): UsageResult {
  // 两个窗口都超时要等较晚恢复的那个，重试才能通过。
  const retryAfterMs = Math.max(
    minuteBlocked ? minute + MINUTE_MS - now : 0,
    dayBlocked ? day + DAY_MS - now : 0,
  );
  const message = dayBlocked ? `今日${label}额度已用完` : `${label}过于频繁，请稍后再试`;
  return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)), message };
}

export async function consumeUsage(db: UsageDb, options: ConsumeUsageOptions): Promise<UsageResult> {
  const { scope, amount, now, minuteLimit, dayLimit, label } = options;
  const minute = Math.floor(now / MINUTE_MS) * MINUTE_MS;
  // day_start 为 0 表示不启用日窗口；此时日上限视为不设限，WHERE 的日窗口条件恒成立。
  const day = dayLimit === undefined ? 0 : Math.floor(now / DAY_MS) * DAY_MS;
  const dayCap = dayLimit ?? Number.MAX_SAFE_INTEGER;

  // 行不存在时 INSERT 不受 WHERE 约束，所以单次用量超过任一上限要先行拒绝。
  const overMinute = amount > minuteLimit;
  const overDay = amount > dayCap;
  if (overMinute || overDay) return limited(label, now, minute, overMinute, day, overDay);

  // 表不存在时限流不生效，按已计数处理。
  const result = await tolerateMissingTable(
    () =>
      db
        .prepare(CONSUME_SQL)
        .bind(scope, minute, amount, day, day === 0 ? 0 : amount, minuteLimit, dayCap)
        .run(),
    { meta: { changes: 1 } },
  );
  if (result.meta.changes === 1) return { allowed: true, retryAfterSeconds: 0, message: "" };

  // 未计数：读回该行判断超的是哪个窗口，才能给出准确的 Retry-After。
  const row = await db
    .prepare("SELECT minute_start, minute_count, day_start, day_count FROM usage_counters WHERE scope = ?")
    .bind(scope)
    .first<CounterRow>();
  const minuteBlocked = row !== null && row.minute_start === minute && row.minute_count + amount > minuteLimit;
  const dayBlocked = row !== null && day !== 0 && row.day_start === day && row.day_count + amount > dayCap;
  return limited(label, now, minute, minuteBlocked, day, dayBlocked);
}

export async function refundUsage(db: UsageDb, scope: string, amount: number): Promise<void> {
  await tolerateMissingTable(
    () =>
      db
        .prepare(
          "UPDATE usage_counters SET minute_count = MAX(minute_count - ?, 0), day_count = MAX(day_count - ?, 0) WHERE scope = ?",
        )
        .bind(amount, amount, scope)
        .run(),
    { meta: { changes: 0 } },
  );
}

// 只读预检：分钟窗口已经用满时为真。让调用方在产生任何写入之前先拒收；真正的计数仍由 consumeUsage 原子完成。
export async function isMinuteUsageExhausted(
  db: UsageDb,
  scope: string,
  now: number,
  minuteLimit: number,
): Promise<boolean> {
  const row = await tolerateMissingTable(
    () =>
      db
        .prepare("SELECT minute_start, minute_count FROM usage_counters WHERE scope = ?")
        .bind(scope)
        .first<Pick<CounterRow, "minute_start" | "minute_count">>(),
    null,
  );
  return row !== null && row.minute_start === Math.floor(now / MINUTE_MS) * MINUTE_MS && row.minute_count >= minuteLimit;
}

// 升级后尚未重新执行 d1-init.sql 时 usage_counters 还不存在。此时限流退化为不生效并告警一次，
// 否则收信会在查询时抛错，邮件既不拒收也不入库。其他数据库错误照常抛出。
let missingTableWarned = false;

async function tolerateMissingTable<T>(query: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await query();
  } catch (error) {
    if (!(error instanceof Error) || !/no such table/i.test(error.message)) throw error;
    if (!missingTableWarned) {
      missingTableWarned = true;
      console.warn("usage_counters_unavailable", { hint: "请重新执行 d1-init.sql 以启用收发信配额" });
    }
    return fallback;
  }
}

function sendUsageScope(userId: number): string {
  return `send:${userId}`;
}

// 普通用户按封预扣发信额度，整批放不下时抛错、不调用渠道；管理员不受限。
// 返回是否已预扣，渠道失败的封数由调用方退还。
export async function consumeSendQuota(db: D1Database, user: UserSession, amount: number): Promise<boolean> {
  if (user.role === "admin") return false;
  const settings = await getSettings(db);
  const usage = await consumeUsage(db, {
    scope: sendUsageScope(user.userId),
    amount,
    now: Date.now(),
    minuteLimit: settings.maxSendPerMinutePerUser,
    dayLimit: settings.maxSendPerDayPerUser,
    label: "发信",
  });
  if (!usage.allowed) throw new UsageLimitError(usage.message, usage.retryAfterSeconds);
  return true;
}

export function refundSendQuota(db: UsageDb, userId: number, amount: number): Promise<void> {
  return refundUsage(db, sendUsageScope(userId), amount);
}
