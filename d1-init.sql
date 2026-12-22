-- ephemail D1 初始化脚本（幂等，可重复执行）

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
  can_send      INTEGER NOT NULL DEFAULT 0,
  mailbox_limit INTEGER NOT NULL DEFAULT 10,
  auth_version  INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_admin ON users(role) WHERE role = 'admin';

CREATE TABLE IF NOT EXISTS mailboxes (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  address           TEXT    NOT NULL UNIQUE,
  local_part        TEXT    NOT NULL,
  domain            TEXT    NOT NULL,
  password_hash     TEXT,
  can_login         INTEGER NOT NULL DEFAULT 0,
  forward_to        TEXT,
  view_window_hours INTEGER CHECK (view_window_hours IS NULL OR view_window_hours >= 0),
  auth_version      INTEGER NOT NULL DEFAULT 0,
  message_count     INTEGER NOT NULL DEFAULT 0,
  unread_count      INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS user_mailboxes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL,
  mailbox_id  INTEGER NOT NULL UNIQUE,
  is_pinned   INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_mailboxes_user_pinned
  ON user_mailboxes(user_id, is_pinned DESC, id DESC);

CREATE TABLE IF NOT EXISTS messages (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  mailbox_id        INTEGER NOT NULL,
  sender            TEXT    NOT NULL,
  sender_name       TEXT,
  to_addrs          TEXT    NOT NULL DEFAULT '',
  subject           TEXT    NOT NULL DEFAULT '',
  verification_code TEXT,
  preview           TEXT,
  r2_object_key     TEXT    NOT NULL DEFAULT '',
  size_bytes        INTEGER NOT NULL DEFAULT 0,
  received_at       INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  is_read           INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_mailbox_id ON messages(mailbox_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_mailbox_received_at ON messages(mailbox_id, received_at);

CREATE TABLE IF NOT EXISTS sent_emails (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id             INTEGER,
  mailbox_id          INTEGER,
  provider            TEXT    NOT NULL DEFAULT 'resend' CHECK (provider IN ('resend', 'sendflare', 'cyberpersons')),
  provider_message_id TEXT,
  from_name           TEXT,
  from_addr           TEXT    NOT NULL,
  to_addrs            TEXT    NOT NULL,
  subject             TEXT    NOT NULL,
  preview             TEXT,
  html_content        TEXT,
  text_content        TEXT,
  status              TEXT    NOT NULL DEFAULT 'queued',
  scheduled_at        INTEGER,
  created_at          INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at          INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (mailbox_id) REFERENCES mailboxes(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sent_emails_mailbox_id ON sent_emails(mailbox_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sent_emails_provider_message ON sent_emails(provider, provider_message_id);

CREATE TABLE IF NOT EXISTS api_keys (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL,
  name         TEXT    NOT NULL,
  key_prefix   TEXT    NOT NULL,
  key_hash     TEXT    NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  last_used_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT    PRIMARY KEY,
  value      INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('max_messages_per_mailbox', 500),
  ('max_message_size_kb', 1024),
  ('max_inbound_per_minute', 10),
  ('api_key_rate_limit_per_minute', 120),
  ('default_view_window_hours', 24),
  ('session_expire_days', 7),
  ('max_mailboxes', 10000),
  ('max_inbound_per_minute_global', 600),
  ('max_send_per_minute_per_user', 100),
  ('max_send_per_day_per_user', 500);

-- 用量计数：全站收信限流与每用户发信配额的固定窗口计数，scope 为主键，跨 isolate 共享
CREATE TABLE IF NOT EXISTS usage_counters (
  scope         TEXT    PRIMARY KEY,
  minute_start  INTEGER NOT NULL DEFAULT 0,
  minute_count  INTEGER NOT NULL DEFAULT 0,
  day_start     INTEGER NOT NULL DEFAULT 0,
  day_count     INTEGER NOT NULL DEFAULT 0
);

-- 未设密码的邮箱不能登录：关闭历史遗留的「无密码且已放行登录」的邮箱（可重复执行）
UPDATE mailboxes SET can_login = 0 WHERE can_login = 1 AND password_hash IS NULL;
