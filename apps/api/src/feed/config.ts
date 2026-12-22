import { todayInTimeZone } from "../reminders";

/** Limits and time of the daily discovery run. Every value has a safe default. */
export type FeedConfig = {
  timeZone: string;
  /** Local time of the daily run, HH:MM. */
  runAt: string;
  market: string;
  maxSearches: number;
  maxFetches: number;
  maxModelCalls: number;
  maxAttempts: number;
  leaseSeconds: number;
};

export const FEED_DEFAULTS: FeedConfig = {
  timeZone: "Asia/Bangkok",
  runAt: "06:00",
  market: "TH",
  maxSearches: 10,
  maxFetches: 40,
  maxModelCalls: 25,
  maxAttempts: 3,
  leaseSeconds: 900,
};

function limit(env: NodeJS.ProcessEnv, name: string, fallback: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > max) throw new Error(`Invalid ${name}`);
  return value;
}

export function feedConfigFromEnv(env: NodeJS.ProcessEnv = process.env): FeedConfig {
  const timeZone = env.FEED_TIME_ZONE?.trim() || FEED_DEFAULTS.timeZone;
  try {
    todayInTimeZone(new Date(0), timeZone);
  } catch {
    throw new Error("Invalid FEED_TIME_ZONE");
  }
  const runAt = env.FEED_RUN_AT?.trim() || FEED_DEFAULTS.runAt;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(runAt)) throw new Error("Invalid FEED_RUN_AT");
  return {
    ...FEED_DEFAULTS,
    timeZone,
    runAt,
    maxSearches: limit(env, "FEED_MAX_SEARCHES", FEED_DEFAULTS.maxSearches, 100),
    maxFetches: limit(env, "FEED_MAX_FETCHES", FEED_DEFAULTS.maxFetches, 400),
    maxModelCalls: limit(env, "FEED_MAX_MODEL_CALLS", FEED_DEFAULTS.maxModelCalls, 200),
    maxAttempts: Math.max(1, limit(env, "FEED_MAX_ATTEMPTS", FEED_DEFAULTS.maxAttempts, 5)),
  };
}

/** The local date a run belongs to, and whether its time of day has come. */
export function feedRunDate(now: Date, config: Pick<FeedConfig, "timeZone" | "runAt">) {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: config.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(now);
  return { date: todayInTimeZone(now, config.timeZone), due: time >= config.runAt };
}

/** Fixture stories are for local development. Production never publishes or serves them. */
export function isProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === "production" || env.RENDER === "true";
}
