import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

// 纯文本绑定不会从 .dev.vars 取值，由这里在构建时写入：
// 非 e2e 模式读取进程环境变量（MAIL_DOMAIN / FORWARD_RULES，未设置则为空字符串）；
// e2e 模式读取 E2E_* 变量，未设置 MAIL_DOMAIN 时默认 example.test。
export default defineConfig(({ mode }) => {
  const isE2e = mode === "e2e";
  return {
    worker: {
      name: "ephemail",
      entrypoint,
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat"],
      observability: {
        enabled: true,
      },
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: ["/api/*"],
      },
      env: {
        TEMP_MAIL_DB: bindings.d1({ name: "ephemail-db" }),
        MAIL_EML: bindings.r2({ name: "ephemail-eml" }),
        MAIL_DOMAIN: bindings.text(
          isE2e ? (process.env.E2E_MAIL_DOMAIN ?? "example.test") : (process.env.MAIL_DOMAIN ?? ""),
        ),
        ADMIN_NAME: bindings.text("admin"),
        ADMIN_PASSWORD: bindings.secret(),
        JWT_TOKEN: bindings.secret(),
        RESEND_API_KEY: bindings.secret(),
        SENDFLARE_API_KEY: bindings.secret(),
        CYBERPERSONS_API_KEY: bindings.secret(),
        FORWARD_RULES: bindings.text(
          isE2e ? (process.env.E2E_FORWARD_RULES ?? "") : (process.env.FORWARD_RULES ?? ""),
        ),
        RESEND_API_BASE_URL: bindings.text(isE2e ? (process.env.E2E_RESEND_API_BASE_URL ?? "") : ""),
        SENDFLARE_API_BASE_URL: bindings.text(isE2e ? (process.env.E2E_SENDFLARE_API_BASE_URL ?? "") : ""),
        CYBERPERSONS_API_BASE_URL: bindings.text(
          isE2e ? (process.env.E2E_CYBERPERSONS_API_BASE_URL ?? "") : "",
        ),
      },
      // 域名接入 Email Routing 后，在此声明收信触发器：
      // triggers: [triggers.email({ addresses: ["*@your-domain.com"] })],
    },
  };
});
