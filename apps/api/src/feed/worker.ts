import { Pool } from "pg";
import { feedProvidersFromEnv } from "./adapters";
import { feedConfigFromEnv, feedRunDate } from "./config";
import { runFeedDiscovery } from "./discovery";
import { decideClaim, listQueue } from "./review";

// npm run feed:run                      one discovery run for today (--force runs before FEED_RUN_AT)
// npm run feed:review                   claims waiting for a person
// npm run feed:review -- approve <id>   publish one (--keep-example also keeps its page as an example)
// npm run feed:review -- reject <id>

async function review(pool: Pool, args: string[]) {
  const [action, id] = args.filter((a) => !a.startsWith("--"));
  if (!action || action === "list") {
    const queue = await listQueue(pool);
    if (!queue.length) console.info("Nothing is waiting for review.");
    for (const claim of queue) {
      console.info(`${claim.id}  ${claim.service}  ${claim.sourceKind}\n  ${claim.headline}\n  Held back: ${claim.problems.join(", ")}\n  ${claim.sourceUrl}\n  ${JSON.stringify(claim.item)}\n`);
    }
    return;
  }
  if ((action !== "approve" && action !== "reject") || !/^[0-9a-f-]{36}$/i.test(id ?? "")) throw new Error("Use: list, approve <id> or reject <id>");
  const done = await decideClaim(pool, id, action, { retainExample: args.includes("--keep-example") });
  console.info(done ? `${action === "approve" ? "Published" : "Rejected"} ${id}` : "That claim is not waiting for review.");
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    if (command === "review") return await review(pool, args);
    if (command !== "run") throw new Error("Use: run or review");
    const config = feedConfigFromEnv();
    if (!feedRunDate(new Date(), config).due && !args.includes("--force")) {
      console.info(`Today's run starts at ${config.runAt} ${config.timeZone}.`);
      return;
    }
    const summary = await runFeedDiscovery(pool, feedProvidersFromEnv(), config, { logger: (record) => console.info(JSON.stringify(record)) });
    console.info(JSON.stringify({ event: "feed_run", ...summary }));
    if (summary.services.some((s) => s.status === "failed")) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
