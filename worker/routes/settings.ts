import { Hono } from "hono";
import { ok, readJsonBody } from "../lib/response.ts";
import { getSettings, updateSettings } from "../lib/settings.ts";
import { requireRole } from "../middleware/session.ts";
import type { AppEnv } from "../types.ts";

export const settingsRoutes = new Hono<AppEnv>();

settingsRoutes.get("/settings", requireRole("admin"), async (c) => {
  return ok(c, await getSettings(c.env.TEMP_MAIL_DB));
});

settingsRoutes.patch("/settings", requireRole("admin"), async (c) => {
  const input = await readJsonBody(c.req.raw);
  return ok(c, await updateSettings(c.env.TEMP_MAIL_DB, input));
});
