// What some providers say about who may share a plan. Each entry was read on the provider's own
// page on the date shown. A provider whose rule could not be read there is left out.

export type SharingRule = {
  /** The rule in short. It never says that a split is allowed. */
  text: string;
  source: string;
  url: string;
  checkedOn: string;
};

const RULES: { slug: string; name: RegExp; rule: SharingRule }[] = [
  {
    slug: "netflix",
    name: /^netflix\b/i,
    rule: {
      text: "Netflix accounts can’t be shared outside your household, except with a paid extra member.",
      source: "Netflix Help Center",
      url: "https://help.netflix.com/en/node/123277",
      checkedOn: "2026-12-22",
    },
  },
  {
    slug: "spotify",
    name: /^spotify\b/i,
    rule: {
      text: "Spotify’s family plan is for family members who live at the same address.",
      source: "Spotify Paid Subscription Terms",
      url: "https://www.spotify.com/us/legal/premium-family-terms/",
      checkedOn: "2026-12-22",
    },
  },
  {
    slug: "youtube",
    name: /^youtube\b/i,
    rule: {
      text: "A YouTube family plan is for up to 5 family members who live in the family manager’s household.",
      source: "YouTube Help",
      url: "https://support.google.com/youtube/answer/7507744",
      checkedOn: "2026-12-22",
    },
  },
  {
    slug: "apple",
    name: /^(apple (one|music|tv\+?|arcade|fitness\+?|news\+?)|icloud\+?)(\s|$)/i,
    rule: {
      text: "Apple lets you share with up to 5 family members in one Family Sharing group.",
      source: "Apple Family Sharing",
      url: "https://www.apple.com/family-sharing/",
      checkedOn: "2026-12-22",
    },
  },
];

export function sharingRule(bill: { name: string; logo?: string | null }): SharingRule | null {
  const name = bill.name.normalize("NFKC").trim();
  const match = RULES.find(
    ({ slug, name: pattern }) =>
      pattern.test(name) || bill.logo === `si:${slug}` || bill.logo === `domain:${slug}.com`,
  );
  return match?.rule ?? null;
}
