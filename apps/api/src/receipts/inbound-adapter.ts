import { createHmac, timingSafeEqual } from "node:crypto";

export interface InboundEmailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface InboundMailAuth {
  spfPass: boolean;
  dkimPass: boolean;
  dmarcPass: boolean;
}

export interface NormalizedInboundEmail {
  provider: string;
  providerEventId: string;
  messageId: string | null;
  to: string;
  from: string;
  subject: string;
  receivedAt: Date;
  auth: InboundMailAuth;
  textBody: string;
  attachments: InboundEmailAttachment[];
}

export type SignatureCheckResult =
  | { ok: true }
  | { ok: false; reason: string };

export interface InboundEmailAdapter {
  readonly provider: string;
  verifySignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    secret: string,
    now: Date,
  ): SignatureCheckResult;
  parsePayload(body: unknown, now: Date): NormalizedInboundEmail;
}

const MAX_WEBHOOK_SKEW_SECONDS = 300; // 5 minutes replay window

function headerString(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return v[0] ?? null;
      return typeof v === "string" ? v : null;
    }
  }
  return null;
}

/**
 * Generates an HMAC-SHA256 webhook signature over `${timestamp}.${rawBody}`
 * formatted as `v1=<hex>`. Used by Cloudflare Email Worker and tests.
 */
export function signInboundWebhook(
  secret: string,
  timestampSeconds: number,
  rawBody: Buffer | string,
): { timestamp: string; signature: string } {
  const ts = String(Math.floor(timestampSeconds));
  const payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
  const digest = createHmac("sha256", secret)
    .update(ts)
    .update(".")
    .update(payload)
    .digest("hex");
  return { timestamp: ts, signature: `v1=${digest}` };
}

export function verifyHmacWebhookSignature(
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  secret: string,
  now: Date,
): SignatureCheckResult {
  const timestampRaw = headerString(headers, "x-whatsubb-timestamp");
  const signatureRaw = headerString(headers, "x-whatsubb-signature");

  if (!timestampRaw || !signatureRaw) {
    return { ok: false, reason: "Missing webhook signature headers" };
  }
  if (!/^\d{9,12}$/.test(timestampRaw.trim())) {
    return { ok: false, reason: "Invalid webhook timestamp" };
  }
  const tsSeconds = Number(timestampRaw.trim());
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (Math.abs(nowSeconds - tsSeconds) > MAX_WEBHOOK_SKEW_SECONDS) {
    return { ok: false, reason: "Webhook timestamp outside allowed window" };
  }

  const match = signatureRaw.trim().match(/^v1=([0-9a-f]{64})$/i);
  if (!match) {
    return { ok: false, reason: "Malformed webhook signature" };
  }

  const expected = signInboundWebhook(secret, tsSeconds, rawBody).signature.slice(3);
  const provided = match[1].toLowerCase();
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(provided, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "Webhook signature mismatch" };
  }
  return { ok: true };
}

/**
 * Extracts a clean lowercase email address from RFC 5322 headers
 * such as `"Ploy S." <Ploy@Example.Test>` or `ploy@example.test`.
 */
export function extractEmailAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 320 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return null;
  }
  const angleMatch = trimmed.match(/<([^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase();
  if (!/^[^\s@<>,;:"]+@[^\s@<>,;:"]+\.[^\s@<>,;:"]+$/.test(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * Converts HTML email body to plain text locally WITHOUT loading any external
 * images, styles, or links.
 */
export function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeBase64Strict(raw: unknown): Buffer {
  if (typeof raw !== "string") {
    throw new Error("Attachment contentBase64 must be a string");
  }
  const compact = raw.replace(/\s+/g, "");
  if (!compact || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) {
    throw new Error("Invalid base64 attachment content");
  }
  return Buffer.from(compact, "base64");
}

function isPass(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.trim().toLowerCase() === "pass";
  return false;
}

/**
 * Primary concrete inbound email adapter for Cloudflare Email Routing + Email Worker.
 * Cloudflare Email Worker receives raw MIME emails for `*@receipts.<domain>`, parses
 * attachments and Authentication-Results headers, signs the JSON body with HMAC-SHA256,
 * and POSTs to `/api/v1/inbound/email`.
 */
export class CloudflareEmailWorkerAdapter implements InboundEmailAdapter {
  readonly provider = "cloudflare";

  verifySignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    secret: string,
    now: Date,
  ): SignatureCheckResult {
    return verifyHmacWebhookSignature(rawBody, headers, secret, now);
  }

  parsePayload(body: unknown, now: Date): NormalizedInboundEmail {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("Inbound payload must be a JSON object");
    }
    const data = body as Record<string, unknown>;
    const eventId =
      typeof data.eventId === "string" && data.eventId.trim()
        ? data.eventId.trim().slice(0, 255)
        : null;
    if (!eventId) {
      throw new Error("Missing eventId");
    }

    const to = extractEmailAddress(data.to);
    if (!to) throw new Error("Invalid recipient address");

    const from = extractEmailAddress(data.from);
    if (!from) throw new Error("Invalid sender address");

    const messageId =
      typeof data.messageId === "string" && data.messageId.trim()
        ? data.messageId.trim().slice(0, 512)
        : null;

    const subject =
      typeof data.subject === "string" ? data.subject.trim().slice(0, 300) : "";

    let receivedAt = now;
    if (typeof data.receivedAt === "string" && data.receivedAt.trim()) {
      const parsed = new Date(data.receivedAt);
      if (!Number.isNaN(parsed.getTime())) receivedAt = parsed;
    }

    const authObj =
      data.auth && typeof data.auth === "object" && !Array.isArray(data.auth)
        ? (data.auth as Record<string, unknown>)
        : {};
    const auth: InboundMailAuth = {
      spfPass: isPass(authObj.spf),
      dkimPass: isPass(authObj.dkim),
      dmarcPass: isPass(authObj.dmarc),
    };

    const rawText = typeof data.textBody === "string" ? data.textBody.trim() : "";
    const rawHtml = typeof data.htmlBody === "string" ? data.htmlBody : "";
    const textBody = rawText || (rawHtml ? stripHtmlToText(rawHtml) : "");

    const attachmentsRaw = Array.isArray(data.attachments) ? data.attachments : [];
    const attachments: InboundEmailAttachment[] = attachmentsRaw.map((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error("Malformed attachment entry");
      }
      const item = entry as Record<string, unknown>;
      const filename =
        typeof item.filename === "string" && item.filename.trim()
          ? item.filename.trim()
          : "attachment";
      const contentType =
        typeof item.contentType === "string"
          ? item.contentType.trim().toLowerCase()
          : "application/octet-stream";
      const content = decodeBase64Strict(item.contentBase64);
      return { filename, contentType, content };
    });

    return {
      provider: this.provider,
      providerEventId: eventId,
      messageId,
      to,
      from,
      subject,
      receivedAt,
      auth,
      textBody: textBody.slice(0, 20_000),
      attachments,
    };
  }
}

/**
 * Secondary pluggable adapter showing Brevo Inbound Parsing webhook mapping.
 * Uses the same HMAC proxy signature verification (via a lightweight relay or
 * shared secret header) and maps Brevo's `items[0]` JSON fields to NormalizedInboundEmail.
 */
export class BrevoInboundAdapter implements InboundEmailAdapter {
  readonly provider = "brevo";

  verifySignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    secret: string,
    now: Date,
  ): SignatureCheckResult {
    return verifyHmacWebhookSignature(rawBody, headers, secret, now);
  }

  parsePayload(body: unknown, now: Date): NormalizedInboundEmail {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new Error("Brevo payload must be a JSON object");
    }
    const root = body as Record<string, unknown>;
    const items = Array.isArray(root.items) ? root.items : [root];
    const first = items[0];
    if (!first || typeof first !== "object" || Array.isArray(first)) {
      throw new Error("Missing Brevo inbound item");
    }
    const item = first as Record<string, unknown>;
    const uuid =
      typeof item.Uuid === "string" && item.Uuid.trim()
        ? item.Uuid.trim()
        : typeof item.MessageId === "string" && item.MessageId.trim()
          ? item.MessageId.trim()
          : null;
    if (!uuid) throw new Error("Missing Brevo Uuid or MessageId");

    const toArr = Array.isArray(item.To) ? item.To : [];
    const firstTo = toArr[0] as Record<string, unknown> | undefined;
    const to = extractEmailAddress(firstTo?.Address ?? item.To);
    if (!to) throw new Error("Invalid Brevo recipient");

    const fromObj = item.From as Record<string, unknown> | undefined;
    const from = extractEmailAddress(fromObj?.Address ?? item.From);
    if (!from) throw new Error("Invalid Brevo sender");

    const authHeaders =
      item.Headers && typeof item.Headers === "object"
        ? String((item.Headers as Record<string, unknown>)["Authentication-Results"] ?? "")
        : "";

    const rawText = typeof item.RawTextBody === "string" ? item.RawTextBody.trim() : "";
    const rawHtml = typeof item.RawHtmlBody === "string" ? item.RawHtmlBody : "";

    const rawAttachments = Array.isArray(item.Attachments) ? item.Attachments : [];
    const attachments: InboundEmailAttachment[] = rawAttachments.map((entry) => {
      const att = entry as Record<string, unknown>;
      return {
        filename: typeof att.Name === "string" ? att.Name : "attachment",
        contentType:
          typeof att.ContentType === "string"
            ? att.ContentType.toLowerCase()
            : "application/octet-stream",
        content: decodeBase64Strict(att.Content),
      };
    });

    return {
      provider: this.provider,
      providerEventId: uuid.slice(0, 255),
      messageId:
        typeof item.MessageId === "string" ? item.MessageId.trim().slice(0, 512) : null,
      to,
      from,
      subject: typeof item.Subject === "string" ? item.Subject.trim().slice(0, 300) : "",
      receivedAt: now,
      auth: {
        spfPass: /\bspf=pass\b/i.test(authHeaders),
        dkimPass: /\bdkim=pass\b/i.test(authHeaders),
        dmarcPass: /\bdmarc=pass\b/i.test(authHeaders),
      },
      textBody: (rawText || (rawHtml ? stripHtmlToText(rawHtml) : "")).slice(0, 20_000),
      attachments,
    };
  }
}

const ADAPTERS: Record<string, InboundEmailAdapter> = {
  cloudflare: new CloudflareEmailWorkerAdapter(),
  brevo: new BrevoInboundAdapter(),
};

export function getInboundEmailAdapter(provider = "cloudflare"): InboundEmailAdapter | null {
  return ADAPTERS[provider.trim().toLowerCase()] ?? null;
}
