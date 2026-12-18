/**
 * Derive up to two uppercase avatar initials from a display name.
 * Strips parenthetical/bracketed qualifiers such as "(Demo)" and ignores
 * punctuation so symbols like "(" never leak into initials.
 */
export function userInitials(name: string): string {
  const withoutQualifiers = name.replace(/\([^)]*\)|\[[^\]]*\]/g, " ");
  const extractWords = (input: string) =>
    input
      .trim()
      .split(/\s+/)
      .map((part) => (part.match(/[\p{L}\p{N}]/gu) ?? []).join(""))
      .filter(Boolean);

  const primaryWords = extractWords(withoutQualifiers);
  const parts = primaryWords.length > 0 ? primaryWords : extractWords(name);

  if (parts.length >= 2) {
    const first = Array.from(parts[0])[0] ?? "";
    const second = Array.from(parts[1])[0] ?? "";
    return (first + second).toUpperCase();
  }
  if (parts.length === 1) {
    return Array.from(parts[0]).slice(0, 2).join("").toUpperCase();
  }
  return "WS";
}
