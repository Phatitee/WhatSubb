// What some providers say about who may share a plan. Each entry was read on the provider's own
// page on the date shown. A provider whose rule could not be read there is left out.
import { pickCatalog, type Locale } from "./i18n";
import { sharingRulesCatalog } from "./i18n/messages/sharing-rules";

export type SharingRule = {
  /** The rule in short. It never says that a split is allowed. */
  text: string;
  source: string;
  url: string;
  checkedOn: string;
};

type ProviderSlug = keyof typeof sharingRulesCatalog.en;

const RULES: {
  slug: ProviderSlug;
  name: RegExp;
  source: string;
  url: string;
  checkedOn: string;
}[] = [
  {
    slug: "netflix",
    name: /^netflix\b/i,
    source: "Netflix Help Center",
    url: "https://help.netflix.com/en/node/123277",
    checkedOn: "2026-12-22",
  },
  {
    slug: "spotify",
    name: /^spotify\b/i,
    source: "Spotify Paid Subscription Terms",
    url: "https://www.spotify.com/us/legal/premium-family-terms/",
    checkedOn: "2026-12-22",
  },
  {
    slug: "youtube",
    name: /^youtube\b/i,
    source: "YouTube Help",
    url: "https://support.google.com/youtube/answer/7507744",
    checkedOn: "2026-12-22",
  },
  {
    slug: "apple",
    name: /^(apple (one|music|tv\+?|arcade|fitness\+?|news\+?)|icloud\+?)(\s|$)/i,
    source: "Apple Family Sharing",
    url: "https://www.apple.com/family-sharing/",
    checkedOn: "2026-12-22",
  },
];

export function sharingRule(
  bill: { name: string; logo?: string | null },
  locale: Locale = "en",
): SharingRule | null {
  const name = bill.name.normalize("NFKC").trim();
  const match = RULES.find(
    ({ slug, name: pattern }) =>
      pattern.test(name) || bill.logo === `si:${slug}` || bill.logo === `domain:${slug}.com`,
  );
  if (!match) return null;
  return {
    text: pickCatalog(sharingRulesCatalog, locale)[match.slug],
    source: match.source,
    url: match.url,
    checkedOn: match.checkedOn,
  };
}
