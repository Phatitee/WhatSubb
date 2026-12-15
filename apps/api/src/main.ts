import { Pool } from "pg";
import { createApi } from "./api";
import { mailerFromEnv } from "./mail";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}
async function main() {
  const pool = new Pool({ connectionString: required("DATABASE_URL") });
  const mailer = mailerFromEnv(process.env);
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
      origin: required("WEB_ORIGIN"),
      trustedProxy: process.env.TRUSTED_PROXY,
      sendCode: mailer.sendCode,
      google,
    },
    process.env.SERVE_WEB === "1",
  );
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, async () => {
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
