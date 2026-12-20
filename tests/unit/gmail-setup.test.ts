import { describe, expect, it, vi } from "vitest";
import { gmailSetupFromEnv, isValidTokenKey } from "../../apps/api/src/discovery/config";
import { gmailOutcomeForError, gmailOutcomeLocation } from "../../apps/api/src/discovery/discovery-controller";
import {
  GMAIL_READONLY_SCOPE,
  GmailAuthError,
  GmailConfigError,
  GmailScopeMissingError,
  GoogleGmailClient,
} from "../../apps/api/src/discovery/gmail";
import { gmailAccessEndedText, gmailOutcomeMessage, readGmailOutcome } from "../../lib/gmail-connect";

// Placeholders only. Nothing here talks to Google.
const KEY = Buffer.alloc(32, 3).toString("base64");
const BASE = { GMAIL_CLIENT_ID: "test-client.apps.googleusercontent.com", GMAIL_CLIENT_SECRET: "test-secret", EMAIL_TOKEN_ENCRYPTION_KEY: KEY };

describe("Gmail setup from environment", () => {
  it("turns Gmail on with a client, a secret and a 32-byte key", () => {
    const setup = gmailSetupFromEnv({ ...BASE });
    expect(setup.missing).toEqual([]);
    expect(setup.invalid).toEqual([]);
    expect(setup.options.gmailClient?.name).toBe("google");
    expect(setup.options.testingMode).toBe(false);
  });

  it("names each missing setting and keeps Gmail off", () => {
    const setup = gmailSetupFromEnv({});
    expect(setup.options.gmailClient).toBeNull();
    expect(setup.missing).toEqual(["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "EMAIL_TOKEN_ENCRYPTION_KEY"]);
  });

  it("rejects a key that is not 32 bytes of base64 instead of failing at start-up", () => {
    expect(isValidTokenKey(KEY)).toBe(true);
    expect(isValidTokenKey(Buffer.alloc(16, 1).toString("base64"))).toBe(false);
    expect(isValidTokenKey("not base64!")).toBe(false);
    const setup = gmailSetupFromEnv({ ...BASE, EMAIL_TOKEN_ENCRYPTION_KEY: "short" });
    expect(setup.options.gmailClient).toBeNull();
    expect(setup.invalid).toEqual(["EMAIL_TOKEN_ENCRYPTION_KEY"]);
  });

  it("marks a testing project with GMAIL_OAUTH_TESTING", () => {
    expect(gmailSetupFromEnv({ ...BASE, GMAIL_OAUTH_TESTING: "1" }).options.testingMode).toBe(true);
  });

  it("never serves fixture mail in production", () => {
    expect(gmailSetupFromEnv({ GMAIL_PROVIDER: "fixture", NODE_ENV: "production" }).options.gmailClient).toBeNull();
    expect(gmailSetupFromEnv({ GMAIL_PROVIDER: "fixture" }).options.gmailClient?.name).toBe("fixture");
  });

  it("prints setting names but never a value", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    return import("../../apps/api/src/discovery/config").then(({ discoveryOptionsFromEnv }) => {
      discoveryOptionsFromEnv({ GMAIL_CLIENT_ID: "test-client", GMAIL_CLIENT_SECRET: "test-secret", EMAIL_TOKEN_ENCRYPTION_KEY: "short" });
      const logged = warn.mock.calls.flat().join(" ");
      expect(logged).toContain("EMAIL_TOKEN_ENCRYPTION_KEY");
      expect(logged).not.toMatch(/test-secret|test-client|short/);
      warn.mockRestore();
    });
  });
});

function fakeFetch(responses: Record<string, { status: number; body: unknown }>) {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const key = Object.keys(responses).find((prefix) => url.startsWith(prefix));
    const reply = key ? responses[key] : { status: 500, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile";

describe("Google answers sorted into access ended, setup problems and missing scope", () => {
  it("asks only for the Gmail read-only scope with offline access", () => {
    const client = new GoogleGmailClient({ clientId: "test-client", clientSecret: "test-secret", fetchImpl: fakeFetch({}) });
    const url = new URL(client.authorizationUrl({ state: "s", redirectUri: "https://web.example.test/api/v1/email-accounts/gmail/callback" }));
    expect(url.searchParams.get("scope")).toBe(GMAIL_READONLY_SCOPE);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("redirect_uri")).toBe("https://web.example.test/api/v1/email-accounts/gmail/callback");
  });

  it("treats invalid_grant (for example after seven days in Testing) as access that ended", async () => {
    const client = new GoogleGmailClient({
      clientId: "c", clientSecret: "s",
      fetchImpl: fakeFetch({ [TOKEN_URL]: { status: 400, body: { error: "invalid_grant" } } }),
    });
    const error = await client.currentHistoryId("refresh").catch((e) => e);
    expect(error).toBeInstanceOf(GmailAuthError);
    expect(error).not.toBeInstanceOf(GmailConfigError);
  });

  it("treats a wrong client or redirect URI as a server setup problem", async () => {
    for (const code of ["invalid_client", "unauthorized_client", "redirect_uri_mismatch"]) {
      const client = new GoogleGmailClient({
        clientId: "c", clientSecret: "s",
        fetchImpl: fakeFetch({ [TOKEN_URL]: { status: 401, body: { error: code } } }),
      });
      await expect(client.exchangeCode({ code: "x", redirectUri: "r" })).rejects.toBeInstanceOf(GmailConfigError);
    }
  });

  it("treats the Gmail API being off in the Google Cloud project as a setup problem", async () => {
    const disabled = { error: { code: 403, status: "PERMISSION_DENIED", details: [{ reason: "SERVICE_DISABLED" }] } };
    const client = new GoogleGmailClient({
      clientId: "c", clientSecret: "s",
      fetchImpl: fakeFetch({
        [TOKEN_URL]: { status: 200, body: { access_token: "a", refresh_token: "r", scope: GMAIL_READONLY_SCOPE } },
        [PROFILE_URL]: { status: 403, body: disabled },
      }),
    });
    await expect(client.exchangeCode({ code: "x", redirectUri: "r" })).rejects.toBeInstanceOf(GmailConfigError);
    await expect(client.currentHistoryId("r")).rejects.toBeInstanceOf(GmailConfigError);
  });

  it("reports an unticked Gmail box as a missing scope", async () => {
    const client = new GoogleGmailClient({
      clientId: "c", clientSecret: "s",
      fetchImpl: fakeFetch({ [TOKEN_URL]: { status: 200, body: { access_token: "a", refresh_token: "r", scope: "openid email" } } }),
    });
    await expect(client.exchangeCode({ code: "x", redirectUri: "r" })).rejects.toBeInstanceOf(GmailScopeMissingError);
  });
});

describe("Gmail callback outcomes and wording", () => {
  it("maps each failure to an outcome the Account page explains", () => {
    expect(gmailOutcomeForError(new GmailScopeMissingError())).toBe("scope_missing");
    expect(gmailOutcomeForError(new GmailConfigError())).toBe("setup");
    expect(gmailOutcomeForError({ getStatus: () => 400 })).toBe("expired");
    expect(gmailOutcomeForError({ getStatus: () => 503 })).toBe("unavailable");
    expect(gmailOutcomeForError(new GmailAuthError())).toBe("failed");
    expect(gmailOutcomeLocation("denied")).toBe("/app/account/?gmail=denied#email-sync");
  });

  it("ignores unknown outcome values in the address", () => {
    expect(readGmailOutcome("denied")).toBe("denied");
    expect(readGmailOutcome("<script>")).toBeNull();
    expect(readGmailOutcome(null)).toBeNull();
  });

  it("does not claim one cause for Google's generic denial, and explains invites only while testing", () => {
    const live = gmailOutcomeMessage("denied", false);
    expect(live.retry).toBe(true);
    expect(live.text).not.toMatch(/invite|test/i);
    const testing = gmailOutcomeMessage("denied", true).text;
    expect(testing).toMatch(/If you chose Cancel/);
    expect(testing).toMatch(/may not be invited yet/);
  });

  it("offers Try again where it can help and not for server setup", () => {
    expect(gmailOutcomeMessage("scope_missing", true).retry).toBe(true);
    expect(gmailOutcomeMessage("expired", true).retry).toBe(true);
    expect(gmailOutcomeMessage("setup", true).retry).toBe(false);
    expect(gmailOutcomeMessage("unavailable", true).retry).toBe(false);
    expect(gmailOutcomeMessage("connected", true).text).toMatch(/Pending Review/);
  });

  it("explains that reconnecting after seven days needs no new invite", () => {
    expect(gmailAccessEndedText(true)).toMatch(/seven days/);
    expect(gmailAccessEndedText(true)).toMatch(/won’t need a new invite/);
    expect(gmailAccessEndedText(false)).not.toMatch(/seven days/);
  });
});
