import type { TrackerBill } from "./tracker-api";

const STORAGE_KEY = "whatsubb.accountCache.v1";
const NAV_PREV_KEY = "whatsubb.nav.prev";
const FORECAST_MONTH_KEY = "whatsubb.forecast.selectedMonth";
const SCROLL_PREFIX = "whatsubb.scroll.";

export type CachedAccountBills = {
  accountId: string;
  bills: TrackerBill[];
  updatedAt: number;
};

let memoryCache: CachedAccountBills | null = null;

function safeSessionStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function getCachedAccountBills(accountId: string): CachedAccountBills | null {
  if (!accountId) return null;
  if (memoryCache) {
    if (memoryCache.accountId === accountId) return memoryCache;
    // Different account: immediately purge stale cache so prior-account data never leaks.
    clearAccountCache();
    return null;
  }
  const storage = safeSessionStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedAccountBills>;
    if (
      parsed.accountId === accountId &&
      Array.isArray(parsed.bills) &&
      typeof parsed.updatedAt === "number"
    ) {
      memoryCache = {
        accountId: parsed.accountId,
        bills: parsed.bills as TrackerBill[],
        updatedAt: parsed.updatedAt,
      };
      return memoryCache;
    }
    // Account mismatch or malformed entry: purge immediately.
    storage.removeItem(STORAGE_KEY);
    return null;
  } catch {
    storage.removeItem(STORAGE_KEY);
    return null;
  }
}

export function setCachedAccountBills(
  accountId: string,
  bills: TrackerBill[],
  updatedAt = Date.now(),
): CachedAccountBills {
  const entry: CachedAccountBills = { accountId, bills, updatedAt };
  memoryCache = entry;
  const storage = safeSessionStorage();
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(entry));
    } catch {
      // Ignore quota errors in restricted browsers.
    }
  }
  return entry;
}

export function clearAccountCache(): void {
  memoryCache = null;
  const storage = safeSessionStorage();
  if (storage) {
    try {
      storage.removeItem(STORAGE_KEY);
      storage.removeItem(FORECAST_MONTH_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}

export function formatUpdatedTime(timestamp: number): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

export function readPrevNavTab(): string | null {
  const storage = safeSessionStorage();
  if (!storage) return null;
  try {
    return storage.getItem(NAV_PREV_KEY);
  } catch {
    return null;
  }
}

export function writePrevNavTab(tab: string): void {
  const storage = safeSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(NAV_PREV_KEY, tab);
  } catch {
    // Ignore storage errors.
  }
}

export function readSelectedForecastMonth(): string | null {
  const storage = safeSessionStorage();
  if (!storage) return null;
  try {
    return storage.getItem(FORECAST_MONTH_KEY);
  } catch {
    return null;
  }
}

export function writeSelectedForecastMonth(month: string): void {
  const storage = safeSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(FORECAST_MONTH_KEY, month);
  } catch {
    // Ignore storage errors.
  }
}

export function saveRouteScroll(pathname: string, y: number): void {
  const storage = safeSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(`${SCROLL_PREFIX}${pathname}`, String(Math.max(0, Math.round(y))));
  } catch {
    // Ignore storage errors.
  }
}

export function readRouteScroll(pathname: string): number | null {
  const storage = safeSessionStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(`${SCROLL_PREFIX}${pathname}`);
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  } catch {
    return null;
  }
}
