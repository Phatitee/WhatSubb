import { describe, expect, it } from "vitest";
import {
  brevoSender,
  formatReminderEmail,
  formatSplitReminderEmail,
  mailerFromEnv,
} from "../../apps/api/src/mail";

function fakeFetch(status: number) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response("{}", { status });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("brevoSender", () => {
  it("posts the sign-in code to the Brevo HTTP API", async () => {
    const { calls, fetchImpl } = fakeFetch(201);
    await brevoSender("key-1", "app@example.test", fetchImpl)(
      "user@example.test",
      "123456",
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.brevo.com/v3/smtp/email");
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>)["api-key"]).toBe(
      "key-1",
    );
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.sender).toEqual({ email: "app@example.test" });
    expect(body.to).toEqual([{ email: "user@example.test" }]);
    expect(body.subject).toBe("WhatSubb sign-in code");
    expect(body.textContent).toContain("123456");
  });

  it("rejects when Brevo refuses the message", async () => {
    const { fetchImpl } = fakeFetch(401);
    await expect(
      brevoSender("bad", "app@example.test", fetchImpl)("u@example.test", "1"),
    ).rejects.toThrow("Brevo send failed: 401");
  });
});

describe("mailerFromEnv", () => {
  it("prefers Brevo when BREVO_API_KEY is set", () => {
    const mailer = mailerFromEnv({
      BREVO_API_KEY: "key",
      MAIL_FROM: "app@example.test",
    });
    expect(mailer.kind).toBe("brevo");
  });

  it("falls back to SMTP when only SMTP_URL is set", () => {
    const mailer = mailerFromEnv({
      SMTP_URL: "smtp://localhost:1025",
      MAIL_FROM: "app@example.test",
    });
    expect(mailer.kind).toBe("smtp");
    mailer.close();
  });

  it("requires MAIL_FROM and one transport", () => {
    expect(() => mailerFromEnv({ BREVO_API_KEY: "key" })).toThrow(
      "Missing MAIL_FROM",
    );
    expect(() => mailerFromEnv({ MAIL_FROM: "a@example.test" })).toThrow(
      "Missing BREVO_API_KEY or SMTP_URL",
    );
  });
});

describe("localized Thai emails", () => {
  it("formats verification and password reset emails in Thai when locale is th", async () => {
    const { calls, fetchImpl } = fakeFetch(201);
    const send = brevoSender("key-1", "app@example.test", fetchImpl);
    await send("user@example.test", "654321", "verify_email", "th");
    await send("user@example.test", "112233", "reset_password", "th");

    const verifyBody = JSON.parse(String(calls[0].init.body));
    expect(verifyBody.subject).toBe("รหัสยืนยันอีเมล WhatSubb");
    expect(verifyBody.textContent).toContain("654321");

    const resetBody = JSON.parse(String(calls[1].init.body));
    expect(resetBody.subject).toBe("รหัสรีเซ็ตรหัสผ่าน WhatSubb");
    expect(resetBody.textContent).toContain("112233");
  });

  it("formats bill and split reminders in Thai with Buddhist-era date and 0-9 digits", () => {
    const due = formatReminderEmail({
      to: "user@example.test",
      billName: "Netflix",
      dueDate: "2026-12-27",
      amountInMinorUnits: 34900,
      currency: "THB",
      targetKind: "due_date",
      origin: "https://whatsubb.example.test",
      idempotencyKey: "k1",
      locale: "th",
    });
    expect(due.subject).toBe("แจ้งเตือน WhatSubb: Netflix ครบกำหนดวันที่ 27 ธ.ค. 2569");
    expect(due.text).toContain("349.00 บาท");
    expect(due.text).toContain("27 ธ.ค. 2569");

    const split = formatSplitReminderEmail({
      to: "user@example.test",
      billName: "Spotify Family",
      dueDate: "2026-12-27",
      unpaidCount: 2,
      outstandingInMinorUnits: 21000,
      currency: "THB",
      origin: "https://whatsubb.example.test",
      idempotencyKey: "k2",
      locale: "th",
    });
    expect(split.subject).toContain("Spotify Family");
    expect(split.text).toContain("210.00 บาท");
    expect(split.text).toContain("27 ธ.ค. 2569");
  });
});
