// Positive allowlist of senders that sell ONLY recurring subscriptions or recurring utility/telecom bills,
// derived from WhatSubb's own bill templates and bundled brand logos.
//
// Mixed sellers (Grab, LINE MAN, Apple, Google Play, Microsoft, Amazon, Upwork, OpenRouter,
// OpenAI, Anthropic, GitHub, PlayStation, Xbox) are intentionally excluded so one-off orders
// and prepaid credit top-ups from those senders still require in-mail recurring evidence.
// This is strictly an allowlist of known recurring-only services, never a block list.
import { BUNDLED_LOGOS } from "./bill-logos";
import { normalizeMerchantKey } from "./discovery";
import { TEMPLATE_CATALOG } from "./templates";

/** Template IDs from TEMPLATE_CATALOG whose billing senders only bill recurring services. */
const RECURRING_ONLY_TEMPLATE_IDS = new Set<string>([
  // Streaming
  "netflix",
  "disney-plus",
  "hbo-max",
  "prime-video",
  "viu",
  "wetv",
  "iqiyi",
  "trueid",
  "monomax",
  // Music
  "spotify",
  // Subscription-only AI
  "perplexity",
  "midjourney",
  // Subscription-only cloud / productivity
  "icloud",
  "google-one",
  "canva",
  "notion",
  "adobe",
  "headspace",
  // Thai telecom & home utilities
  "ais",
  "true",
  "dtac",
  "electricity-mea",
  "electricity-pea",
  "water-mwa",
  "water-pwa",
]);

/** Bundled logo slugs whose senders only bill recurring services (excludes mixed storefront YouTube/Google). */
const RECURRING_ONLY_LOGO_SLUGS = new Set<string>(["netflix", "spotify", "notion", "headspace"]);

/** Additional official email-sending domains for recurring-only services in the catalog above. */
const EXTRA_RECURRING_DOMAINS: readonly string[] = [
  "netflix.com",
  "spotify.com",
  "hotstar.com",
  "notion.so",
  "makenotion.com",
  "headspace.com",
  "max.com",
  "ais.co.th",
  "truecorp.co.th",
  "trueonline.com",
  "3bb.co.th",
  "3bb.th",
  "ntplc.co.th",
  "tot.co.th",
];

const RECURRING_DOMAINS = new Set<string>(EXTRA_RECURRING_DOMAINS);
const RECURRING_MERCHANT_KEYS = new Set<string>(["3bb", "max", "mea", "pea", "mwa", "pwa"]);

for (const template of TEMPLATE_CATALOG) {
  if (!RECURRING_ONLY_TEMPLATE_IDS.has(template.id)) continue;
  if (template.domain) RECURRING_DOMAINS.add(template.domain.toLowerCase());
  const key = normalizeMerchantKey(template.name);
  if (key !== "unknown") RECURRING_MERCHANT_KEYS.add(key);
}

for (const logo of BUNDLED_LOGOS) {
  if (!RECURRING_ONLY_LOGO_SLUGS.has(logo.slug)) continue;
  RECURRING_MERCHANT_KEYS.add(normalizeMerchantKey(logo.label));
}

const INSURANCE_SENDER = /\binsurance\b|ประกันภัย|ประกันชีวิต/i;

function extractSenderDomain(from: string): string | null {
  const match = from.match(/@([a-z0-9.-]+)/i);
  return match ? match[1].toLowerCase().replace(/\.+$/, "") : null;
}

function domainMatches(senderDomain: string, knownDomain: string): boolean {
  return senderDomain === knownDomain || senderDomain.endsWith(`.${knownDomain}`);
}

/**
 * True when the email's sender (by domain or display name) is a known recurring-only
 * subscription, telecom, utility, or insurance provider from WhatSubb's service catalog.
 */
export function isKnownRecurringOnlySender(from: string, displayName: string | null): boolean {
  const domain = extractSenderDomain(from);
  if (domain) {
    for (const known of RECURRING_DOMAINS) {
      if (domainMatches(domain, known)) return true;
    }
    if (INSURANCE_SENDER.test(domain)) return true;
  }
  if (displayName) {
    if (INSURANCE_SENDER.test(displayName)) return true;
    const key = normalizeMerchantKey(displayName);
    if (RECURRING_MERCHANT_KEYS.has(key)) return true;
  }
  return false;
}
