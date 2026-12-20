// Gmail access for subscription discovery. Only the read-only Gmail scope is requested.
// Tokens are encrypted before storage, and message bodies are parsed in memory and never
// stored or logged.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { EmailMessageInput } from "../../../../lib/email-evidence";

export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export class GmailAuthError extends Error {
  constructor(message = "Gmail access was revoked or expired") {
    super(message);
  }
}

/**
 * The server's Google setup is wrong, not the user's grant: an unknown or mismatched OAuth
 * client, a redirect URI Google does not accept, or the Gmail API turned off in the Google Cloud
 * project. Reconnecting would not help, so the mailbox keeps its status.
 */
export class GmailConfigError extends Error {
  constructor(message = "Gmail sync is not set up correctly on this server") {
    super(message);
  }
}

/** The user signed in but left the Gmail read-only box unticked on Google's consent screen. */
export class GmailScopeMissingError extends GmailAuthError {
  constructor() {
    super("Gmail read access was not granted");
  }
}

export class GmailHistoryExpiredError extends Error {}

/** Google's OAuth error codes that point at the server's client setup. */
const CONFIG_OAUTH_ERRORS = new Set(["invalid_client", "unauthorized_client", "redirect_uri_mismatch"]);

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const body = (await res.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** True when a Gmail API 403 says the API is off for the OAuth client's Google Cloud project. */
export function isGmailApiDisabled(body: Record<string, unknown>): boolean {
  const error = (body.error ?? {}) as { errors?: { reason?: string }[]; details?: { reason?: string }[]; status?: string };
  const reasons = [...(error.errors ?? []), ...(error.details ?? [])].map((e) => e?.reason);
  return reasons.includes("accessNotConfigured") || reasons.includes("SERVICE_DISABLED");
}

export interface GmailTokens {
  refreshToken: string;
  scope: string;
  emailAddress: string;
}

export interface GmailClient {
  readonly name: string;
  authorizationUrl(input: { state: string; redirectUri: string }): string;
  exchangeCode(input: { code: string; redirectUri: string }): Promise<GmailTokens>;
  /** Message ids matching a search query, newest first, one page at a time. */
  listMessages(refreshToken: string, input: { query: string; pageToken: string | null }): Promise<{ ids: string[]; nextPageToken: string | null }>;
  /** Ids of messages added since a history checkpoint. */
  listHistory(refreshToken: string, input: { startHistoryId: string; pageToken: string | null }): Promise<{ ids: string[]; nextPageToken: string | null; historyId: string }>;
  currentHistoryId(refreshToken: string): Promise<string>;
  getMessage(refreshToken: string, id: string): Promise<EmailMessageInput>;
  revoke(refreshToken: string): Promise<void>;
}

/** AES-256-GCM sealing of refresh tokens with a server-side key. */
export class TokenCipher {
  private readonly key: Buffer;

  constructor(keyMaterial: string) {
    const decoded = Buffer.from(keyMaterial, "base64");
    if (decoded.length !== 32) throw new Error("EMAIL_TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
    this.key = decoded;
  }

  seal(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), body.toString("base64")].join(".");
  }

  open(sealed: string): string {
    const [version, iv, tag, body] = sealed.split(".");
    if (version !== "v1" || !iv || !tag || !body) throw new Error("Unreadable token");
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
  }
}

function decodeBase64Url(data: string): string {
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s+/g, "\n");
}

interface GmailPayloadPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPayloadPart[];
  headers?: { name: string; value: string }[];
}

function collectText(part: GmailPayloadPart | undefined): { plain: string; html: string } {
  const out = { plain: "", html: "" };
  if (!part) return out;
  if (part.mimeType === "text/plain" && part.body?.data) out.plain += decodeBase64Url(part.body.data);
  if (part.mimeType === "text/html" && part.body?.data) out.html += decodeBase64Url(part.body.data);
  for (const child of part.parts ?? []) {
    const nested = collectText(child);
    out.plain += nested.plain;
    out.html += nested.html;
  }
  return out;
}

export interface GoogleGmailClientOptions {
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}

/** Gmail REST API client. Live use needs Google OAuth credentials; tests use fixtures. */
export class GoogleGmailClient implements GmailClient {
  readonly name = "google";
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: GoogleGmailClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  authorizationUrl(input: { state: string; redirectUri: string }): string {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", this.options.clientId);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", GMAIL_READONLY_SCOPE);
    url.searchParams.set("access_type", "offline");
    url.searchParams.set("prompt", "consent");
    url.searchParams.set("include_granted_scopes", "false");
    url.searchParams.set("state", input.state);
    return url.toString();
  }

  private async token(body: Record<string, string>) {
    const res = await this.fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    });
    if (res.status === 400 || res.status === 401) {
      // invalid_grant: the grant expired (Google ends test-app grants after seven days) or was
      // removed. Client errors mean the server's credentials or redirect URI are wrong.
      const code = String((await readJson(res)).error ?? "");
      if (CONFIG_OAUTH_ERRORS.has(code)) throw new GmailConfigError();
      throw new GmailAuthError();
    }
    if (!res.ok) throw new Error(`Google token endpoint returned ${res.status}`);
    return (await res.json()) as { access_token?: string; refresh_token?: string; scope?: string };
  }

  private async accessToken(refreshToken: string): Promise<string> {
    const payload = await this.token({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
    });
    if (!payload.access_token) throw new GmailAuthError();
    return payload.access_token;
  }

  private async get<T>(refreshToken: string, path: string): Promise<T> {
    const access = await this.accessToken(refreshToken);
    const res = await this.fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
      headers: { authorization: `Bearer ${access}` },
    });
    if (res.status === 403 && isGmailApiDisabled(await readJson(res))) throw new GmailConfigError();
    if (res.status === 401 || res.status === 403) throw new GmailAuthError();
    if (res.status === 404 && path.startsWith("history")) throw new GmailHistoryExpiredError();
    if (!res.ok) throw new Error(`Gmail API returned ${res.status}`);
    return (await res.json()) as T;
  }

  async exchangeCode(input: { code: string; redirectUri: string }): Promise<GmailTokens> {
    const payload = await this.token({
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
    });
    if (!payload.refresh_token || !payload.access_token) throw new GmailAuthError("Google did not return offline access");
    const scopes = (payload.scope ?? "").split(/\s+/);
    if (!scopes.includes(GMAIL_READONLY_SCOPE)) throw new GmailScopeMissingError();
    const profileRes = await this.fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/profile", {
      headers: { authorization: `Bearer ${payload.access_token}` },
    });
    if (profileRes.status === 403 && isGmailApiDisabled(await readJson(profileRes))) throw new GmailConfigError();
    if (!profileRes.ok) throw new GmailAuthError("Could not read the Gmail profile");
    const profile = (await profileRes.json()) as { emailAddress?: string };
    if (!profile.emailAddress) throw new GmailAuthError("Could not read the Gmail address");
    return { refreshToken: payload.refresh_token, scope: GMAIL_READONLY_SCOPE, emailAddress: profile.emailAddress };
  }

  async listMessages(refreshToken: string, input: { query: string; pageToken: string | null }) {
    const params = new URLSearchParams({ q: input.query, maxResults: "100" });
    if (input.pageToken) params.set("pageToken", input.pageToken);
    const data = await this.get<{ messages?: { id: string }[]; nextPageToken?: string }>(refreshToken, `messages?${params}`);
    return { ids: (data.messages ?? []).map((m) => m.id), nextPageToken: data.nextPageToken ?? null };
  }

  async listHistory(refreshToken: string, input: { startHistoryId: string; pageToken: string | null }) {
    const params = new URLSearchParams({ startHistoryId: input.startHistoryId, historyTypes: "messageAdded" });
    if (input.pageToken) params.set("pageToken", input.pageToken);
    const data = await this.get<{ history?: { messagesAdded?: { message: { id: string } }[] }[]; nextPageToken?: string; historyId: string }>(
      refreshToken,
      `history?${params}`,
    );
    const ids = (data.history ?? []).flatMap((h) => (h.messagesAdded ?? []).map((m) => m.message.id));
    return { ids, nextPageToken: data.nextPageToken ?? null, historyId: data.historyId };
  }

  async currentHistoryId(refreshToken: string): Promise<string> {
    const profile = await this.get<{ historyId: string }>(refreshToken, "profile");
    return profile.historyId;
  }

  async getMessage(refreshToken: string, id: string): Promise<EmailMessageInput> {
    const data = await this.get<{ id: string; internalDate?: string; payload?: GmailPayloadPart }>(
      refreshToken,
      `messages/${encodeURIComponent(id)}?format=full`,
    );
    const headers = data.payload?.headers ?? [];
    const header = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value ?? "";
    const text = collectText(data.payload);
    return {
      id: data.id,
      from: header("from"),
      subject: header("subject"),
      receivedAt: new Date(Number(data.internalDate ?? Date.now())).toISOString(),
      text: (text.plain || htmlToText(text.html)).slice(0, 100_000),
    };
  }

  async revoke(refreshToken: string): Promise<void> {
    await this.fetchImpl("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }),
    }).catch(() => undefined);
  }
}

export interface FixtureMessage extends EmailMessageInput {
  historyId: number;
}

/**
 * Deterministic Gmail stand-in for tests and local development. It never contacts Google;
 * its messages are synthetic fixtures.
 */
export class FixtureGmailClient implements GmailClient {
  readonly name = "fixture";
  messages: FixtureMessage[] = [];
  revokedTokens = new Set<string>();
  /** Fail after this many message reads, to simulate an interrupted sync. */
  failAfterReads: number | null = null;
  reads = 0;
  pageSize = 2;
  emailAddress = "owner@example.test";
  /** Simulates the Gmail API being turned off for the Google Cloud project. */
  apiDisabled = false;

  authorizationUrl(input: { state: string; redirectUri: string }): string {
    const url = new URL("https://accounts.example.test/fixture-oauth");
    url.searchParams.set("state", input.state);
    url.searchParams.set("redirect_uri", input.redirectUri);
    url.searchParams.set("scope", GMAIL_READONLY_SCOPE);
    return url.toString();
  }

  async exchangeCode(input: { code: string }): Promise<GmailTokens> {
    if (input.code === "denied") throw new GmailScopeMissingError();
    if (input.code === "misconfigured") throw new GmailConfigError();
    return { refreshToken: `fixture-refresh-${input.code}`, scope: GMAIL_READONLY_SCOPE, emailAddress: this.emailAddress };
  }

  private assertToken(token: string) {
    if (this.apiDisabled) throw new GmailConfigError();
    if (this.revokedTokens.has(token)) throw new GmailAuthError();
  }

  async listMessages(token: string, input: { query: string; pageToken: string | null }) {
    this.assertToken(token);
    const after = input.query.match(/after:(\d{4})\/(\d{2})\/(\d{2})/);
    const since = after ? `${after[1]}-${after[2]}-${after[3]}` : "0000-00-00";
    const ids = [...this.messages]
      .filter((m) => m.receivedAt.slice(0, 10) >= since)
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .map((m) => m.id);
    const start = input.pageToken ? Number(input.pageToken) : 0;
    const page = ids.slice(start, start + this.pageSize);
    const next = start + this.pageSize < ids.length ? String(start + this.pageSize) : null;
    return { ids: page, nextPageToken: next };
  }

  async listHistory(token: string, input: { startHistoryId: string; pageToken: string | null }) {
    this.assertToken(token);
    const start = Number(input.startHistoryId);
    const ids = this.messages.filter((m) => m.historyId > start).map((m) => m.id);
    return { ids, nextPageToken: null, historyId: String(await this.currentHistoryId(token)) };
  }

  async currentHistoryId(token: string): Promise<string> {
    this.assertToken(token);
    return String(this.messages.reduce((max, m) => Math.max(max, m.historyId), 1));
  }

  async getMessage(token: string, id: string): Promise<EmailMessageInput> {
    this.assertToken(token);
    this.reads += 1;
    if (this.failAfterReads !== null && this.reads > this.failAfterReads) {
      throw new Error("Simulated network failure");
    }
    const message = this.messages.find((m) => m.id === id);
    if (!message) throw new Error("Missing fixture message");
    const { historyId: _ignored, ...rest } = message;
    return rest;
  }

  async revoke(token: string): Promise<void> {
    this.revokedTokens.add(token);
  }
}
