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

/** The note shown while the Google OAuth app is in Testing. */
export const GMAIL_TESTING_NOTE =
  "Gmail sync is in testing. Only Google accounts that have been invited can connect, and Google asks you to reconnect every seven days. Reconnecting doesn’t need a new invite.";

export function gmailOutcomeMessage(outcome: GmailConnectOutcome, testing: boolean): GmailOutcomeMessage {
  switch (outcome) {
    case "connected":
      return {
        tone: "notice",
        text: "Gmail connected. The first search runs in the background, and anything it finds waits in Pending Review.",
        retry: false,
      };
    case "cancelled":
      return { tone: "notice", text: "Gmail was not connected. Nothing changed.", retry: true };
    case "denied":
      return {
        tone: "alert",
        text: testing
          ? "Google didn’t give WhatSubb access to Gmail, so nothing changed. If you chose Cancel, you can try again. If Google said access is blocked, this Google account may not be invited yet: ask the person who invited you to add it, then try again."
          : "Google didn’t give WhatSubb access to Gmail, so nothing changed. If you meant to connect, try again.",
        retry: true,
      };
    case "scope_missing":
      return {
        tone: "alert",
        text: "Gmail wasn’t connected because read access wasn’t allowed on Google’s screen. Try again and tick the box that lets WhatSubb read your email.",
        retry: true,
      };
    case "expired":
      return {
        tone: "alert",
        text: "That Google sign-in link expired or was already used. Start again to connect Gmail.",
        retry: true,
      };
    case "setup":
      return {
        tone: "alert",
        text: "Gmail sync isn’t set up correctly on this server, so connecting didn’t work. Everything else in WhatSubb works as usual.",
        retry: false,
      };
    case "unavailable":
      return {
        tone: "alert",
        text: "Gmail sync isn’t set up on this server yet. You can still scan receipts or add subscriptions yourself.",
        retry: false,
      };
    case "failed":
      return { tone: "alert", text: "Gmail couldn’t be connected. Try again in a moment.", retry: true };
  }
}

/** Status line for a mailbox whose access ended. */
export function gmailAccessEndedText(testing: boolean): string {
  return testing
    ? "Gmail access has ended. Google ends access for apps in testing after seven days. Reconnect Gmail to keep finding subscriptions; you won’t need a new invite."
    : "Gmail access has ended. Reconnect Gmail to keep finding subscriptions.";
}
