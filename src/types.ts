// API 契约类型（design.md §5），时间字段统一为 Unix 毫秒整数。

export type * from "./types/mailboxes.ts";

export type Role = "admin" | "user" | "mailbox";
export type UserRole = "admin" | "user";
export type ProviderName = "resend" | "sendflare" | "cyberpersons";
export type SentStatus = "queued" | "delivered" | "canceled";

export interface MailboxSessionInfo {
  address: string;
  effectiveViewWindowHours: number;
  passwordIsDefault: boolean;
}

export interface SessionData {
  role: Role;
  username: string;
  mailbox?: MailboxSessionInfo;
  canSend?: boolean;
  mailboxLimit?: number;
  defaultViewWindowHours: number;
}

export interface AuthenticatedSession extends SessionData {
  authenticated: true;
}

export interface AnonymousSession {
  authenticated: false;
}

export type SessionResponse = AuthenticatedSession | AnonymousSession;

export interface LoginInput {
  username: string;
  password: string;
}

export interface MailboxSelfPasswordResponse {
  updated: true;
  session: AuthenticatedSession;
}

export interface EmailSummary {
  id: number;
  mailbox: string;
  sender: string;
  senderName: string | null;
  subject: string;
  preview: string;
  code: string | null;
  receivedAt: number;
  isRead: boolean;
}

export interface EmailDetail extends EmailSummary {
  to: string;
  text: string;
  html: string;
  hasRaw: boolean;
}

export interface EmailListResult {
  items: EmailSummary[];
  nextAfterId: number;
  nextBeforeId: number | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

export interface SentSummary {
  id: number;
  mailbox: string;
  fromName: string | null;
  to: string;
  subject: string;
  preview: string;
  status: SentStatus;
  provider: ProviderName;
  createdAt: number;
  scheduledAt: number | null;
}

export interface SentDetail extends SentSummary {
  text: string;
  html: string;
  providerMessageId: string | null;
}

export interface SentListPage {
  items: SentSummary[];
  nextCursor: number | null;
}

export interface SendEmailInput {
  from: string;
  fromName?: string | null;
  to: string | string[];
  subject: string;
  text?: string | null;
  html?: string | null;
  scheduledAt?: number | null;
}

export interface SendEmailResponse {
  sent: SentDetail;
  providerMessageId: string | null;
}

export interface SentActionResponse {
  sent: SentDetail;
}

export interface ResendStatusResponse {
  sent: SentDetail;
  providerResponse: Record<string, unknown>;
}

export interface User {
  id: number;
  username: string;
  role: UserRole;
  canSend: boolean;
  mailboxLimit: number;
  mailboxCount: number;
  createdAt: number;
}

export interface UsersListPage {
  items: User[];
  nextCursor: number | null;
}

export interface CreateUserInput {
  username: string;
  password: string;
  mailboxLimit?: number;
  canSend?: boolean;
}

export interface UpdateUserInput {
  username?: string;
  password?: string;
  mailboxLimit?: number;
  canSend?: boolean;
}

export interface UserResponse {
  user: User;
}

export interface AssignMailboxesResponse {
  results: Array<{ address: string; success: boolean; reason?: string }>;
  assignedCount: number;
}

export interface AdminStats {
  users: number;
  admins: number;
  canSendUsers: number;
  mailboxes: number;
}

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

export type SettingsPatch = Partial<Settings>;

export interface ApiKey {
  id: number;
  name: string;
  prefix: string;
  ownerUsername: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export interface ApiKeysResponse {
  items: ApiKey[];
}

export interface CreatedApiKey {
  id: number;
  name: string;
  prefix: string;
  key: string;
  createdAt: number;
}

// 列表视图项（由邮件/发件记录格式化后的展示数据）。

export interface ListItem {
  id: number;
  title: string;
  subject: string;
  code?: string;
  preview: string;
  time: string;
  isRead?: boolean;
}
