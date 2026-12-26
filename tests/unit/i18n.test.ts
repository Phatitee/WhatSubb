import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDayMonth,
  formatMajorMoney,
  formatMoney,
  formatMonthYear,
  formatWeekday,
  formatYear,
  isLocale,
  pickCatalog,
  resolveLocale,
  type Catalog,
} from "../../lib/i18n";
import { commonCatalog } from "../../lib/i18n/messages/common";
import { compareBenefits } from "../../lib/feed";
import { isEnglishSourceText } from "../../lib/feed-view";
import { introLabel } from "../../lib/scenario";
import { matchEvidenceToSubscriptions } from "../../lib/discovery";
import { receiptActionError } from "../../lib/receipts-api";
import { ApiError, postAuthWithLocaleFallback } from "../../lib/tracker-api";

const MESSAGES = join(__dirname, "../../lib/i18n/messages");

/** Lists what differs between the English and the Thai side of one namespace. */
function mismatches(en: unknown, th: unknown, path: string): string[] {
  if (th === undefined) return [`${path}: missing Thai`];
  if (en === undefined) return [`${path}: missing English`];
  if (typeof en !== typeof th) return [`${path}: ${typeof en} in English, ${typeof th} in Thai`];
  if (typeof en === "string") {
    return en.trim() && (th as string).trim() ? [] : [`${path}: empty text`];
  }
  if (typeof en === "function") {
    return (th as Function).length <= en.length ? [] : [`${path}: Thai asks for more parameters`];
  }
  if (en && typeof en === "object") {
    const other = th as Record<string, unknown>;
    const keys = new Set([...Object.keys(en), ...Object.keys(other)]);
    return [...keys].flatMap((key) =>
      mismatches((en as Record<string, unknown>)[key], other[key], `${path}.${key}`),
    );
  }
  return [];
}

describe("message catalogues", () => {
  const files = readdirSync(MESSAGES).filter((name) => /\.tsx?$/.test(name));

  it("has at least one namespace to check", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  it.each(files)("%s has every key in both languages", async (file) => {
    const module = (await import(join(MESSAGES, file))) as Record<string, unknown>;
    const catalogs = Object.entries(module).filter(
      (entry): entry is [string, Catalog<unknown>] =>
        Boolean(entry[1]) && typeof entry[1] === "object" && "en" in (entry[1] as object),
    );
    expect(catalogs.length).toBeGreaterThan(0);
    for (const [name, catalog] of catalogs) {
      expect(mismatches(catalog.en, catalog.th, name)).toEqual([]);
    }
  });

  it("reports a key that is missing from either language", () => {
    expect(mismatches({ a: "A", b: "B" }, { a: "ก" }, "x")).toEqual(["x.b: missing Thai"]);
    expect(mismatches({ a: "A" }, { a: "ก", c: "ค" }, "x")).toEqual(["x.c: missing English"]);
  });
});

describe("choosing a language", () => {
  it("keeps the saved choice over the browser language", () => {
    expect(resolveLocale("en", ["th-TH"])).toBe("en");
    expect(resolveLocale("th", ["en-US"])).toBe("th");
  });

  it("otherwise follows the first browser language the app speaks", () => {
    expect(resolveLocale(null, ["ja", "th-TH", "en"])).toBe("th");
    expect(resolveLocale(null, ["en-GB", "th"])).toBe("en");
    expect(resolveLocale(null, ["fr"])).toBe("en");
    expect(resolveLocale("xx", [])).toBe("en");
  });

  it("accepts only the two languages", () => {
    expect([isLocale("th"), isLocale("en"), isLocale("TH"), isLocale(null)]).toEqual([true, true, false, false]);
  });
});

describe("dates and money", () => {
  it("shows Buddhist-era years with 0-9 digits in Thai", () => {
    const options = { day: "numeric", month: "short", year: "numeric" } as const;
    expect(formatDate("2026-12-27", "th", options)).toBe("27 ธ.ค. 2569");
    expect(formatDate("2026-12-27", "en", options)).toBe("27 Dec 2026");
    expect(formatYear(2026, "th")).toBe("2569");
    expect(formatYear(2026, "en")).toBe("2026");
  });

  it("returns an empty text for a date that is not ISO", () => {
    expect(formatDate("", "th")).toBe("");
    expect(formatDate("not a date", "en")).toBe("");
  });

  it("names baht in Thai and keeps the currency code in English", () => {
    expect(formatMoney(123450, "THB", "en")).toBe("1,234.50 THB");
    expect(formatMoney(123450, "THB", "th")).toBe("1,234.50 บาท");
    expect(formatMoney(-999, "USD", "th")).toBe("-9.99 USD");
    expect(formatMoney(0, "THB", "th")).toBe("0.00 บาท");
    expect(formatMajorMoney(349, "THB", "th", 0)).toBe("349 บาท");
    expect(formatMajorMoney(349, "THB", "en", 0)).toBe("349 THB");
  });

  it("handles leap days, month-year, day-month, and weekdays with 0-9 digits", () => {
    expect(formatDate("2028-02-29", "th")).toBe("29 ก.พ. 2571");
    expect(formatMonthYear("2026-12-27", "th")).toBe("ธันวาคม 2569");
    expect(formatMonthYear("2026-12-27", "en")).toBe("December 2026");
    expect(formatDayMonth("2026-12-27", "th")).toBe("27 ธ.ค.");
    expect(formatDayMonth("2026-12-27", "en")).toBe("27 Dec");
    expect(formatWeekday("2026-12-21", "th", "narrow")).toBe("จ");
    expect(formatWeekday("2026-12-21", "en", "short")).toBe("Mon");
  });

  it("picks the matching language branch from a catalog", () => {
    expect(pickCatalog(commonCatalog, "en").nav.schedule).toBe("Schedule");
    expect(pickCatalog(commonCatalog, "th").nav.schedule).toBe("กำหนดจ่าย");
  });

  it("does not claim CSV export in Account language hints", () => {
    expect(commonCatalog.en.language.hint).not.toMatch(/\bcsv\b/i);
    expect(commonCatalog.th.language.hint).not.toMatch(/csv/i);
  });
});

describe("deploy-order backwards compatibility for auth locale", () => {
  it("retries once without locale when an older API rejects unknown fields with a bare 400", async () => {
    for (const path of [
      "/auth/signup",
      "/auth/resend-verification",
      "/auth/forgot-password",
    ] as const) {
      const seen: Array<Record<string, unknown>> = [];
      const mockApi = async (
        _p: string,
        _m = "GET",
        body?: object,
      ): Promise<Response> => {
        const record = { ...(body as Record<string, unknown>) };
        seen.push(record);
        if ("locale" in record) {
          throw new ApiError(400, undefined, "Bad Request");
        }
        return new Response(JSON.stringify({ accepted: true }), { status: 202 });
      };

      const res = await postAuthWithLocaleFallback(
        path,
        { email: "ploy@example.test" },
        "th",
        mockApi as typeof import("../../lib/tracker-api").api,
      );
      expect(res.status).toBe(202);
      expect(seen).toEqual([
        { email: "ploy@example.test", locale: "th" },
        { email: "ploy@example.test" },
      ]);
    }
  });

  it("does not retry explicit validation errors or rate limits", async () => {
    for (const err of [
      new ApiError(400, "Bad Request", "Invalid email"),
      new ApiError(429, "Too Many Requests", "Too many requests"),
    ]) {
      let calls = 0;
      const mockApi = async () => {
        calls += 1;
        throw err;
      };
      await expect(
        postAuthWithLocaleFallback(
          "/auth/forgot-password",
          { email: "bad" },
          "th",
          mockApi as typeof import("../../lib/tracker-api").api,
        ),
      ).rejects.toBe(err);
      expect(calls).toBe(1);
    }
  });
});

describe("API-generated and source-language localization helpers", () => {
  it("localizes Feed benefit diffs, promo intro labels, and discovery match reasons", () => {
    expect(compareBenefits({ ads: false }, { ads: true }, "en").differences[0]).toMatchObject({
      from: "No ads",
      to: "With ads",
    });
    expect(compareBenefits({ ads: false }, { ads: true }, "th").differences[0]).toMatchObject({
      from: "ไม่มีโฆษณา",
      to: "มีโฆษณา",
    });

    expect(
      introLabel({ currency: "THB", promo: { amountMinor: 7900, basis: "total", months: 3 } }, "th"),
    ).toBe("รวม 79.00 บาท สำหรับ 3 เดือน");
    expect(
      introLabel({ currency: "THB", promo: { amountMinor: 9900, basis: "per_month", months: 3 } }, "th"),
    ).toBe("99.00 บาท ต่อเดือน นาน 3 เดือน");

    const matchTh = matchEvidenceToSubscriptions(
      { merchantKey: "netflix", accountKey: "", amountInMinorUnits: 41900, currency: "THB", cycle: "monthly" },
      [{ id: "sub-1", name: "Netflix", status: "active", amountInMinorUnits: 41900, currency: "THB", cycle: "monthly", accountKey: "" }],
      "th",
    );
    expect(matchTh.type).toBe("ambiguous");
    if (matchTh.type === "ambiguous") {
      expect(matchTh.reason).toContain("ชื่อบริการตรงกัน");
      expect(matchTh.reason).not.toMatch(/Same service name/i);
    }
  });

  it("identifies English source text for the Thai original-language label without touching Thai copy", () => {
    expect(isEnglishSourceText("AIS PLAY + Netflix Standard bundle", "Save 70 THB per month.")).toBe(true);
    expect(isEnglishSourceText("บิล Netflix ของคุณปรับราคาขึ้น")).toBe(false);
    expect(isEnglishSourceText("Netflix ปรับราคาแพ็กเกจ Standard")).toBe(false);
    expect(isEnglishSourceText("")).toBe(false);
  });

  it("maps receipt API error codes in Thai and never leaks raw English server messages", () => {
    const known = new ApiError(503, "receipt_ocr_not_configured");
    known.message = "Receipt scanning is not configured yet.";
    expect(receiptActionError(known, "สแกนไม่สำเร็จ", "th")).toBe(
      "ระบบสแกนใบเสร็จยังไม่พร้อมใช้งานในขณะนี้",
    );

    const unknown = new ApiError(400, "unexpected_code");
    unknown.message = "Some raw English error from server";
    expect(receiptActionError(unknown, "อัปโหลดไม่สำเร็จ", "th")).toBe("อัปโหลดไม่สำเร็จ");
    expect(receiptActionError(unknown, "Upload failed", "en")).toBe("Some raw English error from server");
  });
});
