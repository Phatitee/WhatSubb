import { Pool } from "pg";
import { createApi } from "./api";
import { discoveryOptionsFromEnv } from "./discovery/config";
import { DiscoveryService } from "./discovery/discovery-service";
import { feedProvidersFromEnv } from "./feed/adapters";
import { feedConfigFromEnv, feedRunDate } from "./feed/config";
import { runFeedDiscovery } from "./feed/discovery";
import { ReceiptOcrService } from "./receipts/receipt-service";
import { mailerFromEnv } from "./mail";
import { receiptOptionsFromEnv } from "./receipts/config";
import { processDueReminders } from "./reminders";
import { promptPayKeyFromEnv } from "./splits/promptpay";
import { runSplitPass } from "./splits/split-core";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}

async function main() {
  const pool = new Pool({ connectionString: required("DATABASE_URL") });
  const mailer = mailerFromEnv(process.env);
  const origin = required("WEB_ORIGIN");
  const receiptOcr = receiptOptionsFromEnv();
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
      receiptOcr,
      discovery: discoveryOptionsFromEnv(),
      promptPayEncryptionKey: promptPayKeyFromEnv(),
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
        const now = new Date();
        await runSplitPass(pool, now);
        await processDueReminders(pool, mailer.sendEmail, origin, now);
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

  // Receipt OCR and Gmail sync jobs run in the background. This pass resumes queued work and
  // work whose lease expired, for example after a restart, so a scan or sync the server
  // accepted always finishes even if the user left the page.
  let discoveryTimer: NodeJS.Timeout | undefined;
  if (process.env.DISCOVERY_WORKER_ENABLED !== "0") {
    const discoveryPollMs = Number(process.env.DISCOVERY_POLL_MS ?? 30_000);
    if (!Number.isFinite(discoveryPollMs) || discoveryPollMs < 1_000) {
      throw new Error("Invalid DISCOVERY_POLL_MS");
    }
    const receipts = app.get(ReceiptOcrService);
    const discovery = app.get(DiscoveryService);
    let busy = false;
    const discoveryPass = async () => {
      if (busy) return;
      busy = true;
      try {
        await receipts.processPendingExtractions();
        await discovery.processPending();
      } catch (error) {
        console.error("discovery pass failed:", error instanceof Error ? error.name : "unknown");
      } finally {
        busy = false;
      }
    };
    discoveryTimer = setInterval(() => void discoveryPass(), discoveryPollMs);
    discoveryTimer.unref();
  }

  // Optional daily Feed discovery in this process, for hosts that stay awake. It runs once after
  // FEED_RUN_AT; the run key keeps a restart or a second process from repeating it.
  let feedTimer: NodeJS.Timeout | undefined;
  if (process.env.FEED_SCHEDULER_ENABLED === "1") {
    const feedConfig = feedConfigFromEnv();
    const feedProviders = feedProvidersFromEnv();
    let feedBusy = false;
    let finishedDate = "";
    const feedPass = async () => {
      const run = feedRunDate(new Date(), feedConfig);
      if (feedBusy || !run.due || run.date === finishedDate) return;
      feedBusy = true;
      try {
        const summary = await runFeedDiscovery(pool, feedProviders, feedConfig, { logger: (record) => console.info(JSON.stringify(record)) });
        // Anything partial or failed gets another try on a later pass, up to FEED_MAX_ATTEMPTS.
        if (summary.services.every((s) => s.status === "succeeded" || s.status === "skipped")) finishedDate = run.date;
      } catch (error) {
        console.error("feed discovery failed:", error instanceof Error ? error.name : "unknown");
      } finally {
        feedBusy = false;
      }
    };
    feedTimer = setInterval(() => void feedPass(), 10 * 60_000);
    feedTimer.unref();
    void feedPass();
  }

  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, async () => {
      if (reminderTimer) clearInterval(reminderTimer);
      if (discoveryTimer) clearInterval(discoveryTimer);
      if (feedTimer) clearInterval(feedTimer);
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
