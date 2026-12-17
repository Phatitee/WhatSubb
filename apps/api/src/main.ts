import { Pool } from "pg";
import { createApi } from "./api";
import { mailerFromEnv } from "./mail";
import { ocrExtractorFromEnv } from "./receipts/ocr-adapter";
import { documentStorageFromEnv } from "./receipts/storage";
import { processDueReminders } from "./reminders";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}

async function main() {
  const pool = new Pool({ connectionString: required("DATABASE_URL") });
  const mailer = mailerFromEnv(process.env);
  const origin = required("WEB_ORIGIN");
  const storage = documentStorageFromEnv(process.env);
  const ocrExtractor = ocrExtractorFromEnv(process.env);
  const google =
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
      ? {
          clientId: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        }
      : undefined;
  const app = await createApi(
    {
      pool,
      origin,
      trustedProxy: process.env.TRUSTED_PROXY,
      sendCode: mailer.sendCode,
      sendEmail: mailer.sendEmail,
      google,
      receiptOcr: {
        storage,
        ocrExtractor,
        inboundWebhookSecret: process.env.INBOUND_WEBHOOK_SECRET,
        inboundDomain: process.env.INBOUND_EMAIL_DOMAIN,
      },
    },
    process.env.SERVE_WEB === "1",
  );

  let reminderTimer: NodeJS.Timeout | undefined;
  if (process.env.REMINDER_SCHEDULER_ENABLED === "1") {
    const pollMs = Number(process.env.REMINDER_POLL_MS ?? 60_000);
    if (!Number.isFinite(pollMs) || pollMs < 1_000) {
      throw new Error("Invalid REMINDER_POLL_MS");
    }
    let running = false;
    const runPass = async () => {
      if (running) return;
      running = true;
      try {
        await processDueReminders(pool, mailer.sendEmail, origin, new Date());
      } catch (error) {
        console.error(
          "in-process reminder pass failed:",
          error instanceof Error ? error.message : error,
        );
      } finally {
        running = false;
      }
    };
    reminderTimer = setInterval(() => void runPass(), pollMs);
    reminderTimer.unref();
    void runPass();
  }

  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, async () => {
      if (reminderTimer) clearInterval(reminderTimer);
      await app.close();
      await pool.end();
      mailer.close();
    });
  await app.listen(
    Number(process.env.API_PORT ?? 3001),
    process.env.API_HOST ?? "127.0.0.1",
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
