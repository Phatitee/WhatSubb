import { Pool } from "pg";
import { mailerFromEnv } from "./mail";
import { processDueReminders } from "./reminders";
import { runSplitPass } from "./splits/split-core";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}

async function runOnce(
  pool: Pool,
  sendEmail: ReturnType<typeof mailerFromEnv>["sendEmail"],
  origin: string,
) {
  const now = new Date();
  // Collections first, so a reminder for one that is due goes out in the same pass.
  const splits = await runSplitPass(pool, now);
  const summary = await processDueReminders(pool, sendEmail, origin, now);
  console.info(
    JSON.stringify({
      event: "reminder_worker_pass",
      ...summary,
      splits,
      at: new Date().toISOString(),
    }),
  );
  return summary;
}

async function main() {
  const once = process.argv.includes("--once");
  const pollMs = Number(process.env.REMINDER_POLL_MS ?? 60_000);
  if (!Number.isFinite(pollMs) || pollMs < 1_000) {
    throw new Error("Invalid REMINDER_POLL_MS");
  }

  const pool = new Pool({ connectionString: required("DATABASE_URL") });
  const mailer = mailerFromEnv(process.env);
  const origin = required("WEB_ORIGIN");

  if (once) {
    try {
      await runOnce(pool, mailer.sendEmail, origin);
    } finally {
      mailer.close();
      await pool.end();
    }
    return;
  }

  let stopping = false;
  let timer: NodeJS.Timeout | undefined;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    if (timer) clearTimeout(timer);
    mailer.close();
    await pool.end();
  };
  process.once("SIGTERM", () => void stop());
  process.once("SIGINT", () => void stop());

  const tick = async () => {
    if (stopping) return;
    try {
      await runOnce(pool, mailer.sendEmail, origin);
    } catch (error) {
      console.error(
        "reminder worker pass failed:",
        error instanceof Error ? error.message : error,
      );
    }
    if (!stopping) {
      timer = setTimeout(() => void tick(), pollMs);
    }
  };

  await tick();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
