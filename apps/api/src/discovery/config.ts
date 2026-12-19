import type { DiscoveryOptions } from "./discovery-service";
import { FixtureGmailClient, GoogleGmailClient } from "./gmail";

/**
 * Gmail sync needs Google OAuth credentials with the Gmail read-only scope and a key for
 * encrypting refresh tokens. Without both, Gmail stays off and the API says so.
 * GMAIL_PROVIDER=fixture serves synthetic messages for local development only.
 */
export function discoveryOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): DiscoveryOptions {
  const production = env.NODE_ENV === "production" || env.RENDER === "true";
  const key = env.EMAIL_TOKEN_ENCRYPTION_KEY?.trim();
  if (!production && env.GMAIL_PROVIDER === "fixture") {
    return { gmailClient: new FixtureGmailClient(), tokenEncryptionKey: key || Buffer.alloc(32, 7).toString("base64") };
  }
  const clientId = (env.GMAIL_CLIENT_ID ?? env.GOOGLE_CLIENT_ID)?.trim();
  const clientSecret = (env.GMAIL_CLIENT_SECRET ?? env.GOOGLE_CLIENT_SECRET)?.trim();
  if (!clientId || !clientSecret || !key) return { gmailClient: null };
  return { gmailClient: new GoogleGmailClient({ clientId, clientSecret }), tokenEncryptionKey: key };
}
