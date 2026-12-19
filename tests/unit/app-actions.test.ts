import { describe, expect, it } from "vitest";
import { loginUrl, parseAppAction, safeAppPath, withoutActionParam } from "../../lib/app-actions";

describe("Home Screen quick actions", () => {
  it("accepts only known action values", () => {
    expect(parseAppAction("?action=add")).toBe("add");
    expect(parseAppAction("?action=scan")).toBe("scan");
    expect(parseAppAction("?action=review")).toBe("review");
    expect(parseAppAction("?action=delete")).toBeNull();
    expect(parseAppAction("?action=")).toBeNull();
    expect(parseAppAction("?foo=1")).toBeNull();
  });

  it("removes the consumed action and keeps other parameters and the hash", () => {
    expect(withoutActionParam("/app/", "?action=add", "")).toBe("/app/");
    expect(withoutActionParam("/app/", "?utm=home&action=scan&x=1", "#top")).toBe("/app/?utm=home&x=1#top");
    expect(withoutActionParam("/app/", "?x=1", "")).toBeNull();
  });
});

describe("signed-out destinations", () => {
  it("keeps only safe paths inside the app", () => {
    expect(safeAppPath("/app/?action=add")).toBe("/app/?action=add");
    expect(safeAppPath("/app/calendar/")).toBe("/app/calendar/");
    expect(safeAppPath("/app/account/#email-sync")).toBe("/app/account/#email-sync");
    expect(safeAppPath("https://evil.example/app/")).toBeNull();
    expect(safeAppPath("//evil.example/app/")).toBeNull();
    expect(safeAppPath("/app//evil.example")).toBeNull();
    expect(safeAppPath("/app/\\evil")).toBeNull();
    expect(safeAppPath("/app/%2F%2Fevil")).toBeNull();
    expect(safeAppPath("/app/../login/")).toBeNull();
    expect(safeAppPath("/login/")).toBeNull();
    expect(safeAppPath("javascript:alert(1)")).toBeNull();
    expect(safeAppPath(null)).toBeNull();
  });

  it("carries a shortcut destination through sign-in, but not the plain Schedule page", () => {
    expect(loginUrl(undefined, { pathname: "/app/", search: "?action=scan", hash: "" })).toBe(
      "/login/?next=%2Fapp%2F%3Faction%3Dscan",
    );
    expect(loginUrl("expired", { pathname: "/app/calendar/", search: "", hash: "" })).toBe(
      "/login/?reason=expired&next=%2Fapp%2Fcalendar%2F",
    );
    expect(loginUrl(undefined, { pathname: "/app/", search: "", hash: "" })).toBe("/login/");
    expect(loginUrl(undefined, null)).toBe("/login/");
  });
});
