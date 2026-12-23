import jsQR from "jsqr";
import { describe, expect, it } from "vitest";
import {
  crc16,
  maskPromptPayId,
  parsePromptPayId,
  promptPayPayload,
  type PromptPayKind,
} from "../../lib/promptpay";
import { qrMatrix } from "../../lib/qr-image";

// Expected payloads are copied from two independent open-source projects, not from this encoder:
// [A] dtinth/promptpay-qr index.test.js, [B] kittinan/php-promptpay-qr tests/PromptPayTest.php.
const VECTORS: [source: string, kind: PromptPayKind, id: string, amount: number | undefined, payload: string][] = [
  ["A", "phone", "0801234567", undefined, "00020101021129370016A000000677010111011300668012345675802TH530376463046197"],
  ["A", "phone", "0000000000", 422, "00020101021229370016A000000677010111011300660000000005802TH530376454044.226304E469"],
  ["A", "ewallet", "012345678901234", undefined, "00020101021129390016A00000067701011103150123456789012345802TH530376463049781"],
  ["B", "phone", "0891234567", undefined, "00020101021129370016A000000677010111011300668912345675802TH5303764630429C1"],
  ["B", "phone", "0891234567", 1337133775, "00020101021229370016A000000677010111011300668912345675802TH5303764541113371337.756304B7D7"],
  ["B", "ewallet", "004999000288505", undefined, "00020101021129390016A00000067701011103150049990002885055802TH530376463041521"],
  ["B", "ewallet", "004999000288505", 10025, "00020101021229390016A00000067701011103150049990002885055802TH53037645406100.256304369A"],
  ["B", "ewallet", "004000006579718", 20050, "00020101021229390016A00000067701011103150040000065797185802TH53037645406200.5063048A37"],
];

/** Reads the QR back with jsQR, which shares no code with the encoder. */
function scan(payload: string): string | undefined {
  const matrix = qrMatrix(payload);
  const scale = 6;
  const quiet = 4;
  const size = (matrix.length + quiet * 2) * scale;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  matrix.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (!dark) return;
      for (let dy = 0; dy < scale; dy++)
        for (let dx = 0; dx < scale; dx++) {
          const at = (((y + quiet) * scale + dy) * size + (x + quiet) * scale + dx) * 4;
          pixels.set([0, 0, 0, 255], at);
        }
    }),
  );
  return jsQR(pixels, size, size)?.data;
}

describe("PromptPay payload", () => {
  it.each(VECTORS)("plan 4: matches the published payload [%s] %s %s %s", (_source, kind, id, amount, payload) => {
    expect(promptPayPayload({ kind, id }, amount)).toBe(payload);
  });

  it("plan 4: uses CRC-16/CCITT-FALSE, whose published check value is 29B1", () => {
    expect(crc16("123456789")).toBe("29B1");
  });

  it("plan 4: a changed digit no longer matches its checksum", () => {
    const payload = promptPayPayload({ kind: "phone", id: "0891234567" }, 10475);
    const body = payload.slice(0, -4);
    expect(crc16(body)).toBe(payload.slice(-4));
    expect(crc16(body.replace("104.75", "904.75"))).not.toBe(payload.slice(-4));
  });

  it("plan 5: the drawn QR reads back as the same payload", () => {
    for (const [, kind, id, amount, payload] of VECTORS) {
      expect(scan(promptPayPayload({ kind, id }, amount))).toBe(payload);
    }
  });

  it("always writes baht and satang, and refuses an amount that cannot be paid", () => {
    expect(promptPayPayload({ kind: "phone", id: "0891234567" }, 10000)).toContain("5406100.00");
    expect(promptPayPayload({ kind: "phone", id: "0891234567" }, 5)).toContain("54040.05");
    for (const bad of [0, -100, 104.75, Number.NaN]) {
      expect(() => promptPayPayload({ kind: "phone", id: "0891234567" }, bad)).toThrow(RangeError);
    }
  });
});

describe("PromptPay number", () => {
  it.each([
    ["089-123-4567", "0891234567"],
    [" 081 234 5678 ", "0812345678"],
    ["+66 89 123 4567", "0891234567"],
    ["66612345678", "0612345678"],
  ])("reads the phone number %s", (raw, id) => {
    expect(parsePromptPayId("phone", raw)).toEqual({ ok: true, id });
  });

  it("reads a 15-digit e-wallet ID", () => {
    expect(parsePromptPayId("ewallet", "004-999000288505")).toEqual({ ok: true, id: "004999000288505" });
  });

  it("plan 6: refuses a national ID number for either kind", () => {
    for (const kind of ["phone", "ewallet"] as const) {
      expect(parsePromptPayId(kind, "1234567890123")).toEqual({ ok: false, reason: "national_id" });
      expect(parsePromptPayId(kind, "1-2345-67890-12-3")).toEqual({ ok: false, reason: "national_id" });
    }
  });

  it.each([
    ["phone", ""],
    ["phone", "021234567"],
    ["phone", "0212345678"],
    ["phone", "089123456"],
    ["phone", "08912345678"],
    ["phone", "089123456x"],
    ["phone", "004999000288505"],
    ["ewallet", "0891234567"],
    ["ewallet", "0049990002885051"],
  ] as const)("refuses %s %s", (kind, raw) => {
    expect(parsePromptPayId(kind, raw)).toEqual({ ok: false, reason: "invalid" });
  });

  it("plan 17: shows only the last four digits", () => {
    expect(maskPromptPayId("phone", "4567")).toBe("•••-•••-4567");
    expect(maskPromptPayId("ewallet", "8505")).toBe("•••••••••••8505");
  });
});
