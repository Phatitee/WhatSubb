/**
 * Home Screen quick actions and other one-time `?action=` links into the signed-in app.
 *
 * Only known values run. The app reads the action once, after sign-in and the shell are ready,
 * then removes it from the address with history replacement so Back, refresh or closing the
 * overlay never runs it again.
 */
export const APP_ACTIONS = ["add", "scan", "review"] as const;
export type AppAction = (typeof APP_ACTIONS)[number];

export function parseAppAction(search: string): AppAction | null {
  const value = new URLSearchParams(search).get("action");
  return value && (APP_ACTIONS as readonly string[]).includes(value) ? (value as AppAction) : null;
}

/**
 * Returns the same address without the `action` parameter, keeping every other parameter,
 * the hash and the path as they were. Returns null when there is nothing to remove.
 */
export function withoutActionParam(pathname: string, search: string, hash: string): string | null {
  const params = new URLSearchParams(search);
  if (!params.has("action")) return null;
  params.delete("action");
  const rest = params.toString();
  return pathname + (rest ? `?${rest}` : "") + hash;
}

/**
 * Accepts only a same-origin path inside the signed-in app. Anything else (other origins,
 * protocol-relative or backslash tricks, encoded slashes, other sections) returns null.
 */
export function safeAppPath(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 512) return null;
  if (!raw.startsWith("/app/")) return null;
  if (raw.includes("\\") || raw.includes("//") || /%2f|%5c/i.test(raw)) return null;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  try {
    const url = new URL(raw, "https://whatsubb.invalid");
    if (url.origin !== "https://whatsubb.invalid" || !url.pathname.startsWith("/app/")) return null;
    if (url.pathname.split("/").some((part) => part === "..")) return null;
    return url.pathname + url.search + url.hash;
  } catch {
    return null;
  }
}

/**
 * The sign-in page address for a signed-out visit. A destination other than the plain
 * Schedule page is carried in `next`, so a Home Screen shortcut still lands where it pointed.
 */
export function loginUrl(
  reason: string | undefined,
  current: { pathname: string; search: string; hash: string } | null,
): string {
  const params = new URLSearchParams();
  if (reason) params.set("reason", reason);
  if (current) {
    const destination = safeAppPath(current.pathname + current.search + current.hash);
    if (destination && destination !== "/app/") params.set("next", destination);
  }
  const query = params.toString();
  return query ? `/login/?${query}` : "/login/";
}

/** The current window location as loginUrl expects it, or null outside a browser. */
export function currentLocation(): { pathname: string; search: string; hash: string } | null {
  if (typeof window === "undefined") return null;
  const { pathname, search, hash } = window.location;
  return { pathname, search, hash };
}

const PENDING_NEXT_KEY = "whatsubb.pendingNext.v1";

/** Remembers where to go after a Google sign-in, which always returns to /app/. */
export function rememberPendingNext(next: string | null): void {
  const safe = safeAppPath(next);
  try {
    if (safe) window.sessionStorage.setItem(PENDING_NEXT_KEY, safe);
    else window.sessionStorage.removeItem(PENDING_NEXT_KEY);
  } catch {
    // Storage can be unavailable; the user then lands on the Schedule page.
  }
}

/** Reads and forgets the remembered destination. */
export function takePendingNext(): string | null {
  try {
    const value = window.sessionStorage.getItem(PENDING_NEXT_KEY);
    window.sessionStorage.removeItem(PENDING_NEXT_KEY);
    return safeAppPath(value);
  } catch {
    return null;
  }
}
