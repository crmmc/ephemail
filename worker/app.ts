import { Hono } from "hono";
import { toApiError } from "./lib/errors.ts";
import { errorEnvelope, errorResponse } from "./lib/response.ts";
import { sessionMiddleware } from "./middleware/session.ts";
import { apiKeyMiddleware } from "./middleware/api-key.ts";
import { apiKeyRoutes } from "./routes/api-keys.ts";
import { authRoutes } from "./routes/auth.ts";
import { emailRoutes } from "./routes/emails.ts";
import { mailboxRoutes } from "./routes/mailboxes.ts";
import { metaRoutes } from "./routes/meta.ts";
import { sendRoutes } from "./routes/send.ts";
import { sentRoutes } from "./routes/sent.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { userRoutes } from "./routes/users.ts";
import { v1Routes } from "./routes/v1.ts";
import type { AppEnv } from "./types.ts";

export const app = new Hono<AppEnv>();

app.get("/api/health", (c) => c.json({ ok: true, name: "ephemail" }));

app.use("/api/*", sessionMiddleware);
app.use("/api/v1/*", apiKeyMiddleware);
app.route("/api", authRoutes);
app.route("/api", metaRoutes);
app.route("/api", mailboxRoutes);
app.route("/api", emailRoutes);
app.route("/api", sentRoutes);
app.route("/api", sendRoutes);
app.route("/api", userRoutes);
app.route("/api", settingsRoutes);
app.route("/api", apiKeyRoutes);
app.route("/api/v1", v1Routes);

app.notFound((c) => c.json(errorEnvelope("NOT_FOUND", "接口不存在"), 404));

app.onError((err, c) => {
  const apiError = toApiError(err);
  if (apiError !== null) return errorResponse(c, apiError);
  console.error("unhandled_error", {
    message: err instanceof Error ? err.message : String(err),
    path: new URL(c.req.url).pathname,
  });
  return c.json(errorEnvelope("INTERNAL_ERROR", "服务器内部错误"), 500);
});
