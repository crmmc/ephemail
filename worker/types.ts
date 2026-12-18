export type UserSession = {
  role: "admin" | "user";
  userId: number;
  username: string;
  canSend: boolean;
  mailboxLimit: number;
  authVersion: number;
};

export type MailboxSession = {
  role: "mailbox";
  mailboxId: number;
  mailboxAddress: string;
  authVersion: number;
  viewWindowHours: number | null;
  passwordIsDefault: boolean;
};

export type SessionContext = UserSession | MailboxSession;

export type AppEnv = {
  Bindings: Env;
  Variables: {
    session: SessionContext | null;
  };
};
