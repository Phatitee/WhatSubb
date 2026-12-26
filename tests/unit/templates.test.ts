import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyTemplate, emptyDraft, resolveDraft } from "../../lib/bill-draft";
import { isBillCategory, isBillingCycle, isValidLogoRef } from "../../lib/bills";
import {
  POPULAR_TEMPLATE_IDS, TEMPLATES_VERSION, TEMPLATE_CATALOG, TEMPLATE_GROUPS, findTemplate, searchTemplates, toBillTemplate,
} from "../../lib/templates";

const general = { choice: "general", vehicleName: "", renewalType: "" } as const;
const ids = (query: string) => searchTemplates(query).map((t) => t.id);

describe("C-06: the template catalog", () => {
  it("is versioned, and every entry is a bill the form can start from, without a price", () => {
    expect(TEMPLATES_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Set(TEMPLATE_CATALOG.map((t) => t.id)).size).toBe(TEMPLATE_CATALOG.length);
    for (const t of TEMPLATE_CATALOG) {
      for (const language of ["en", "th"] as const) {
        const start = toBillTemplate(t, language);
        expect(start.name.length, t.id).toBeGreaterThan(0);
        expect(start, t.id).not.toHaveProperty("amount");
        expect(isBillCategory(start.category), t.id).toBe(true);
        expect(isBillingCycle(start.cycle), t.id).toBe(true);
        if (start.logo) expect(isValidLogoRef(start.logo), t.id).toBe(true);
        if (start.logo?.startsWith("si:")) expect(existsSync(`public/brands/${start.logo.slice(3)}.svg`)).toBe(true);
      }
    }
  });

  it("covers every group, and the popular ones exist", () => {
    for (const group of TEMPLATE_GROUPS) expect(searchTemplates("", group).length, group).toBeGreaterThan(0);
    for (const id of POPULAR_TEMPLATE_IDS) expect(findTemplate(id), id).toBeDefined();
  });

  it("finds bills by Thai or English name, or by another word for them", () => {
    expect(ids("netflix")).toEqual(["netflix"]);
    expect(ids("NET FLIX")).toEqual(["netflix"]);
    expect(ids("ค่าไฟ")).toEqual(["electricity", "electricity-mea", "electricity-pea"]);
    expect(ids("กฟน")).toEqual(["electricity-mea"]);
    expect(ids("ps5")).toEqual(["playstation-plus"]);
    expect(ids("no such bill")).toEqual([]);
    expect(searchTemplates("เพลง", "streaming")).toEqual([]);
  });

  it("fills in the bill and leaves the amount empty", () => {
    const start = (id: string, language: "en" | "th" = "en") =>
      resolveDraft(applyTemplate(emptyDraft(), toBillTemplate(findTemplate(id)!, language)), general);
    expect(start("netflix")).toEqual({ name: "Netflix", amount: "", currency: "THB", cycle: "monthly", category: "subscription", logo: "si:netflix" });
    expect(start("electricity-mea", "th")).toEqual({ name: "ค่าไฟ (กฟน.)", amount: "", currency: "THB", cycle: "variable", category: "home_utilities", logo: "domain:mea.or.th" });
    expect(start("claude").currency).toBe("USD");
    expect(start("health-insurance").cycle).toBe("annual");
  });
});
