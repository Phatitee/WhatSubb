import { describe, expect, it } from "vitest";
import { userInitials } from "../../lib/user-initials";

describe("userInitials", () => {
  it("uses the first two letters for a single-word name", () => {
    expect(userInitials("Ploy")).toBe("PL");
    expect(userInitials("A")).toBe("A");
  });

  it("ignores parenthetical and bracketed qualifiers like (Demo)", () => {
    expect(userInitials("Ploy (Demo)")).toBe("PL");
    expect(userInitials("Ploy [Test]")).toBe("PL");
    expect(userInitials("Ploy Srisai (Demo)")).toBe("PS");
  });

  it("uses the first letter of the first two words and skips punctuation", () => {
    expect(userInitials("Ploy Srisai")).toBe("PS");
    expect(userInitials("P. Smith")).toBe("PS");
    expect(userInitials("Ploy & Co")).toBe("PC");
  });

  it("falls back cleanly for qualifier-only or empty names", () => {
    expect(userInitials("(Demo)")).toBe("DE");
    expect(userInitials("")).toBe("WS");
    expect(userInitials("   ")).toBe("WS");
    expect(userInitials("()")).toBe("WS");
  });

  it("supports Thai Unicode names without emitting punctuation or stray marks", () => {
    expect(userInitials("พลอย")).toBe("พล");
    expect(userInitials("พลอย สวย")).toBe("พส");
    expect(userInitials("พิม (Demo)")).toBe("พม");
  });
});
