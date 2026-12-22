// PromptPay numbers and the Thai QR Payment payload (EMVCo merchant-presented format).
// The payload is built here so the number is never sent to an outside QR service.

export const PROMPTPAY_KINDS = ["phone", "ewallet"] as const;
export type PromptPayKind = (typeof PROMPTPAY_KINDS)[number];
export type PromptPayTarget = { kind: PromptPayKind; id: string };

export const PROMPTPAY_NAME_MAX = 60;

export function isPromptPayKind(value: unknown): value is PromptPayKind {
  return typeof value === "string" && (PROMPTPAY_KINDS as readonly string[]).includes(value);
}

export type ParsedPromptPayId = { ok: true; id: string } | { ok: false; reason: "national_id" | "invalid" };

/**
 * Reads a Thai mobile number or a 15-digit e-wallet ID. A 13-digit number is a national ID or
 * tax ID; PromptPay supports those, but WhatSubb never accepts or stores one.
 */
export function parsePromptPayId(kind: PromptPayKind, raw: string): ParsedPromptPayId {
  const compact = raw.replace(/[\s\-()]/g, "").replace(/^\+/, "");
  if (!/^\d+$/.test(compact)) return { ok: false, reason: "invalid" };
  if (compact.length === 13) return { ok: false, reason: "national_id" };
  if (kind === "ewallet") {
    return compact.length === 15 ? { ok: true, id: compact } : { ok: false, reason: "invalid" };
  }
  const local = /^66[689]\d{8}$/.test(compact) ? "0" + compact.slice(2) : compact;
  return /^0[689]\d{8}$/.test(local) ? { ok: true, id: local } : { ok: false, reason: "invalid" };
}

/** What the app shows in place of the number. */
export function maskPromptPayId(kind: PromptPayKind, last4: string): string {
  return kind === "phone" ? `•••-•••-${last4}` : `•••••••••••${last4}`;
}

/** CRC-16/CCITT-FALSE (polynomial 0x1021, initial value 0xFFFF), as four hex digits. */
export function crc16(text: string): string {
  let crc = 0xffff;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function field(id: string, value: string): string {
  return id + String(value.length).padStart(2, "0") + value;
}

function bahtText(satang: number): string {
  if (!Number.isSafeInteger(satang) || satang < 1) throw new RangeError("Invalid PromptPay amount");
  return `${Math.floor(satang / 100)}.${String(satang % 100).padStart(2, "0")}`;
}

/** The text inside the QR. With an amount it is a one-time QR for exactly that many satang. */
export function promptPayPayload(target: PromptPayTarget, satang?: number): string {
  const account =
    target.kind === "phone"
      ? field("01", "0066" + target.id.slice(1))
      : field("03", target.id);
  const body = [
    field("00", "01"),
    field("01", satang === undefined ? "11" : "12"),
    field("29", field("00", "A000000677010111") + account),
    field("58", "TH"),
    field("53", "764"),
    ...(satang === undefined ? [] : [field("54", bahtText(satang))]),
    "6304",
  ].join("");
  return body + crc16(body);
}
