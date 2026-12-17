import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BILL_CATEGORIES,
  advanceDueDate,
  formatMinorUnits,
  isBillCategory,
  isValidLogoRef,
  normalizePublicDomain,
} from "../../lib/bills";
import {
  isBlockedIp,
  sanitizeSvg,
  validateAndNormalizeImage,
} from "../../apps/api/src/logos";
import {
  formatReminderEmail,
  mailerFromEnv,
  outboxEmailSender,
} from "../../apps/api/src/mail";
import { localDateTimeToUtc } from "../../apps/api/src/reminders";

describe("C-08 advanceDueDate and money formatting", () => {
  it("clamps end-of-month dates including leap day 2028-01-31 -> 2028-02-29", () => {
    expect(advanceDueDate({ cycle: "monthly" }, "2028-01-31")).toBe("2028-02-29");
    expect(advanceDueDate({ cycle: "monthly" }, "2027-01-31")).toBe("2027-02-28");
    expect(advanceDueDate({ cycle: "monthly" }, "2026-12-31")).toBe("2027-01-31");
    expect(advanceDueDate({ cycle: "annual" }, "2028-02-29")).toBe("2029-02-28");
    expect(advanceDueDate({ cycle: "weekly" }, "2026-12-28")).toBe("2027-01-04");
    expect(
      advanceDueDate({ cycle: "every_n_months", cycleInterval: 3 }, "2026-11-30"),
    ).toBe("2027-02-28");
    expect(
      advanceDueDate({ cycle: "every_n_years", cycleInterval: 2 }, "2028-02-29"),
    ).toBe("2030-02-28");
  });

  it("keeps the anchor day across short months instead of drifting", () => {
    const monthly = { cycle: "monthly" as const, billingAnchorDay: 31 };
    expect(advanceDueDate(monthly, "2028-01-31")).toBe("2028-02-29");
    expect(advanceDueDate(monthly, "2028-02-29")).toBe("2028-03-31");
    expect(advanceDueDate(monthly, "2028-03-31")).toBe("2028-04-30");
    expect(advanceDueDate(monthly, "2028-04-30")).toBe("2028-05-31");
    const quarterly = { cycle: "every_n_months" as const, cycleInterval: 3, billingAnchorDay: 31 };
    expect(advanceDueDate(quarterly, "2026-11-30")).toBe("2027-02-28");
    expect(advanceDueDate(quarterly, "2027-02-28")).toBe("2027-05-31");
    const leapAnnual = { cycle: "annual" as const, billingAnchorDay: 29 };
    expect(advanceDueDate(leapAnnual, "2028-02-29")).toBe("2029-02-28");
    expect(advanceDueDate(leapAnnual, "2031-02-28")).toBe("2032-02-29");
    expect(
      advanceDueDate({ cycle: "every_n_years", cycleInterval: 2, billingAnchorDay: 29 }, "2030-02-28"),
    ).toBe("2032-02-29");
  });

  it("ignores an anchor day that no longer matches the scheduled date", () => {
    const switchedFromWeekly = { cycle: "monthly" as const, billingAnchorDay: 5 };
    expect(advanceDueDate(switchedFromWeekly, "2028-01-19")).toBe("2028-02-19");
    const backFromWeekly = { cycle: "monthly" as const, billingAnchorDay: 31 };
    expect(advanceDueDate(backFromWeekly, "2028-03-07")).toBe("2028-04-07");
  });

  it("closes installments on the final installment and clears one_time bills", () => {
    expect(
      advanceDueDate(
        { cycle: "installments", installmentsTotal: 3, installmentsPaid: 1 },
        "2028-01-31",
      ),
    ).toBe("2028-02-29");
    expect(
      advanceDueDate(
        { cycle: "installments", installmentsTotal: 3, installmentsPaid: 2 },
        "2028-02-29",
      ),
    ).toBeNull();
    expect(advanceDueDate({ cycle: "one_time" }, "2026-12-25")).toBeNull();
  });

  it("advances custom_dates to the next scheduled occurrence", () => {
    expect(
      advanceDueDate(
        {
          cycle: "custom_dates",
          customDates: [
            { month: 5, day: 15, amountInMinorUnits: 1500000 },
            { month: 11, day: 15, amountInMinorUnits: 1500000 },
          ],
        },
        "2026-05-15",
      ),
    ).toBe("2026-11-15");
    expect(
      advanceDueDate(
        {
          cycle: "custom_dates",
          customDates: [
            { month: 5, day: 15, amountInMinorUnits: 1500000 },
            { month: 11, day: 15, amountInMinorUnits: 1500000 },
          ],
        },
        "2026-11-15",
      ),
    ).toBe("2027-05-15");
  });

  it("formats integer minor units without floating point", () => {
    expect(formatMinorUnits(34900, "THB")).toBe("349.00 THB");
    expect(formatMinorUnits(123456789, "THB")).toBe("1,234,567.89 THB");
    expect(formatMinorUnits(5, "USD")).toBe("0.05 USD");
  });
});

describe("C-05 categories and logo references", () => {
  it("validates the fixed set of 7 categories", () => {
    expect(BILL_CATEGORIES).toEqual([
      "subscription",
      "vehicle",
      "home_utilities",
      "insurance_health",
      "education",
      "installment",
      "other",
    ]);
    for (const cat of BILL_CATEGORIES) {
      expect(isBillCategory(cat)).toBe(true);
    }
    expect(isBillCategory("food")).toBe(false);
    expect(isBillCategory("")).toBe(false);
  });

  it("validates public domains and logo references", () => {
    expect(normalizePublicDomain("Netflix.COM.")).toBe("netflix.com");
    expect(normalizePublicDomain("ais.co.th")).toBe("ais.co.th");
    expect(normalizePublicDomain("localhost")).toBeNull();
    expect(normalizePublicDomain("foo.local")).toBeNull();
    expect(normalizePublicDomain("127.0.0.1")).toBeNull();
    expect(normalizePublicDomain("https://netflix.com")).toBeNull();

    expect(isValidLogoRef("si:netflix")).toBe(true);
    expect(isValidLogoRef("domain:netflix.com")).toBe(true);
    expect(isValidLogoRef("domain:Netflix.com")).toBe(false);
    expect(isValidLogoRef("domain:localhost")).toBe(false);
    expect(isValidLogoRef("https://netflix.com/favicon.ico")).toBe(false);
    expect(isValidLogoRef("si:../etc/passwd")).toBe(false);
  });
});

describe("SSRF IP blocking and SVG sanitization", () => {
  it("blocks private, loopback, link-local, metadata, and IPv4-mapped IPv6 addresses", () => {
    const blocked = [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.1",
      "::ffff:192.168.0.1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "ff02::1",
      "64:ff9b::127.0.0.1",
      "fe80::1%en0",
      "not-an-ip",
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }

    const allowed = [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "172.32.0.1",
      "192.167.1.1",
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
    ];
    for (const ip of allowed) {
      expect(isBlockedIp(ip), ip).toBe(false);
    }
  });

  it("sanitizes malicious SVG and preserves safe geometry", () => {
    const malicious = Buffer.from(
      `<svg viewBox="0 0 24 24" onload="alert(1)">
        <script>alert('xss')</script>
        <foreignObject width="10" height="10"><div>evil</div></foreignObject>
        <style>body { background: url(https://evil.com/leak); }</style>
        <defs><linearGradient id="g1"><stop offset="0%" stop-color="#ff0000"/></linearGradient></defs>
        <path d="M0 0h24v24H0z" fill="url(#g1)" onclick="steal()" />
        <use href="https://evil.com/a.svg#x" />
        <use href="#g1" />
      </svg>`,
      "utf8",
    );
    const clean = sanitizeSvg(malicious)?.toString("utf8") ?? "";
    expect(clean).toContain("<svg");
    expect(clean).toContain('viewBox="0 0 24 24"');
    expect(clean).toContain('fill="url(#g1)"');
    expect(clean).toContain('href="#g1"');
    expect(clean).not.toContain("script");
    expect(clean).not.toContain("onload");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("foreignObject");
    expect(clean).not.toContain("evil.com");
    expect(clean).not.toContain("<style");

    // XXE / DOCTYPE rejected outright
    expect(
      sanitizeSvg(
        Buffer.from(
          '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>',
        ),
      ),
    ).toBeNull();
  });

  it("rejects non-image payloads and spoofed MIME headers", () => {
    expect(
      validateAndNormalizeImage("text/html", Buffer.from("<html>hi</html>")),
    ).toBeNull();
    expect(
      validateAndNormalizeImage(
        "image/png",
        Buffer.from("<html><script>alert(1)</script></html>"),
      ),
    ).toBeNull();
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
    ]);
    expect(validateAndNormalizeImage("image/png", png)?.contentType).toBe(
      "image/png",
    );
    expect(validateAndNormalizeImage("text/html", png)).toBeNull();
  });
});

describe("C-20 timezone scheduling and local outbox mailer", () => {
  it("converts local reminder hour accurately across timezones and DST", () => {
    expect(
      localDateTimeToUtc("2026-12-22", 9, 0, "Asia/Bangkok").toISOString(),
    ).toBe("2026-12-22T02:00:00.000Z");
    // Winter EST (UTC-5)
    expect(
      localDateTimeToUtc("2026-01-15", 9, 0, "America/New_York").toISOString(),
    ).toBe("2026-01-15T14:00:00.000Z");
    // Summer EDT (UTC-4)
    expect(
      localDateTimeToUtc("2026-07-15", 9, 0, "America/New_York").toISOString(),
    ).toBe("2026-07-15T13:00:00.000Z");
  });

  it("formats reminder email with bill name, due date, amount, and /app/ link and writes to local outbox", async () => {
    const dir = await mkdtemp(join(tmpdir(), "whatsubb-outbox-test-"));
    try {
      const mailer = mailerFromEnv({
        MAIL_FROM: "noreply@whatsubb.test",
        MAIL_OUTBOX_DIR: dir,
      });
      expect(mailer.kind).toBe("outbox");
      const msg = formatReminderEmail({
        to: "user@example.test",
        billName: "Netflix Standard",
        dueDate: "2026-12-25",
        amountInMinorUnits: 34900,
        currency: "THB",
        targetKind: "due_date",
        origin: "https://whatsubb.example.test",
        idempotencyKey: "k-1",
      });
      expect(msg.text).toContain("Netflix Standard");
      expect(msg.text).toContain("2026-12-25");
      expect(msg.text).toContain("349.00 THB");
      expect(msg.text).toContain("https://whatsubb.example.test/app/");

      const result = await outboxEmailSender(dir, "noreply@whatsubb.test")(msg);
      expect(result?.messageId).toMatch(/^outbox-/);
      const lines = (await readFile(join(dir, "outbox.jsonl"), "utf8"))
        .trim()
        .split("\n");
      expect(lines).toHaveLength(1);
      const parsed = JSON.parse(lines[0]);
      expect(parsed.to).toBe("user@example.test");
      expect(parsed.text).toContain("349.00 THB");
      expect(parsed.idempotencyKey).toBe("k-1");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
