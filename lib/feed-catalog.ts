// Services and providers Feed knows by name. Discovery follows the services; Feed settings offers
// the providers. The fictional entries exist for the fixture mode, tests and demos only.

export type CatalogEntry = { key: string; name: string };

export const FEED_SERVICES: readonly CatalogEntry[] = [
  { key: "netflix", name: "Netflix" },
  { key: "spotify", name: "Spotify" },
  { key: "youtubepremium", name: "YouTube Premium" },
  { key: "disneyplus", name: "Disney+" },
  { key: "chatgpt", name: "ChatGPT" },
];

export const FEED_COUNTRIES: readonly CatalogEntry[] = [
  { key: "TH", name: "Thailand" },
  { key: "JP", name: "Japan" },
  { key: "MY", name: "Malaysia" },
  { key: "SG", name: "Singapore" },
  { key: "US", name: "United States" },
];

export const MOBILE_PROVIDERS: readonly CatalogEntry[] = [
  { key: "ais", name: "AIS" },
  { key: "true", name: "True" },
  { key: "dtac", name: "dtac" },
  { key: "nt", name: "NT" },
];

export const INTERNET_PROVIDERS: readonly CatalogEntry[] = [
  { key: "aisfibre", name: "AIS Fibre" },
  { key: "trueonline", name: "TrueOnline" },
  { key: "3bb", name: "3BB" },
  { key: "nt", name: "NT" },
];

export const MEMBERSHIPS: readonly CatalogEntry[] = [
  { key: "aisserenade", name: "AIS Serenade" },
  { key: "truecard", name: "TrueCard" },
];

export const FIXTURE_SERVICES: readonly CatalogEntry[] = [
  { key: "streambox", name: "Streambox" },
  { key: "tunely", name: "Tunely" },
];
export const FIXTURE_INTERNET_PROVIDERS: readonly CatalogEntry[] = [
  { key: "nimbus", name: "Nimbus Fibre" },
  { key: "larkline", name: "Larkline Home" },
];

const PROVIDER_ALIASES: readonly [RegExp, "mobile" | "internet" | "membership", string][] = [
  [/nimbus/i, "internet", "nimbus"],
  [/larkline/i, "internet", "larkline"],
  [/serenade/i, "membership", "aisserenade"],
  [/true\s*card/i, "membership", "truecard"],
  [/3\s*bb/i, "internet", "3bb"],
  [/ais\s*fibre/i, "internet", "aisfibre"],
  [/true\s*online/i, "internet", "trueonline"],
  [/dtac/i, "mobile", "dtac"],
  [/\bais\b/i, "mobile", "ais"],
  [/\btrue\b/i, "mobile", "true"],
  [/\bnt\b/i, "mobile", "nt"],
];

/** A provider named on a page, as the key Feed settings uses. Unknown names stay unknown. */
export function resolveProvider(name: string, kind: "mobile" | "internet" | "membership"): string | null {
  if (kind === "internet" && /^nt\b/i.test(name.trim())) return "nt";
  return PROVIDER_ALIASES.find(([pattern, type]) => type === kind && pattern.test(name))?.[2] ?? null;
}
