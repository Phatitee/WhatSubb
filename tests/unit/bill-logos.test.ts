import { describe, expect, it } from "vitest";
import { billMonogram, brandLogo } from "../../lib/bill-logos";

describe("local bill logos", () => {
  it("resolves normalized supported names and plan aliases to bundled assets", () => {
    expect(brandLogo("  Ｎｅｔｆｌｉｘ ")).toBe("/brands/netflix.svg");
    expect(brandLogo("Spotify  Premium")).toBe("/brands/spotify.svg");
    expect(brandLogo("YouTube Premium")).toBe("/brands/youtube.svg");
  });

  it("uses Unicode monograms without guessing a partial brand match", () => {
    expect(brandLogo("Netflix rentals")).toBeNull();
    expect(billMonogram("Car insurance")).toBe("CI");
    expect(billMonogram("ค่าไฟ")).toBe("ค่");
    expect(billMonogram("🚗")).toBe("·");
  });
});
