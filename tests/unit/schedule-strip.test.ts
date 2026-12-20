import { describe, expect, it } from "vitest";
import { scheduleRangeLabel, scheduleStripDays, scheduleStripStart } from "../../lib/dashboard";

// Expected dates are written out by hand from a calendar, not computed the way the code does.
describe("Schedule strip: seven dates with today in slot four", () => {
  it("opens on 17–23 Dec when today is Sunday 20 December 2026", () => {
    expect(scheduleStripDays("2026-12-20", 0)).toEqual([
      "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23",
    ]);
  });

  it("moves the whole strip by seven days per arrow press", () => {
    expect(scheduleStripDays("2026-12-20", 1)).toEqual([
      "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30",
    ]);
    expect(scheduleStripDays("2026-12-20", -1)).toEqual([
      "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16",
    ]);
  });

  it("crosses the new year on the second next press", () => {
    expect(scheduleStripDays("2026-12-20", 2)).toEqual([
      "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-06",
    ]);
  });

  it("comes back to 17–23 Dec after next twice, previous three times and Today (offset 0)", () => {
    let offset = 0;
    offset += 2;
    offset -= 3;
    expect(scheduleStripStart("2026-12-20", offset)).toBe("2026-12-10");
    offset = 0;
    expect(scheduleStripStart("2026-12-20", offset)).toBe("2026-12-17");
  });

  it("keeps today in slot four whatever the weekday", () => {
    const week = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
    for (const today of week) {
      expect(scheduleStripDays(today, 0).indexOf(today)).toBe(3);
    }
  });

  it("spans a month and a year boundary around 1 January", () => {
    expect(scheduleStripDays("2027-01-01", 0)).toEqual([
      "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04",
    ]);
  });

  it("includes 29 February in a leap year and skips it otherwise", () => {
    expect(scheduleStripDays("2028-02-29", 0)).toEqual([
      "2028-02-26", "2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01", "2028-03-02", "2028-03-03",
    ]);
    expect(scheduleStripDays("2027-02-27", 0)).toEqual([
      "2027-02-24", "2027-02-25", "2027-02-26", "2027-02-27", "2027-02-28", "2027-03-01", "2027-03-02",
    ]);
  });
});

describe("Schedule header range labels", () => {
  it("shortens a range inside one month", () => {
    expect(scheduleRangeLabel("2026-12-24", "2026-12-30")).toEqual({
      short: "24–30 Dec",
      full: "24 December 2026 to 30 December 2026",
    });
  });

  it("names both months across a month or year boundary and keeps the years for screen readers", () => {
    expect(scheduleRangeLabel("2026-12-31", "2027-01-06")).toEqual({
      short: "31 Dec–6 Jan",
      full: "31 December 2026 to 6 January 2027",
    });
    expect(scheduleRangeLabel("2028-02-26", "2028-03-03").short).toBe("26 Feb–3 Mar");
  });
});
