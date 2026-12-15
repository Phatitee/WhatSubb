import nodemailer from "nodemailer";

export type SendCode = (email: string, code: string) => Promise<void>;
export type Mailer = { kind: "brevo" | "smtp"; sendCode: SendCode; close(): void };

const subject = "WhatSubb sign-in code";
const text = (code: string) =>
  "Enter this one-time code in WhatSubb within 10 minutes:\n\n" + code;

// Brevo's HTTPS API works on hosts that block outbound SMTP ports.
export function brevoSender(
  apiKey: string,
  from: string,
  fetchImpl: typeof fetch = fetch,
): SendCode {
  return async (email, code) => {
    const response = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { email: from },
        to: [{ email }],
        subject,
        textContent: text(code),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error("Brevo send failed: " + response.status + " " + detail);
    }
  };
}

export function mailerFromEnv(env: Record<string, string | undefined>): Mailer {
  const from = env.MAIL_FROM;
  if (!from) throw new Error("Missing MAIL_FROM");
  if (env.BREVO_API_KEY) {
    return {
      kind: "brevo",
      sendCode: brevoSender(env.BREVO_API_KEY, from),
      close() {},
    };
  }
  if (!env.SMTP_URL) throw new Error("Missing BREVO_API_KEY or SMTP_URL");
  const smtp = nodemailer.createTransport(env.SMTP_URL);
  return {
    kind: "smtp",
    async sendCode(email, code) {
      await smtp.sendMail({
        from,
        to: { name: "", address: email },
        subject,
        text: text(code),
      });
    },
    close: () => smtp.close(),
  };
}
