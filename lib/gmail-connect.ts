/**
 * What WhatSubb tells someone after Google sends them back from the Gmail sign-in, and about a
 * mailbox whose access ended. Google gives one generic answer for several causes (a Cancel, an
 * account that is not an invited tester, access removed in the Google Account), so the wording
 * offers the likely fixes without claiming which one happened.
 */
export type GmailConnectOutcome =
  | "connected"
  | "cancelled"
  | "denied"
  | "scope_missing"
  | "expired"
  | "setup"
  | "unavailable"
  | "failed";

export type GmailOutcomeMessage = {
  tone: "notice" | "alert";
  text: string;
  /** Connect Gmail again is worth offering. */
  retry: boolean;
};

const OUTCOMES = new Set<GmailConnectOutcome>([
  "connected", "cancelled", "denied", "scope_missing", "expired", "setup", "unavailable", "failed",
]);

export function readGmailOutcome(value: string | null): GmailConnectOutcome | null {
  return value && OUTCOMES.has(value as GmailConnectOutcome) ? (value as GmailConnectOutcome) : null;
}

import { pickCatalog, type Locale } from "./i18n";
import { receiptsCatalog } from "./i18n/messages/receipts";

export function gmailTestingNote(locale: Locale = "en"): string {
  return pickCatalog(receiptsCatalog, locale).gmail.testingNote;
}

/** The note shown while the Google OAuth app is in Testing. */
export const GMAIL_TESTING_NOTE = receiptsCatalog.en.gmail.testingNote;

export function gmailOutcomeMessage(
  outcome: GmailConnectOutcome,
  testing: boolean,
  locale: Locale = "en",
): GmailOutcomeMessage {
  const t = pickCatalog(receiptsCatalog, locale).gmail.outcomes;
  switch (outcome) {
    case "connected":
      return { tone: "notice", text: t.connected, retry: false };
    case "cancelled":
      return { tone: "notice", text: t.cancelled, retry: true };
    case "denied":
      return { tone: "alert", text: testing ? t.deniedTesting : t.denied, retry: true };
    case "scope_missing":
      return { tone: "alert", text: t.scope_missing, retry: true };
    case "expired":
      return { tone: "alert", text: t.expired, retry: true };
    case "setup":
      return { tone: "alert", text: t.setup, retry: false };
    case "unavailable":
      return { tone: "alert", text: t.unavailable, retry: false };
    case "failed":
      return { tone: "alert", text: t.failed, retry: true };
  }
}

/** Status line for a mailbox whose access ended. */
export function gmailAccessEndedText(testing: boolean, locale: Locale = "en"): string {
  const t = pickCatalog(receiptsCatalog, locale).gmail;
  return testing ? t.accessEndedTesting : t.accessEnded;
}
