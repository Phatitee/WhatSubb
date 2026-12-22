import type { SourceKind } from "../../../../lib/feed-extract";

export type RegistrySource = {
  market: string;
  serviceKey: string;
  kind: SourceKind;
  publisher: string;
  url: string;
};

const th = (serviceKey: string, kind: SourceKind, publisher: string, url: string): RegistrySource => ({
  market: "TH", serviceKey, kind, publisher, url,
});

/**
 * Pages the daily run follows in Thailand. Every address was listed by a web search on
 * 22 December 2026. Partner pages can cover several services, so each service lists its own.
 */
export const SOURCE_REGISTRY: readonly RegistrySource[] = [
  th("netflix", "official", "Netflix", "https://help.netflix.com/en/node/24926"),
  th("netflix", "official", "Netflix", "https://help.netflix.com/en/node/62990"),
  th("netflix", "partner", "True", "https://www.true.th/entertainment/streaming/netflix"),
  th("netflix", "partner", "AIS Fibre", "https://www.ais.th/consumers/fibre/package/net-and-entertainment-gang-package"),
  th("spotify", "official", "Spotify", "https://www.spotify.com/th-en/premium/"),
  th("spotify", "official", "Spotify", "https://www.spotify.com/th-en/student/"),
  th("youtubepremium", "official", "YouTube", "https://support.google.com/youtube/answer/16475192?hl=th"),
  th("youtubepremium", "partner", "AIS", "https://www.ais.th/consumers/package/addon-highlights/entertainment-and-music"),
  th("disneyplus", "official", "Disney+", "https://www.disneyplus.com/en-th"),
  th("disneyplus", "partner", "AIS", "https://www.ais.th/consumers/package/addon-highlights/entertainment-and-music"),
  th("disneyplus", "partner", "AIS Fibre", "https://www.ais.th/consumers/fibre/package/hub-of-entertainment"),
  th("disneyplus", "partner", "TrueOnline", "https://www.true.th/trueonline/packages/true-online-streaming"),
  th("chatgpt", "official", "OpenAI", "https://chatgpt.com/pricing/"),
  th("chatgpt", "official", "OpenAI", "https://openai.com/index/introducing-chatgpt-go/"),
];

/** Hosts whose pages count as the provider's or a partner's own word. Everything else is news. */
const TRUSTED_HOSTS: Record<string, { host: string; kind: SourceKind; publisher: string }[]> = {
  netflix: [{ host: "help.netflix.com", kind: "official", publisher: "Netflix" }, { host: "about.netflix.com", kind: "official", publisher: "Netflix" }],
  spotify: [{ host: "www.spotify.com", kind: "official", publisher: "Spotify" }, { host: "newsroom.spotify.com", kind: "official", publisher: "Spotify" }, { host: "support.spotify.com", kind: "official", publisher: "Spotify" }],
  youtubepremium: [{ host: "support.google.com", kind: "official", publisher: "YouTube" }, { host: "blog.youtube", kind: "official", publisher: "YouTube" }],
  disneyplus: [{ host: "www.disneyplus.com", kind: "official", publisher: "Disney+" }, { host: "help.disneyplus.com", kind: "official", publisher: "Disney+" }],
  chatgpt: [{ host: "openai.com", kind: "official", publisher: "OpenAI" }, { host: "chatgpt.com", kind: "official", publisher: "OpenAI" }, { host: "help.openai.com", kind: "official", publisher: "OpenAI" }],
};
const PARTNER_HOSTS: { host: string; publisher: string }[] = [
  { host: "www.ais.th", publisher: "AIS" },
  { host: "www.true.th", publisher: "True" },
  { host: "www.dtac.co.th", publisher: "dtac" },
  { host: "www.3bb.co.th", publisher: "3BB" },
  { host: "www.ntplc.co.th", publisher: "NT" },
];

/** What a link found by search is worth. Community posts on a provider's own site are news. */
export function classifyLink(serviceKey: string, url: string): { kind: SourceKind; publisher: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || url.length > 600) return null;
  const host = parsed.hostname.toLowerCase();
  const own = TRUSTED_HOSTS[serviceKey]?.find((entry) => entry.host === host);
  if (own && !/\/(community|forum|thread)s?\b/i.test(parsed.pathname)) return { kind: own.kind, publisher: own.publisher };
  const partner = PARTNER_HOSTS.find((entry) => entry.host === host);
  if (partner) return { kind: "partner", publisher: partner.publisher };
  return { kind: "news", publisher: host };
}
