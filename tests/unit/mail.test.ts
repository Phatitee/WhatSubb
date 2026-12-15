import { describe, expect, it } from "vitest";
import { brevoSender, mailerFromEnv } from "../../apps/api/src/mail";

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
