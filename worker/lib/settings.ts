export interface Settings {
  maxMessagesPerMailbox: number;
  maxMessageSizeKb: number;
  maxInboundPerMinute: number;
  apiKeyRateLimitPerMinute: number;
  defaultViewWindowHours: number;
  sessionExpireDays: number;
  maxMailboxes: number;
  maxInboundPerMinuteGlobal: number;
  maxSendPerMinutePerUser: number;
  maxSendPerDayPerUser: number;
}

export type SettingsKey = keyof Settings;
export type SettingsPatch = Partial<Settings>;

export const DEFAULT_SETTINGS: Settings = {
  maxMessagesPerMailbox: 500,
  maxMessageSizeKb: 1024,
  maxInboundPerMinute: 10,
  apiKeyRateLimitPerMinute: 120,
  defaultViewWindowHours: 24,
  sessionExpireDays: 7,
  maxMailboxes: 10000,
  maxInboundPerMinuteGlobal: 600,
  maxSendPerMinutePerUser: 100,
  maxSendPerDayPerUser: 500,
};

interface SettingDefinition {
  readonly key: SettingsKey;
  readonly column: string;
  readonly label: string;
  readonly min: number;
}

const SETTINGS_DEFINITIONS: readonly SettingDefinition[] = [
  { key: "maxMessagesPerMailbox", column: "max_messages_per_mailbox", label: "单邮箱最多邮件数", min: 1 },
  { key: "maxMessageSizeKb", column: "max_message_size_kb", label: "单封邮件最大大小", min: 1 },
  { key: "maxInboundPerMinute", column: "max_inbound_per_minute", label: "单邮箱每分钟最多收信", min: 1 },
  { key: "apiKeyRateLimitPerMinute", column: "api_key_rate_limit_per_minute", label: "API Key 调用限流", min: 1 },
  { key: "defaultViewWindowHours", column: "default_view_window_hours", label: "默认邮箱登录查看窗口", min: 0 },
  { key: "sessionExpireDays", column: "session_expire_days", label: "登录会话有效期", min: 1 },
  { key: "maxMailboxes", column: "max_mailboxes", label: "全站邮箱总数上限", min: 1 },
  { key: "maxInboundPerMinuteGlobal", column: "max_inbound_per_minute_global", label: "全站每分钟最多收信", min: 1 },
  { key: "maxSendPerMinutePerUser", column: "max_send_per_minute_per_user", label: "每用户每分钟发信", min: 1 },
  { key: "maxSendPerDayPerUser", column: "max_send_per_day_per_user", label: "每用户每日发信", min: 1 },
];

const DEFINITION_BY_KEY = new Map<string, SettingDefinition>(
  SETTINGS_DEFINITIONS.map((definition) => [definition.key, definition]),
);
const DEFINITION_BY_COLUMN = new Map<string, SettingDefinition>(
  SETTINGS_DEFINITIONS.map((definition) => [definition.column, definition]),
);

export interface SettingsDbStatement {
  bind(...values: unknown[]): SettingsDbStatement;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface SettingsDb {
  prepare(query: string): SettingsDbStatement;
  batch(statements: SettingsDbStatement[]): Promise<unknown>;
}

// 路由层捕获后转为 ApiError("VALIDATION_ERROR", message, 400)。
export class SettingsValidationError extends Error {
  readonly code = "VALIDATION_ERROR";
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "SettingsValidationError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateSettingsPatch(input: unknown): SettingsPatch {
  if (!isRecord(input)) {
    throw new SettingsValidationError("请求体必须为 JSON 对象");
  }
  for (const key of Object.keys(input)) {
    if (!DEFINITION_BY_KEY.has(key)) {
      throw new SettingsValidationError(`存在未知设置项：${key}`);
    }
  }
  const patch: SettingsPatch = {};
  for (const definition of SETTINGS_DEFINITIONS) {
    if (!Object.hasOwn(input, definition.key)) continue;
    const value = input[definition.key];
    if (typeof value !== "number" || !Number.isSafeInteger(value)) {
      throw new SettingsValidationError(`${definition.label}必须为整数`);
    }
    if (value < definition.min) {
      throw new SettingsValidationError(`${definition.label}不能小于 ${definition.min}`);
    }
    patch[definition.key] = value;
  }
  return patch;
}

export async function getSettings(db: SettingsDb): Promise<Settings> {
  const { results } = await db
    .prepare("SELECT key, value FROM settings")
    .all<{ key: string; value: number }>();
  const settings: Settings = { ...DEFAULT_SETTINGS };
  for (const row of results) {
    const definition = DEFINITION_BY_COLUMN.get(row.key);
    if (definition === undefined) continue;
    if (typeof row.value !== "number" || !Number.isSafeInteger(row.value) || row.value < definition.min) {
      continue;
    }
    settings[definition.key] = row.value;
  }
  return settings;
}

export async function updateSettings(db: SettingsDb, input: unknown): Promise<Settings> {
  const patch = validateSettingsPatch(input);
  const current = await getSettings(db);
  const now = Date.now();
  const statements: SettingsDbStatement[] = [];
  for (const definition of SETTINGS_DEFINITIONS) {
    const value = patch[definition.key];
    if (value === undefined) continue;
    statements.push(
      db
        .prepare(
          "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) " +
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        )
        .bind(definition.column, value, now),
    );
  }
  if (statements.length === 0) return current;
  await db.batch(statements);
  return { ...current, ...patch };
}
