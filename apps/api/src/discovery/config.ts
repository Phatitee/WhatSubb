import type { DiscoveryOptions } from "./discovery-service";
import { FixtureGmailClient, GoogleGmailClient } from "./gmail";

export type GmailSetup = {
  options: DiscoveryOptions;
  /** Names of settings that keep Gmail off. Names only: never a value. */
  missing: string[];
  /** Settings that are present but unusable. */
  invalid: string[];
};

/** EMAIL_TOKEN_ENCRYPTION_KEY must decode to 32 bytes (openssl rand -base64 32). */
export function isValidTokenKey(key: string): boolean {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(key)) return false;
  return Buffer.from(key, "base64").length === 32;
}

/**
 * Gmail sync needs Google OAuth credentials with the Gmail read-only scope and a key for
 * encrypting refresh tokens. Without all of them Gmail stays off, the API says so, and the rest
 * of WhatSubb keeps working. GMAIL_PROVIDER=fixture serves synthetic messages for local
 * development only. GMAIL_OAUTH_TESTING=1 tells testers that only invited Google accounts can
 * connect and that Google ends access after seven days.
 */
export function gmailSetupFromEnv(env: Record<string, string | undefined> = process.env): GmailSetup {
  const production = env.NODE_ENV === "production" || env.RENDER === "true";
  const key = env.EMAIL_TOKEN_ENCRYPTION_KEY?.trim();
  const testingMode = env.GMAIL_OAUTH_TESTING === "1" || env.GMAIL_OAUTH_TESTING === "true";
  if (!production && env.GMAIL_PROVIDER === "fixture") {
    return {
      options: {
        gmailClient: new FixtureGmailClient(),
        tokenEncryptionKey: key && isValidTokenKey(key) ? key : Buffer.alloc(32, 7).toString("base64"),
        testingMode,
      },
      missing: [],
      invalid: [],
    };
  }
  const clientId = (env.GMAIL_CLIENT_ID ?? env.GOOGLE_CLIENT_ID)?.trim();
  const clientSecret = (env.GMAIL_CLIENT_SECRET ?? env.GOOGLE_CLIENT_SECRET)?.trim();
  const missing: string[] = [];
  const invalid: string[] = [];
  if (!clientId) missing.push("GMAIL_CLIENT_ID");
  if (!clientSecret) missing.push("GMAIL_CLIENT_SECRET");
  if (!key) missing.push("EMAIL_TOKEN_ENCRYPTION_KEY");
  else if (!isValidTokenKey(key)) invalid.push("EMAIL_TOKEN_ENCRYPTION_KEY");
  if (!clientId || !clientSecret || !key || invalid.length) {
    return { options: { gmailClient: null }, missing, invalid };
  }
  return {
    options: { gmailClient: new GoogleGmailClient({ clientId, clientSecret }), tokenEncryptionKey: key, testingMode },
    missing,
    invalid,
  };
}

export function discoveryOptionsFromEnv(env: Record<string, string | undefined> = process.env): DiscoveryOptions {
  const setup = gmailSetupFromEnv(env);
  if (setup.missing.length || setup.invalid.length) {
    // Setting names only, so a misconfigured server says what to fix without printing a secret.
    const parts = [
      setup.missing.length ? `missing ${setup.missing.join(", ")}` : "",
      setup.invalid.length ? `invalid ${setup.invalid.join(", ")} (must be 32 bytes, base64)` : "",
    ].filter(Boolean);
    console.warn(`Gmail sync is off: ${parts.join("; ")}.`);
  }
  return setup.options;
}
