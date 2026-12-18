import { Hono } from "hono";
import { ok, readJsonBody } from "../lib/response.ts";
import {
  parseAssignMailboxesBody,
  parseCreateUserBody,
  parseUpdateUserPatch,
  parseUsersQuery,
} from "../lib/users-input.ts";
import {
  assignMailboxesToUser,
  unbindMailboxFromUser,
} from "../lib/user-mailboxes.ts";
import { createUser, deleteUser, getUserStats, listUsers, updateUser } from "../lib/users.ts";
import { parseIdParam } from "../lib/validation.ts";
import { requireRole } from "../middleware/session.ts";
import type { AppEnv } from "../types.ts";

export const userRoutes = new Hono<AppEnv>();

userRoutes.get("/users", requireRole("admin"), async (c) => {
  const query = parseUsersQuery(c.req.query());
  return ok(c, await listUsers(c.env.TEMP_MAIL_DB, query));
});

userRoutes.post("/users", requireRole("admin"), async (c) => {
  const input = parseCreateUserBody(await readJsonBody(c.req.raw));
  const user = await createUser(c.env.TEMP_MAIL_DB, c.env.ADMIN_NAME ?? "", input);
  return ok(c, { user });
});

userRoutes.patch("/users/:id", requireRole("admin"), async (c) => {
  const userId = parseIdParam(c.req.param("id"), "用户 id");
  const patch = parseUpdateUserPatch(await readJsonBody(c.req.raw));
  const user = await updateUser(c.env.TEMP_MAIL_DB, c.env.ADMIN_NAME ?? "", userId, patch);
  return ok(c, { user });
});

userRoutes.delete("/users/:id", requireRole("admin"), async (c) => {
  const userId = parseIdParam(c.req.param("id"), "用户 id");
  await deleteUser(c.env.TEMP_MAIL_DB, userId);
  return ok(c, { deleted: true });
});

userRoutes.post("/users/:id/mailboxes", requireRole("admin"), async (c) => {
  const userId = parseIdParam(c.req.param("id"), "用户 id");
  const addresses = parseAssignMailboxesBody(await readJsonBody(c.req.raw));
  return ok(c, await assignMailboxesToUser(c.env.TEMP_MAIL_DB, userId, addresses));
});

userRoutes.delete("/users/:id/mailboxes/:mailboxId", requireRole("admin"), async (c) => {
  const userId = parseIdParam(c.req.param("id"), "用户 id");
  const mailboxId = parseIdParam(c.req.param("mailboxId"), "邮箱 id");
  await unbindMailboxFromUser(c.env.TEMP_MAIL_DB, userId, mailboxId);
  return ok(c, { unbound: true });
});

userRoutes.get("/admin/stats", requireRole("admin"), async (c) => {
  return ok(c, await getUserStats(c.env.TEMP_MAIL_DB));
});
