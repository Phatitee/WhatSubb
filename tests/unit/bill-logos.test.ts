import { describe, expect, it } from "vitest";
import { billMonogram, brandLogo, resolveBillLogo } from "../../lib/bill-logos";

describe("local bill logos", () => {
  it("resolves normalized supported names and plan aliases to bundled assets", () => {
    expect(brandLogo("  Ｎｅｔｆｌｉｘ ")).toBe("/brands/netflix.svg");
    expect(brandLogo("Spotify  Premium")).toBe("/brands/spotify.svg");
    expect(brandLogo("YouTube Premium")).toBe("/brands/youtube.svg");
  });

  it("prefers explicit persisted logo refs (si: or domain:) over name matching", () => {
    expect(resolveBillLogo("Electricity", "domain:mea.or.th")).toBe("/api/v1/logos?domain=mea.or.th");
    expect(resolveBillLogo("Custom stream", "si:spotify")).toBe("/brands/spotify.svg");
    expect(resolveBillLogo("Netflix", null)).toBe("/brands/netflix.svg");
    expect(resolveBillLogo("Unknown bill", "si:not-bundled")).toBeNull();
  });

  it("uses Unicode monograms without guessing a partial brand match", () => {
    expect(brandLogo("Netflix rentals")).toBeNull();
    expect(billMonogram("Car insurance")).toBe("CI");
    expect(billMonogram("ค่าไฟ")).toBe("ค่");
    expect(billMonogram("🚗")).toBe("·");
  });
});
