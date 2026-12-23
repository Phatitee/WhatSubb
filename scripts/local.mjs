#!/usr/bin/env node
// Runs WhatSubb on a developer's own computer (macOS, Linux or Windows) with Node.js 22.
// It uses only Node's standard library, so it works before and after `npm ci`.
//
//   npm run local                  create .env if missing, start the database, migrate, build once, start the app
//   npm run local -- --rebuild     rebuild the web app before starting (after changing app/, components/ or lib/)
//   npm run local:db               start only the PostgreSQL container from compose.yaml
//   npm run local:mail             show the newest emails in the local outbox, with sign-up and reset codes
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
process.chdir(root);

const isWindows = process.platform === "win32";
const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith("--"));
const [command = "start", ...rest] = args.filter((arg) => !arg.startsWith("--"));

function log(message) {
  console.log(`[whatsubb] ${message}`);
}

function fail(message) {
  console.error(`[whatsubb] ${message}`);
  process.exit(1);
}

function checkNode() {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 22) fail(`Node.js 22 or newer is required. This computer has ${process.version}.`);
}

function loadEnv() {
  if (!existsSync(".env")) {
    copyFileSync(".env.example", ".env");
    log("Created .env from .env.example with local defaults.");
  }
  // Values already set in the shell win over the file.
  process.loadEnvFile(".env");
  for (const name of ["DATABASE_URL", "WEB_ORIGIN", "MAIL_FROM"]) {
    if (!process.env[name]) fail(`${name} is missing. Set it in .env (see .env.example).`);
  }
}

// On Windows, npm and docker are started through the shell so that npm.cmd is found.
function run(cmd, args, env = process.env) {
  const result = spawnSync(cmd, args, { stdio: "inherit", env, shell: isWindows });
  if (result.error) return 1;
  return result.status ?? 1;
}

function dockerAvailable() {
  const result = spawnSync("docker", ["compose", "version"], { stdio: "ignore", shell: isWindows });
  return !result.error && result.status === 0;
}

function databaseTarget() {
  let url;
  try {
    url = new URL(process.env.DATABASE_URL);
  } catch {
    fail("DATABASE_URL in .env is not a valid postgresql:// URL.");
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, "") || "127.0.0.1",
    port: Number(url.port || 5432),
  };
}

function portOpen({ host, port }, timeoutMs = 1000) {
  return new Promise((done) => {
    const socket = connect({ host, port });
    const finish = (open) => {
      socket.destroy();
      done(open);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function waitForPort(target, seconds) {
  for (let i = 0; i < seconds; i += 1) {
    if (await portOpen(target)) return true;
    await new Promise((wait) => setTimeout(wait, 1000));
  }
  return false;
}

function startContainer() {
  if (!dockerAvailable()) {
    fail(
      "Docker is not available. Install and open Docker Desktop, or run your own " +
        "PostgreSQL 16 and point DATABASE_URL in .env at it.",
    );
  }
  log("Starting PostgreSQL 16 in Docker (first run downloads the image)...");
  if (run("docker", ["compose", "up", "-d", "--wait", "db"]) !== 0) {
    fail("Docker could not start the database. Check that Docker Desktop is running, then try again.");
  }
}

async function ensureDatabase() {
  const target = databaseTarget();
  if (await portOpen(target)) return;
  const local = ["127.0.0.1", "localhost", "::1"].includes(target.host);
  if (!local || !existsSync("compose.yaml")) {
    fail(`No database answers at ${target.host}:${target.port}. Start it, or check DATABASE_URL in .env.`);
  }
  startContainer();
  if (!(await waitForPort(target, 30))) {
    fail(
      `The database container started, but nothing answers at ${target.host}:${target.port}. ` +
        "If you set WHATSUBB_DB_PORT, use the same port in DATABASE_URL.",
    );
  }
}

function ensureDependencies() {
  if (!existsSync(join("node_modules", ".bin"))) {
    fail("Packages are not installed yet. Run `npm ci` once, then run `npm run local` again.");
  }
}

function migrate() {
  log("Applying database migrations...");
  if (run("npm", ["run", "db:migrate"]) !== 0) {
    fail(
      "Migrations failed. If another PostgreSQL already uses this port, stop it or set " +
        "WHATSUBB_DB_PORT and DATABASE_URL in .env to a free port.",
    );
  }
}

function build() {
  const built = existsSync(join("out", "app", "index.html"));
  if (built && !flags.includes("--rebuild")) {
    log("Using the existing web build in out/. Add `-- --rebuild` after UI changes.");
    return;
  }
  log("Building the web app (about a minute)...");
  // `next build` fails to prerender when NODE_ENV=development from .env reaches it.
  const { NODE_ENV: _apiOnly, ...buildEnv } = process.env;
  if (run("npm", ["run", "build"], buildEnv) !== 0) fail("The web build failed. See the errors above.");
}

async function startApp() {
  const env = { ...process.env, SERVE_WEB: "1" };
  const host = process.env.API_HOST ?? "127.0.0.1";
  const port = Number(process.env.API_PORT ?? 3001);
  const child = spawn("npm", ["run", "api:start"], { stdio: "inherit", env, shell: isWindows });
  // Ctrl+C reaches the API directly; this process waits for it to close and exits with it.
  process.on("SIGINT", () => {});
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  child.on("exit", (code) => process.exit(code ?? 0));

  if (await waitForPort({ host: host === "0.0.0.0" ? "127.0.0.1" : host, port }, 60)) {
    const login = new URL("/login/", process.env.WEB_ORIGIN).toString();
    log(`WhatSubb is running. Open ${login}`);
    log("Use this exact address: the API accepts requests only from WEB_ORIGIN in .env.");
    if (process.env.MAIL_OUTBOX_DIR) {
      log("Sign-up and password reset codes: run `npm run local:mail` in another terminal.");
    }
    log("Press Ctrl+C to stop.");
  }
}

function showMail() {
  loadEnv();
  const dir = process.env.MAIL_OUTBOX_DIR;
  if (!dir) fail("MAIL_OUTBOX_DIR is not set in .env, so emails are not saved on this computer.");
  const file = join(resolve(dir), "outbox.jsonl");
  if (!existsSync(file)) {
    log(`No emails yet in ${resolve(dir)}. Sign up in the app first.`);
    return;
  }
  const count = Number(rest[0]) > 0 ? Number(rest[0]) : 5;
  const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-count);
  for (const line of lines) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    const code = /\b(\d{6})\b/.exec(message.text ?? "")?.[1];
    console.log(
      [message.timestamp, message.to, message.subject, code ? `code ${code}` : ""]
        .filter(Boolean)
        .join("  |  "),
    );
  }
}

async function main() {
  checkNode();
  if (command === "mail") return showMail();
  loadEnv();
  if (command === "db") {
    startContainer();
    log(`PostgreSQL is ready. DATABASE_URL in .env: ${process.env.DATABASE_URL}`);
    return;
  }
  if (command !== "start") fail(`Unknown command "${command}". Use start, db or mail.`);
  ensureDependencies();
  await ensureDatabase();
  migrate();
  build();
  await startApp();
}

main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
