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
  // TODO: Read an explicit logo choice first once the server supports it.
  const normalized = name.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
  const asset = aliases.get(normalized);
  return asset ? "/brands/" + asset + ".svg" : null;
}

export function billMonogram(name: string): string {
  const words = name.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  return words.slice(0, 2)
    .map((word) => graphemes.segment(word).containing(0)?.segment.toUpperCase())
    .join("") || "·";
}
