import { describe, expect, it } from "vitest";
import { parseMinorUnits, type Bill } from "../../lib/bills";
import {
  cleanMemberName,
  maxLeadDays,
  planCollections,
  splitSummary,
  planShares,
  shareMessage,
  shareTotals,
  splitEqually,
  splitLike,
  splitStartsOn,
  thaiPeriod,
  type PlannedShare,
} from "../../lib/splits";
import { sharingRule } from "../../lib/sharing-rules";
import type { SplitCollection } from "../../lib/splits-api";

const bill = (extra: Partial<Bill> = {}): Bill => ({
  id: "bill",
  name: "StreamBox",
  amountInMinorUnits: 41900,
  currency: "THB",
  cycle: "monthly",
  nextBillingDate: "2027-01-15",
  ...extra,
});

const members = (...amounts: (number | null)[]) =>
  amounts.map((amountInMinorUnits, i) => ({ id: `m${i + 1}`, amountInMinorUnits }));
const equal = (total: number, count: number, existing: PlannedShare[] = []) =>
  planShares({ total, mode: "equal", ownerAmount: null, members: members(...Array<null>(count).fill(null)), existing });

describe("splitting an amount", () => {
  it("plan 1: 419 between 4 people is 104.75 each", () => {
    expect(splitEqually(41900, 3)).toEqual({ owner: 10475, friends: [10475, 10475, 10475] });
  });

  it("plan 2: 100 between 3 people is 33.33 for friends and 33.34 for the owner", () => {
    expect(splitEqually(10000, 2)).toEqual({ owner: 3334, friends: [3333, 3333] });
  });

  it("the shares always add up to the bill", () => {
    for (const total of [101, 9999, 41901, 9_999_999_900]) {
      for (let friends = 1; friends <= 20; friends++) {
        const split = splitEqually(total, friends)!;
        expect(split.owner + split.friends.reduce((a, b) => a + b, 0)).toBe(total);
        expect(split.owner).toBeGreaterThanOrEqual(split.friends[0]);
      }
    }
  });

  it("does not make a share of nothing", () => {
    expect(splitEqually(3, 3)).toBeNull();
    expect(splitEqually(4, 3)).toEqual({ owner: 1, friends: [1, 1, 1] });
  });

  it("plan 3: custom amounts must equal the bill", () => {
    const custom = (owner: number, ...friends: number[]) =>
      planShares({ total: 41900, mode: "custom", ownerAmount: owner, members: members(...friends), existing: [] });
    expect(custom(10000, 20000, 10000)).toEqual({ ok: false, reason: "mismatch" });
    expect(custom(10000, 20000, 12000)).toEqual({ ok: false, reason: "mismatch" });
    expect(custom(0, 20000, 21900)).toMatchObject({ ok: true, owner: 0 });
    expect(custom(9900, 20000, 12000)).toEqual({
      ok: true,
      owner: 9900,
      shares: [
        { memberId: "m1", amountInMinorUnits: 20000, status: "unpaid" },
        { memberId: "m2", amountInMinorUnits: 12000, status: "unpaid" },
      ],
    });
  });
});

describe("updating a period that already exists", () => {
  const paid = (memberId: string, amountInMinorUnits: number): PlannedShare => ({ memberId, amountInMinorUnits, status: "paid" });
  const unpaid = (memberId: string, amountInMinorUnits: number): PlannedShare => ({ memberId, amountInMinorUnits, status: "unpaid" });

  it("plan 10: keeps a paid share as it was and gives the difference to the owner", () => {
    expect(equal(44900, 3, [paid("m1", 10475), unpaid("m2", 10475), { ...unpaid("m3", 10475), status: "skipped" }])).toEqual({
      ok: true,
      owner: 44900 - 10475 - 11225 - 11225,
      shares: [paid("m1", 10475), unpaid("m2", 11225), { memberId: "m3", amountInMinorUnits: 11225, status: "skipped" }],
    });
  });

  it("drops a removed friend who has not paid and keeps one who has", () => {
    expect(equal(41900, 2, [unpaid("m1", 10475), unpaid("m2", 10475), unpaid("gone", 10475)])).toMatchObject({
      ok: true,
      owner: 13968,
      shares: [{ memberId: "m1", amountInMinorUnits: 13966 }, { memberId: "m2", amountInMinorUnits: 13966 }],
    });
    // The friend who paid still counts as a person for this period, so nobody else pays more.
    expect(equal(41900, 2, [unpaid("m1", 10475), unpaid("m2", 10475), paid("gone", 10475)])).toMatchObject({
      ok: true,
      owner: 10475,
      shares: [{ memberId: "m1", amountInMinorUnits: 10475 }, { memberId: "m2", amountInMinorUnits: 10475 }, paid("gone", 10475)],
    });
  });

  it("refuses when friends already paid more than the new bill", () => {
    expect(equal(10000, 2, [paid("m1", 10475), unpaid("m2", 10475)])).toEqual({ ok: false, reason: "paid_exceeds" });
  });
});

describe("the baht amount of a bill in another currency", () => {
  it("plan 15: splits the baht the owner entered, never a converted amount", () => {
    // 20.00 USD between 3 people, for which the owner paid 720.00 baht.
    expect(splitLike(72000, 668, [666, 666])).toEqual({ owner: 24000, friends: [24000, 24000] });
    // Custom shares keep their proportions, and the owner takes the leftover satang.
    expect(splitLike(72001, 500, [1000, 500])).toEqual({ owner: 18001, friends: [36000, 18000] });
    expect(splitLike(2, 668, [666, 666])).toBeNull();
  });
});

describe("totals", () => {
  it("plan 7: paid and skipped shares are not outstanding", () => {
    const share = (status: PlannedShare["status"]) => ({ status, amountInMinorUnits: 10475 });
    expect(shareTotals([share("unpaid"), share("unpaid"), share("unpaid")])).toEqual({ expected: 31425, collected: 0, outstanding: 31425, unpaidCount: 3 });
    expect(shareTotals([share("paid"), share("unpaid"), share("unpaid")])).toEqual({ expected: 31425, collected: 10475, outstanding: 20950, unpaidCount: 2 });
    expect(shareTotals([share("paid"), share("skipped"), share("unpaid")])).toEqual({ expected: 20950, collected: 10475, outstanding: 10475, unpaidCount: 1 });
  });
});

describe("what the owner sees", () => {
  const period = (dueDate: string, statuses: PlannedShare["status"][], extra: Partial<SplitCollection> = {}): SplitCollection => ({
    id: dueDate, dueDate, currency: "THB", amountInMinorUnits: 41900, ownerAmountInMinorUnits: 10475,
    thbAmountInMinorUnits: null, thbOwnerAmountInMinorUnits: null,
    shares: statuses.map((status, i) => ({
      id: `${dueDate}-${i}`, memberId: `m${i}`, name: `Friend ${i}`, amountInMinorUnits: 10475, thbAmountInMinorUnits: null, status,
    })),
    ...extra,
  });

  it("plan 11: an unpaid share is carried on its own and never added to the new share", () => {
    const summary = splitSummary([
      period("2027-02-15", ["unpaid", "unpaid", "paid"]),
      period("2027-01-15", ["unpaid", "skipped", "paid"]),
    ]);
    expect(summary.current?.shares.map((share) => share.amountInMinorUnits)).toEqual([10475, 10475, 10475]);
    expect(summary.carried.map(({ share, collection }) => [share.memberId, collection.dueDate, share.amountInMinorUnits])).toEqual([["m0", "2027-01-15", 10475]]);
    expect(summary.carriedTotal).toEqual([{ currency: "THB", amountInMinorUnits: 10475 }]);
    expect(summary.collected).toEqual([{ currency: "THB", amountInMinorUnits: 10475 }]);
    expect(summary.outstanding).toEqual([{ currency: "THB", amountInMinorUnits: 31425 }]);
    expect(summary.yours).toEqual({ currency: "THB", amountInMinorUnits: 10475 });
  });

  it("plan 15: never adds baht and dollars together", () => {
    const usd = { currency: "USD" as const, amountInMinorUnits: 2000, ownerAmountInMinorUnits: 668 };
    const baht = period("2027-01-15", ["unpaid"], { ...usd, thbAmountInMinorUnits: 72000, thbOwnerAmountInMinorUnits: 24000 });
    baht.shares[0].thbAmountInMinorUnits = 24000;
    const summary = splitSummary([period("2027-02-15", ["unpaid"], usd), baht]);
    expect(summary.outstanding).toEqual([
      { currency: "THB", amountInMinorUnits: 24000 },
      { currency: "USD", amountInMinorUnits: 10475 },
    ]);
  });
});

describe("which periods to create", () => {
  const plan = (today: string, extra: Partial<Parameters<typeof planCollections>[0]> = {}) =>
    planCollections({ bill: bill(), today, leadDays: 3, startsOn: "2027-01-01", collections: [], ...extra });
  const dates = (result: ReturnType<typeof planCollections>) => result.create.map((c) => c.dueDate);

  it("plan 9: creates a period exactly the chosen number of days before the charge", () => {
    expect(dates(plan("2027-01-11"))).toEqual([]);
    expect(plan("2027-01-12").create).toEqual([{ dueDate: "2027-01-15", amountInMinorUnits: 41900 }]);
    expect(dates(plan("2027-01-14", { leadDays: 0 }))).toEqual([]);
    expect(dates(plan("2027-01-15", { leadDays: 0 }))).toEqual(["2027-01-15"]);
  });

  it("plan 8: an existing period is not created again", () => {
    expect(plan("2027-01-14", { collections: [{ dueDate: "2027-01-15", paid: false }] })).toEqual({ move: null, create: [] });
  });

  it("keeps following the calendar when the bill is never marked paid", () => {
    expect(dates(plan("2027-03-13", { collections: [{ dueDate: "2027-01-15", paid: false }] }))).toEqual(["2027-02-15", "2027-03-15"]);
  });

  it("creates the next period after the bill is marked paid", () => {
    const next = bill({ nextBillingDate: "2027-02-15" });
    expect(dates(plan("2027-01-16", { bill: next, collections: [{ dueDate: "2027-01-15", paid: true }] }))).toEqual([]);
    expect(dates(plan("2027-02-12", { bill: next, collections: [{ dueDate: "2027-01-15", paid: true }] }))).toEqual(["2027-02-15"]);
  });

  it("plan 14: a corrected billing date moves the open period instead of adding one", () => {
    const later = bill({ nextBillingDate: "2027-01-20" });
    expect(plan("2027-01-18", { bill: later, collections: [{ dueDate: "2027-01-15", paid: false }] })).toEqual({
      move: { from: "2027-01-15", to: "2027-01-20" },
      create: [],
    });
    const earlier = bill({ nextBillingDate: "2027-01-10" });
    expect(plan("2027-01-12", { bill: earlier, collections: [{ dueDate: "2027-01-15", paid: false }] }).move).toEqual({ from: "2027-01-15", to: "2027-01-10" });
    // A whole period later is the next charge, not a correction.
    const next = bill({ nextBillingDate: "2027-02-15" });
    expect(plan("2027-01-18", { bill: next, collections: [{ dueDate: "2027-01-15", paid: false }] })).toEqual({ move: null, create: [] });
  });

  it("undoing the bill's payment does not disturb the period created after it", () => {
    const collections = [{ dueDate: "2027-01-15", paid: false }, { dueDate: "2027-02-15", paid: false }];
    expect(plan("2027-01-16", { collections, leadDays: 30 })).toEqual({ move: null, create: [] });
    expect(plan("2027-01-16", { collections, leadDays: 3 })).toEqual({ move: null, create: [] });
  });

  it("plan 14: the 31st becomes the last day of February and returns to the 31st", () => {
    const end = bill({ nextBillingDate: "2027-01-31", billingAnchorDay: 31 });
    expect(dates(plan("2027-04-01", { bill: end }))).toEqual(["2027-01-31", "2027-02-28", "2027-03-31"]);
  });

  it("stops after the last instalment and follows each custom date's own amount", () => {
    const loan = bill({ cycle: "installments", installmentsTotal: 10, installmentsPaid: 8 });
    expect(dates(plan("2027-06-01", { bill: loan }))).toEqual(["2027-01-15", "2027-02-15"]);
    const custom = bill({
      cycle: "custom_dates",
      nextBillingDate: "",
      amountInMinorUnits: 30000,
      customDates: [{ month: 1, day: 15, amountInMinorUnits: 10000 }, { month: 7, day: 15, amountInMinorUnits: 20000 }],
    });
    expect(plan("2027-07-13", { bill: custom, startsOn: "2027-07-01" }).create).toEqual([{ dueDate: "2027-07-15", amountInMinorUnits: 20000 }]);
  });

  it("collecting starts after the previous charge, so only one period is upcoming at a time", () => {
    expect(maxLeadDays(bill({ cycle: "weekly" }))).toBe(6);
    expect(maxLeadDays(bill())).toBe(27);
    expect(maxLeadDays(bill({ cycle: "every_n_months", cycleInterval: 1 }))).toBe(27);
    expect(maxLeadDays(bill({ cycle: "every_n_months", cycleInterval: 3 }))).toBe(30);
    expect(maxLeadDays(bill({ cycle: "annual" }))).toBe(30);
    // The shortest month: a period for 28 Feb is never created on or before 31 Jan.
    const end = bill({ nextBillingDate: "2027-01-31", billingAnchorDay: 31 });
    expect(dates(plan("2027-01-31", { bill: end, leadDays: 27 }))).toEqual(["2027-01-31"]);
    expect(dates(plan("2027-02-01", { bill: end, leadDays: 27 }))).toEqual(["2027-01-31", "2027-02-28"]);
  });

  it("a new split starts with the next charge, or the last one when none is close", () => {
    expect(splitStartsOn(bill(), "2027-01-12", 3)).toBe("2027-01-15");
    expect(splitStartsOn(bill(), "2027-01-01", 3)).toBe("2027-01-01");
    expect(splitStartsOn(bill({ nextBillingDate: "2027-01-05" }), "2027-01-12", 3)).toBe("2027-01-05");
    expect(splitStartsOn(bill({ nextBillingDate: "2027-01-05", cycle: "weekly" }), "2027-01-11", 3)).toBe("2027-01-12");
    const custom = bill({ cycle: "custom_dates", nextBillingDate: "", customDates: [15, 20].map((day) => ({ month: 1, day, amountInMinorUnits: 10000 })) });
    expect(splitStartsOn(custom, "2027-01-12", 30)).toBe("2027-01-15");
  });

  it("creates nothing before the split started or for a bill without a date", () => {
    expect(dates(plan("2027-03-13", { startsOn: "2027-03-01" }))).toEqual(["2027-03-15"]);
    expect(dates(plan("2027-03-13", { bill: bill({ nextBillingDate: "" }) }))).toEqual([]);
  });
});

describe("text", () => {
  it("writes the suggested message", () => {
    expect(shareMessage({ service: "StreamBox", cycle: "monthly", dueDate: "2027-01-15", amountInMinorUnits: 10475, everyoneSame: true })).toBe(
      "ค่า StreamBox เดือนมกราคม คนละ 104.75 บาท สแกน QR นี้ได้เลย ขอบคุณนะ",
    );
    expect(shareMessage({ service: "StreamBox", cycle: "weekly", dueDate: "2027-12-05", amountInMinorUnits: 123450, everyoneSame: false })).toBe(
      "ค่า StreamBox รอบ 5 ธันวาคม ส่วนของคุณ 1,234.50 บาท สแกน QR นี้ได้เลย ขอบคุณนะ",
    );
    expect(thaiPeriod("monthly", "2027-01-15")).toBe("เดือนมกราคม 2570");
  });

  it("cleans member names and refuses ones that are not a name", () => {
    expect(cleanMemberName("  Nok   Test ")).toBe("Nok Test");
    expect(cleanMemberName("ก".repeat(40))).toBe("ก".repeat(40));
    for (const bad of ["", "   ", "ก".repeat(41), "a\u0000b", 5, null]) expect(cleanMemberName(bad)).toBeUndefined();
  });

  it("a name that is really a phone number or email is refused, so contact details are not collected", () => {
    for (const bad of ["0812345678", "081-234-5678", "nok@example.test", "+66 81 234 5678"]) expect(cleanMemberName(bad)).toBeUndefined();
    expect(cleanMemberName("Nok 2")).toBe("Nok 2");
  });

  it("reads typed money without floating point", () => {
    expect(parseMinorUnits("104.75")).toBe(10475);
    expect(parseMinorUnits(" 1,104.7 ")).toBe(110470);
    expect(parseMinorUnits("0")).toBe(0);
    for (const bad of ["", "-1", "1.234", "abc", "1e3", "1,10"]) expect(parseMinorUnits(bad)).toBeNull();
  });
});

describe("provider sharing rules", () => {
  it("links only to the official page of a provider that was checked", () => {
    expect(sharingRule({ name: "Netflix Standard" })?.url).toBe("https://help.netflix.com/en/node/123277");
    expect(sharingRule({ name: "Family plan", logo: "si:spotify" })?.url).toMatch(/^https:\/\/www\.spotify\.com\//);
    expect(sharingRule({ name: "YouTube Premium" })?.url).toMatch(/^https:\/\/support\.google\.com\/youtube\//);
    expect(sharingRule({ name: "iCloud+" })?.url).toMatch(/^https:\/\/www\.apple\.com\//);
    expect(sharingRule({ name: "StreamBox" })).toBeNull();
    expect(sharingRule({ name: "Electricity", logo: null })).toBeNull();
  });

  it("localizes every provider sharing note in Thai while keeping the source name and official link unchanged", () => {
    const cases = [
      { bill: { name: "Netflix Standard" }, source: "Netflix Help Center", url: "https://help.netflix.com/en/node/123277", expectedTh: /นอกครัวเรือนเดียวกัน/ },
      { bill: { name: "Spotify Family" }, source: "Spotify Paid Subscription Terms", url: "https://www.spotify.com/us/legal/premium-family-terms/", expectedTh: /ที่อยู่เดียวกัน/ },
      { bill: { name: "YouTube Premium" }, source: "YouTube Help", url: "https://support.google.com/youtube/answer/7507744", expectedTh: /สูงสุด 5 คน/ },
      { bill: { name: "iCloud+" }, source: "Apple Family Sharing", url: "https://www.apple.com/family-sharing/", expectedTh: /สูงสุด 5 คน/ },
    ];
    for (const item of cases) {
      const en = sharingRule(item.bill, "en");
      const th = sharingRule(item.bill, "th");
      expect(en).not.toBeNull();
      expect(th).not.toBeNull();
      expect(th!.source).toBe(item.source);
      expect(th!.url).toBe(item.url);
      expect(th!.text).toMatch(item.expectedTh);
      expect(th!.text).not.toBe(en!.text);
      expect(th!.text).not.toMatch(/[๐-๙]/);
    }
  });
});
