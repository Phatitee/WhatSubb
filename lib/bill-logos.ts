export const BUNDLED_LOGOS = [
  { slug: "netflix", label: "Netflix" },
  { slug: "spotify", label: "Spotify" },
  { slug: "youtube", label: "YouTube" },
  { slug: "notion", label: "Notion" },
  { slug: "headspace", label: "Headspace" },
] as const;

const bundledSlugs = new Set<string>(BUNDLED_LOGOS.map((item) => item.slug));

const aliases = new Map<string, string>([
  ["netflix", "netflix"],
  ["netflix standard", "netflix"],
  ["netflix premium", "netflix"],
  ["spotify", "spotify"],
  ["spotify premium", "spotify"],
  ["spotify family", "spotify"],
  ["spotify premium individual", "spotify"],
  ["youtube", "youtube"],
  ["youtube premium", "youtube"],
  ["youtube music", "youtube"],
  ["notion", "notion"],
  ["notion plus", "notion"],
  ["headspace", "headspace"],
]);

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function brandLogo(name: string): string | null {
  const normalized = name.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
  const asset = aliases.get(normalized);
  return asset ? "/brands/" + asset + ".svg" : null;
}

export function resolveBillLogo(name: string, logo?: string | null): string | null {
  if (logo) {
    if (logo.startsWith("si:")) {
      const slug = logo.slice(3);
      return bundledSlugs.has(slug) ? `/brands/${slug}.svg` : null;
    }
    if (logo.startsWith("domain:")) {
      const domain = logo.slice(7).trim().toLowerCase();
      return domain ? `/api/v1/logos?domain=${encodeURIComponent(domain)}` : null;
    }
  }
  return brandLogo(name);
}

export function billMonogram(name: string): string {
  const words = name.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  return words.slice(0, 2)
    .map((word) => graphemes.segment(word).containing(0)?.segment.toUpperCase())
    .join("") || "·";
}
