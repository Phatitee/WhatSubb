import { randomUUID } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { formatMinorUnits } from "../../../lib/cycles";
import { formatDate, formatMoney, type Locale } from "../../../lib/i18n";
import type { CodePurpose } from "./shared";

export type SendCode = (
  email: string,
  code: string,
  purpose?: CodePurpose,
  locale?: Locale,
) => Promise<void>;

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  idempotencyKey?: string;
}

export type SendEmailResult = {
  messageId?: string;
};

export type SendEmail = (message: EmailMessage) => Promise<SendEmailResult | void>;

export type Mailer = {
  kind: "brevo" | "smtp" | "outbox";
  sendCode: SendCode;
  sendEmail: SendEmail;
  close(): void;
};

export interface ReminderEmailInput {
  to: string;
  billName: string;
  dueDate: string;
  amountInMinorUnits: number;
  currency: "THB" | "USD";
  targetKind: "due_date" | "trial_end";
  origin: string;
  idempotencyKey: string;
  locale?: Locale;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatReminderEmail(input: ReminderEmailInput): EmailMessage {
  const appUrl = new URL("/app/", new URL(input.origin).origin).toString();
  const isTrial = input.targetKind === "trial_end";

  if (input.locale === "th") {
    const formattedAmount = formatMoney(input.amountInMinorUnits, input.currency, "th");
    const formattedDate = formatDate(input.dueDate, "th") || input.dueDate;
    const subject = isTrial
      ? `แจ้งเตือน WhatSubb: ช่วงทดลองใช้ ${input.billName} สิ้นสุดวันที่ ${formattedDate}`
      : `แจ้งเตือน WhatSubb: ${input.billName} ครบกำหนดวันที่ ${formattedDate}`;
    const headline = isTrial
      ? `ช่วงทดลองใช้ ${input.billName} จะสิ้นสุดวันที่ ${formattedDate}`
      : `${input.billName} ครบกำหนดจ่ายวันที่ ${formattedDate}`;

    const text = [
      headline,
      `ยอดชำระ: ${formattedAmount}`,
      `วันครบกำหนด: ${formattedDate}`,
      `จัดการบิลนี้ใน WhatSubb: ${appUrl}`,
    ].join("\n");

    const html = [
      `<p><strong>${escapeHtml(headline)}</strong></p>`,
      `<p>ยอดชำระ: ${escapeHtml(formattedAmount)}<br>วันครบกำหนด: ${escapeHtml(formattedDate)}</p>`,
      `<p><a href="${escapeHtml(appUrl)}">เปิด WhatSubb</a></p>`,
    ].join("\n");

    return {
      to: input.to,
      subject,
      text,
      html,
      idempotencyKey: input.idempotencyKey,
    };
  }

  const formattedAmount = formatMinorUnits(input.amountInMinorUnits, input.currency);
  const subject = isTrial
    ? `WhatSubb reminder: ${input.billName} trial ends on ${input.dueDate}`
    : `WhatSubb reminder: ${input.billName} due on ${input.dueDate}`;
  const headline = isTrial
    ? `${input.billName} trial ends on ${input.dueDate}`
    : `${input.billName} is due on ${input.dueDate}`;

  const text = [
    headline,
    `Amount: ${formattedAmount}`,
    `Due date: ${input.dueDate}`,
    `Manage this bill in WhatSubb: ${appUrl}`,
  ].join("\n");

  const html = [
    `<p><strong>${escapeHtml(headline)}</strong></p>`,
    `<p>Amount: ${escapeHtml(formattedAmount)}<br>Due date: ${escapeHtml(input.dueDate)}</p>`,
    `<p><a href="${escapeHtml(appUrl)}">Open WhatSubb (/app/)</a></p>`,
  ].join("\n");

  return {
    to: input.to,
    subject,
    text,
    html,
    idempotencyKey: input.idempotencyKey,
  };
}

export interface SplitReminderEmailInput {
  to: string;
  billName: string;
  dueDate: string;
  unpaidCount: number;
  outstandingInMinorUnits: number;
  currency: "THB" | "USD";
  origin: string;
  idempotencyKey: string;
  locale?: Locale;
}

/**
 * Tells the owner that friends have not paid. It goes to the owner only, and leaves out friends'
 * names (removing a friend must remove the name everywhere) and the PromptPay number.
 */
export function formatSplitReminderEmail(input: SplitReminderEmailInput): EmailMessage {
  const appUrl = new URL("/app/bills/", new URL(input.origin).origin).toString();
  if (input.locale === "th") {
    const amount = formatMoney(input.outstandingInMinorUnits, input.currency, "th");
    const formattedDate = formatDate(input.dueDate, "th") || input.dueDate;
    const headline = `${input.billName} ยังมีส่วนแบ่งที่รอเก็บอีก ${input.unpaidCount} รายการ`;
    const detail = `รอบบิลวันที่: ${formattedDate}`;
    const next = "เปิดบิลนี้เพื่อส่ง QR พร้อมเพย์อีกครั้งหรือทำเครื่องหมายว่าจ่ายแล้ว WhatSubb ไม่ส่งข้อความหาเพื่อนของคุณ";
    return {
      to: input.to,
      subject: `แจ้งเตือน WhatSubb: ${headline}`,
      text: [headline, `ยอดค้างเก็บ: ${amount}`, detail, next, appUrl].join("\n"),
      html: [
        `<p><strong>${escapeHtml(headline)}</strong></p>`,
        `<p>ยอดค้างเก็บ: ${escapeHtml(amount)}<br>${escapeHtml(detail)}</p>`,
        `<p>${escapeHtml(next)}</p>`,
        `<p><a href="${escapeHtml(appUrl)}">เปิด WhatSubb</a></p>`,
      ].join("\n"),
      idempotencyKey: input.idempotencyKey,
    };
  }

  const amount = formatMinorUnits(input.outstandingInMinorUnits, input.currency);
  const shares = input.unpaidCount === 1 ? "1 share is" : `${input.unpaidCount} shares are`;
  const headline = `${shares} still unpaid for ${input.billName}`;
  const detail = `Charge date: ${input.dueDate}`;
  const next = "Open the bill to send the QR again or mark a share as paid. WhatSubb does not message your friends.";
  return {
    to: input.to,
    subject: `WhatSubb reminder: ${headline}`,
    text: [headline, `Outstanding: ${amount}`, detail, next, appUrl].join("\n"),
    html: [
      `<p><strong>${escapeHtml(headline)}</strong></p>`,
      `<p>Outstanding: ${escapeHtml(amount)}<br>${escapeHtml(detail)}</p>`,
      `<p>${escapeHtml(next)}</p>`,
      `<p><a href="${escapeHtml(appUrl)}">Open WhatSubb</a></p>`,
    ].join("\n"),
    idempotencyKey: input.idempotencyKey,
  };
}

function subjectFor(purpose?: CodePurpose, locale?: Locale) {
  if (locale === "th") {
    if (purpose === "verify_email") return "รหัสยืนยันอีเมล WhatSubb";
    if (purpose === "reset_password") return "รหัสรีเซ็ตรหัสผ่าน WhatSubb";
    return "รหัสเข้าสู่ระบบ WhatSubb";
  }
  if (purpose === "verify_email") return "WhatSubb verification code";
  if (purpose === "reset_password") return "WhatSubb password reset code";
  return "WhatSubb sign-in code";
}

function textFor(code: string, purpose?: CodePurpose, locale?: Locale) {
  if (locale === "th") {
    if (purpose === "reset_password") {
      return (
        "กรอกรหัสรีเซ็ตรหัสผ่าน 6 หลักนี้ใน WhatSubb ภายใน 10 นาที:\n\n" +
        code
      );
    }
    if (purpose === "verify_email") {
      return (
        "กรอกรหัสยืนยันอีเมล 6 หลักนี้ใน WhatSubb ภายใน 10 นาที:\n\n" +
        code
      );
    }
    return "กรอกรหัสใช้ครั้งเดียวนี้ใน WhatSubb ภายใน 10 นาที:\n\n" + code;
  }
  if (purpose === "reset_password") {
    return (
      "Enter this 6-digit password reset code in WhatSubb within 10 minutes:\n\n" +
      code
    );
  }
  if (purpose === "verify_email") {
    return (
      "Enter this 6-digit verification code in WhatSubb within 10 minutes:\n\n" +
      code
    );
  }
  return "Enter this one-time code in WhatSubb within 10 minutes:\n\n" + code;
}

export function brevoEmailSender(
  apiKey: string,
  from: string,
  fetchImpl: typeof fetch = fetch,
): SendEmail {
  return async (message) => {
    const payload: Record<string, unknown> = {
      sender: { email: from },
      to: [{ email: message.to }],
      subject: message.subject,
      textContent: message.text,
    };
    if (message.html) {
      payload.htmlContent = message.html;
    }
    if (message.idempotencyKey) {
      payload.headers = { "X-WhatSubb-Idempotency-Key": message.idempotencyKey };
    }
    const response = await fetchImpl("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error("Brevo send failed: " + response.status + " " + detail);
    }
    const data = (await response.json().catch(() => ({}))) as {
      messageId?: unknown;
    };
    return {
      messageId: typeof data.messageId === "string" ? data.messageId : undefined,
    };
  };
}

// Brevo's HTTPS API works on hosts that block outbound SMTP ports.
export function brevoSender(
  apiKey: string,
  from: string,
  fetchImpl: typeof fetch = fetch,
): SendCode {
  const sendEmail = brevoEmailSender(apiKey, from, fetchImpl);
  return async (email, code, purpose, locale) => {
    await sendEmail({
      to: email,
      subject: subjectFor(purpose, locale),
      text: textFor(code, purpose, locale),
    });
  };
}

export function outboxEmailSender(outboxDir: string, from: string): SendEmail {
  return async (message) => {
    await mkdir(outboxDir, { recursive: true });
    const id = randomUUID();
    const record = {
      id,
      timestamp: new Date().toISOString(),
      from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html ?? null,
      idempotencyKey: message.idempotencyKey ?? null,
    };
    await writeFile(
      join(outboxDir, `${record.timestamp.replace(/[:.]/g, "-")}-${id}.json`),
      JSON.stringify(record, null, 2) + "\n",
      "utf8",
    );
    await appendFile(
      join(outboxDir, "outbox.jsonl"),
      JSON.stringify(record) + "\n",
      "utf8",
    );
    return { messageId: `outbox-${id}` };
  };
}

export function mailerFromEnv(env: Record<string, string | undefined>): Mailer {
  const from = env.MAIL_FROM;
  if (!from) throw new Error("Missing MAIL_FROM");

  if (env.MAIL_OUTBOX_DIR) {
    const sendEmail = outboxEmailSender(env.MAIL_OUTBOX_DIR, from);
    return {
      kind: "outbox",
      sendEmail,
      async sendCode(email, code, purpose, locale) {
        await sendEmail({
          to: email,
          subject: subjectFor(purpose, locale),
          text: textFor(code, purpose, locale),
        });
      },
      close() {},
    };
  }

  if (env.BREVO_API_KEY) {
    const sendEmail = brevoEmailSender(env.BREVO_API_KEY, from);
    return {
      kind: "brevo",
      sendEmail,
      async sendCode(email, code, purpose, locale) {
        await sendEmail({
          to: email,
          subject: subjectFor(purpose, locale),
          text: textFor(code, purpose, locale),
        });
      },
      close() {},
    };
  }

  if (!env.SMTP_URL) throw new Error("Missing BREVO_API_KEY or SMTP_URL");
  const smtp = nodemailer.createTransport(env.SMTP_URL);
  const sendEmail: SendEmail = async (message) => {
    const info = await smtp.sendMail({
      from,
      to: { name: "", address: message.to },
      subject: message.subject,
      text: message.text,
      html: message.html,
      headers: message.idempotencyKey
        ? { "X-WhatSubb-Idempotency-Key": message.idempotencyKey }
        : undefined,
    });
    return { messageId: info.messageId };
  };
  return {
    kind: "smtp",
    sendEmail,
    async sendCode(email, code, purpose) {
      await sendEmail({
        to: email,
        subject: subjectFor(purpose),
        text: textFor(code, purpose),
      });
    },
    close: () => smtp.close(),
  };
}
