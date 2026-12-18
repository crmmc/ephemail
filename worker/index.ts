import { app } from "./app.ts";
import { handleIncomingEmail } from "./email/handler.ts";

export default {
  fetch: app.fetch,
  email: handleIncomingEmail,
} satisfies ExportedHandler<Env>;
