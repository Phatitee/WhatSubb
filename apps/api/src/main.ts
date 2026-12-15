import { Pool } from "pg";
import nodemailer from "nodemailer";
import { createApi } from "./api";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
}
async function main() {
  const pool = new Pool({ connectionString: required("DATABASE_URL") });
  const smtp = nodemailer.createTransport(required("SMTP_URL"));
  const from = required("MAIL_FROM");
  const app = await createApi(
    {
      pool,
      origin: required("WEB_ORIGIN"),
      trustedProxy: process.env.TRUSTED_PROXY,
      async sendCode(email, code) {
        await smtp.sendMail({
          from,
          to: { name: "", address: email },
          subject: "WhatSubb sign-in code",
          text:
            "Enter this one-time code in WhatSubb within 10 minutes:\n\n" +
            code,
        });
      },
    },
    process.env.SERVE_WEB === "1",
  );
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, async () => {
      await app.close();
      await pool.end();
      smtp.close();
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
