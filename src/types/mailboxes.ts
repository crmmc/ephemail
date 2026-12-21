// 邮箱契约类型（design.md §5.2.2），由 src/types.ts 统一导出。

export interface DomainsResponse {
  domains: string[];
}

export interface Quota {
  used: number;
  limit: number | null;
}

export interface MailboxOwn {
  id: number;
  address: string;
  localPart: string;
  domain: string;
  createdAt: number;
  isPinned: boolean;
  isFavorite: boolean;
  canLogin: boolean;
  forwardTo: string | null;
  passwordIsDefault: boolean;
  viewWindowHours: number | null;
  messageCount: number;
  unreadCount: number;
}

export interface MailboxOwner {
  id: number;
  username: string;
}

export interface ManagedMailbox {
  id: number;
  address: string;
  createdAt: number;
  owner: MailboxOwner | null;
  canLogin: boolean;
  forwardTo: string | null;
  passwordIsDefault: boolean;
  viewWindowHours: number | null;
  isPinned: boolean;
  isFavorite: boolean;
}

export interface MyMailboxesPage {
  items: MailboxOwn[];
  nextCursor: string | null;
}

export interface ManagedMailboxesPage {
  items: ManagedMailbox[];
  nextCursor: number | null;
}

export type YesNoFilter = "" | "yes" | "no";

export interface ManagedMailboxFilters {
  query: string;
  userFilter: string;
  domain: string;
  loginFilter: YesNoFilter;
  favoriteFilter: YesNoFilter;
  forwardFilter: YesNoFilter;
}

export interface MailboxCreateResult {
  address: string;
  success: boolean;
  mailboxId?: number;
  reason?: string;
}

export interface MailboxCreateResponse {
  results: MailboxCreateResult[];
  createdCount: number;
  failedCount: number;
}

export interface MailboxMetadataPatch {
  forwardTo?: string | null;
  viewWindowHours?: number | null;
  canLogin?: boolean;
}

export interface MailboxBindingPatch {
  isPinned?: boolean;
  isFavorite?: boolean;
}

export interface MailboxBindingResponse {
  id: number;
  isPinned: boolean;
  isFavorite: boolean;
}

export interface MailboxPasswordResponse {
  updated: true;
  /** 仅重置密码返回：重置会清除密码，未设密码的邮箱不能登录。 */
  canLogin?: false;
  /** true 表示未设置密码。 */
  passwordIsDefault: boolean;
}

export type MailboxBatchAction =
  | "allow"
  | "deny"
  | "favorite"
  | "unfavorite"
  | "forward"
  | "clearForward"
  | "bind"
  | "unbind";

export interface MailboxBatchInput {
  ids: number[];
  action: MailboxBatchAction;
  forwardTo?: string;
  targetUserId?: number;
}

export type MailboxBatchResult =
  | { updated: number }
  | { bound: number; transferred: number; unowned: number; alreadyOwned: number }
  | { unbound: number };
