import type {
  ReceiptAddressInfo,
  ReceiptDocumentItem,
  ReceiptMetrics,
} from "./receipts-api";
import type { AccountProfile, TrackerBill } from "./tracker-api";

const STORAGE_KEY = "whatsubb.accountCache.v1";
const RECEIPT_STORAGE_KEY = "whatsubb.receiptCache.v1";
const FORECAST_MONTH_KEY = "whatsubb.forecast.selectedMonth";
const SCROLL_PREFIX = "whatsubb.scroll.";

export type CachedAccountBills = {
  accountId: string;
  bills: TrackerBill[];
  updatedAt: number;
};

export type CachedReceiptState = {
  accountId: string;
  addressInfo: ReceiptAddressInfo | null;
  hasAddress: boolean;
  documents: ReceiptDocumentItem[];
  hasDocuments: boolean;
  metrics: ReceiptMetrics | null;
  updatedAt: number;
};

// In-memory only: holds the account verified via GET /api/v1/me during the
// current browser JS runtime so client-side SPA tab switches never wipe <main>
// to a blank frame waiting for a redundant /me roundtrip. Never persisted to
// sessionStorage, so cold loads and reloads always verify /me before rendering
// private data (L02).
let verifiedAccountMemory: AccountProfile | null = null;
let memoryCache: CachedAccountBills | null = null;
let receiptMemoryCache: CachedReceiptState | null = null;

function safeSessionStorage(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const accountListeners = new Set<() => void>();

/** Called when the verified account becomes known, switches or is cleared. */
export function onVerifiedAccountChange(listener: () => void): () => void {
  accountListeners.add(listener);
  return () => void accountListeners.delete(listener);
}

function replaceVerifiedAccount(account: AccountProfile | null): void {
  const changed = (verifiedAccountMemory?.id ?? null) !== (account?.id ?? null);
  verifiedAccountMemory = account;
  if (changed) for (const listener of accountListeners) listener();
}

export function getVerifiedAccount(): AccountProfile | null {
  return verifiedAccountMemory;
}

export function setVerifiedAccount(account: AccountProfile): void {
  if (verifiedAccountMemory && verifiedAccountMemory.id !== account.id) {
    clearAccountCache();
  }
  replaceVerifiedAccount(account);
}

export function clearVerifiedAccount(): void {
  replaceVerifiedAccount(null);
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

export function getCachedReceiptState(accountId: string): CachedReceiptState | null {
  if (!accountId) return null;
  if (receiptMemoryCache) {
    if (receiptMemoryCache.accountId === accountId) return receiptMemoryCache;
    receiptMemoryCache = null;
  }
  const storage = safeSessionStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(RECEIPT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedReceiptState>;
    if (
      parsed.accountId === accountId &&
      typeof parsed.updatedAt === "number" &&
      Array.isArray(parsed.documents)
    ) {
      receiptMemoryCache = {
        accountId: parsed.accountId,
        addressInfo: (parsed.addressInfo ?? null) as ReceiptAddressInfo | null,
        hasAddress: Boolean(parsed.hasAddress),
        documents: parsed.documents as ReceiptDocumentItem[],
        hasDocuments: Boolean(parsed.hasDocuments),
        metrics: (parsed.metrics ?? null) as ReceiptMetrics | null,
        updatedAt: parsed.updatedAt,
      };
      return receiptMemoryCache;
    }
    storage.removeItem(RECEIPT_STORAGE_KEY);
    return null;
  } catch {
    storage.removeItem(RECEIPT_STORAGE_KEY);
    return null;
  }
}

export function setCachedReceiptState(
  accountId: string,
  patch: Partial<Omit<CachedReceiptState, "accountId" | "updatedAt">>,
): CachedReceiptState {
  const prev = getCachedReceiptState(accountId);
  const next: CachedReceiptState = {
    accountId,
    addressInfo:
      patch.addressInfo !== undefined ? patch.addressInfo : (prev?.addressInfo ?? null),
    hasAddress: patch.hasAddress !== undefined ? patch.hasAddress : (prev?.hasAddress ?? false),
    documents: patch.documents !== undefined ? patch.documents : (prev?.documents ?? []),
    hasDocuments:
      patch.hasDocuments !== undefined ? patch.hasDocuments : (prev?.hasDocuments ?? false),
    metrics: patch.metrics !== undefined ? patch.metrics : (prev?.metrics ?? null),
    updatedAt: Date.now(),
  };
  receiptMemoryCache = next;
  const storage = safeSessionStorage();
  if (storage) {
    try {
      storage.setItem(RECEIPT_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors in restricted browsers.
    }
  }
  return next;
}

export function clearAccountCache(): void {
  replaceVerifiedAccount(null);
  memoryCache = null;
  receiptMemoryCache = null;
  const storage = safeSessionStorage();
  if (storage) {
    try {
      storage.removeItem(STORAGE_KEY);
      storage.removeItem(RECEIPT_STORAGE_KEY);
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
