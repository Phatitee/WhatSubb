"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_LOCALE,
  LOCALE_CHANNEL_NAME,
  LOCALE_PRE_AUTH_KEY,
  LOCALE_STORAGE_KEY,
  detectClientLocale,
  formatDate as formatIsoDate,
  formatDateTime as formatIsoDateTime,
  formatDayMonth as formatIsoDayMonth,
  formatMajorMoney as formatMajorAmount,
  formatMoney as formatMinorMoney,
  formatMonthYear as formatIsoMonthYear,
  formatNumber as formatLocaleNumber,
  formatWeekday as formatIsoWeekday,
  formatYear as formatLocaleYear,
  isLocale,
  pickCatalog,
  readSavedLocale,
  writeSavedLocale,
  type Catalog,
  type CatalogShape,
  type Locale,
} from "./index";
import { commonCatalog } from "./messages/common";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type LocalePersistFn = (locale: Locale) => void;

export type LocaleContextValue = {
  locale: Locale;
  isThai: boolean;
  ready: boolean;
  /** Switches the UI language immediately, saves locally, and notifies any registered account persister. */
  setLocale: (next: Locale) => void;
  /** Applies an account-stored locale fetched from `/api/v1/me` unless the user just picked one pre-auth. */
  applyAccountLocale: (accountLocale: Locale | null | undefined) => void;
  /** Registers a callback (used by signed-in shell) to persist locale changes to the server account. */
  registerPersister: (fn: LocalePersistFn | null) => void;
  formatYear: (ceYear: number) => string;
  formatDate: (isoDate: string, options?: Intl.DateTimeFormatOptions) => string;
  formatDateTime: (
    isoTimestamp: string,
    timeZone?: string,
    options?: Intl.DateTimeFormatOptions,
  ) => string;
  formatMonthYear: (isoDate: string, month?: "long" | "short") => string;
  formatDayMonth: (isoDate: string, month?: "long" | "short") => string;
  formatWeekday: (isoDate: string, style?: "long" | "short" | "narrow") => string;
  formatMoney: (amountInMinorUnits: number, currency: "THB" | "USD") => string;
  formatMajorMoney: (amount: number, currency: "THB" | "USD", decimals?: number) => string;
  formatNumber: (value: number, options?: Intl.NumberFormatOptions) => string;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

function syncDocumentLocale(locale: Locale): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (root.lang !== locale) root.lang = locale;
  if (root.dataset.locale !== locale) root.dataset.locale = locale;
  if (root.dataset.i18nPending) delete root.dataset.i18nPending;
}

function readPreAuthPicked(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(LOCALE_PRE_AUTH_KEY) === "1";
  } catch {
    return false;
  }
}

function setPreAuthPicked(picked: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (picked) window.sessionStorage.setItem(LOCALE_PRE_AUTH_KEY, "1");
    else window.sessionStorage.removeItem(LOCALE_PRE_AUTH_KEY);
  } catch {
    // ignore storage errors
  }
}

export function LocaleProvider({
  children,
  initialLocale = DEFAULT_LOCALE,
}: {
  children: ReactNode;
  initialLocale?: Locale;
}) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [ready, setReady] = useState(false);
  const persisterRef = useRef<LocalePersistFn | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const accountSyncedRef = useRef(false);

  // Resolve client locale synchronously before paint so static export never flashes the wrong language.
  useIsomorphicLayoutEffect(() => {
    const domLocale = document.documentElement.dataset.locale;
    const resolved = isLocale(domLocale) ? domLocale : detectClientLocale();
    setLocaleState(resolved);
    setReady(true);
    if (resolved === initialLocale) {
      syncDocumentLocale(resolved);
    }
  }, [initialLocale]);

  // Clear pending paint lock only after the resolved locale has committed to the DOM.
  useIsomorphicLayoutEffect(() => {
    if (!ready) return;
    syncDocumentLocale(locale);
  }, [locale, ready]);

  // Keep open tabs in sync when language changes in another tab.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOCALE_STORAGE_KEY) return;
      if (isLocale(event.newValue)) {
        setLocaleState(event.newValue);
        syncDocumentLocale(event.newValue);
      }
    };
    window.addEventListener("storage", onStorage);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel === "function") {
      channel = new BroadcastChannel(LOCALE_CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (isLocale(event.data)) {
          setLocaleState(event.data);
          syncDocumentLocale(event.data);
        }
      };
      channelRef.current = channel;
    }

    return () => {
      window.removeEventListener("storage", onStorage);
      channel?.close();
      channelRef.current = null;
    };
  }, []);

  const registerPersister = useCallback((fn: LocalePersistFn | null) => {
    persisterRef.current = fn;
    if (!fn) accountSyncedRef.current = false;
  }, []);

  const setLocale = useCallback((next: Locale) => {
    if (!isLocale(next)) return;
    setLocaleState(next);
    writeSavedLocale(next);
    syncDocumentLocale(next);
    try {
      channelRef.current?.postMessage(next);
    } catch {
      // ignore closed channel
    }
    if (persisterRef.current) {
      setPreAuthPicked(false);
      persisterRef.current(next);
    } else {
      // User explicitly chose a language before signing in; carry it into the account on login.
      setPreAuthPicked(true);
    }
  }, []);

  const applyAccountLocale = useCallback((accountLocale: Locale | null | undefined) => {
    if (accountSyncedRef.current) return;
    accountSyncedRef.current = true;

    const saved = readSavedLocale();
    if (readPreAuthPicked() && saved) {
      setPreAuthPicked(false);
      if (accountLocale !== saved && persisterRef.current) {
        persisterRef.current(saved);
      }
      return;
    }

    if (isLocale(accountLocale)) {
      setLocaleState(accountLocale);
      writeSavedLocale(accountLocale);
      syncDocumentLocale(accountLocale);
    }
  }, []);

  const value = useMemo<LocaleContextValue>(
    () => ({
      locale,
      isThai: locale === "th",
      ready,
      setLocale,
      applyAccountLocale,
      registerPersister,
      formatYear: (ceYear) => formatLocaleYear(ceYear, locale),
      formatDate: (isoDate, options) => formatIsoDate(isoDate, locale, options),
      formatDateTime: (isoTimestamp, timeZone, options) =>
        formatIsoDateTime(isoTimestamp, locale, timeZone, options),
      formatMonthYear: (isoDate, month) => formatIsoMonthYear(isoDate, locale, month),
      formatDayMonth: (isoDate, month) => formatIsoDayMonth(isoDate, locale, month),
      formatWeekday: (isoDate, style) => formatIsoWeekday(isoDate, locale, style),
      formatMoney: (amountInMinorUnits, currency) =>
        formatMinorMoney(amountInMinorUnits, currency, locale),
      formatMajorMoney: (amount, currency, decimals) =>
        formatMajorAmount(amount, currency, locale, decimals),
      formatNumber: (num, options) => formatLocaleNumber(num, locale, options),
    }),
    [locale, ready, setLocale, applyAccountLocale, registerPersister],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

/** Returns the active locale, switcher, and locale-aware date/money formatters. */
export function useLocale(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (ctx) return ctx;
  // Safe fallback if a component renders outside LocaleProvider (e.g. isolated tests).
  return {
    locale: DEFAULT_LOCALE,
    isThai: false,
    ready: true,
    setLocale: () => {},
    applyAccountLocale: () => {},
    registerPersister: () => {},
    formatYear: (ceYear) => formatLocaleYear(ceYear, DEFAULT_LOCALE),
    formatDate: (isoDate, options) => formatIsoDate(isoDate, DEFAULT_LOCALE, options),
    formatDateTime: (isoTimestamp, timeZone, options) =>
      formatIsoDateTime(isoTimestamp, DEFAULT_LOCALE, timeZone, options),
    formatMonthYear: (isoDate, month) => formatIsoMonthYear(isoDate, DEFAULT_LOCALE, month),
    formatDayMonth: (isoDate, month) => formatIsoDayMonth(isoDate, DEFAULT_LOCALE, month),
    formatWeekday: (isoDate, style) => formatIsoWeekday(isoDate, DEFAULT_LOCALE, style),
    formatMoney: (amountInMinorUnits, currency) =>
      formatMinorMoney(amountInMinorUnits, currency, DEFAULT_LOCALE),
    formatMajorMoney: (amount, currency, decimals) =>
      formatMajorAmount(amount, currency, DEFAULT_LOCALE, decimals),
    formatNumber: (num, options) => formatLocaleNumber(num, DEFAULT_LOCALE, options),
  };
}

/** Selects the active language branch from a typed message catalog. */
export function useCatalog<T>(catalog: Catalog<T>): CatalogShape<T> {
  const { locale } = useLocale();
  return useMemo(() => pickCatalog(catalog, locale), [catalog, locale]);
}

/** Convenience hook for shared navigation, actions, cycles, and categories. */
export function useMessages() {
  return useCatalog(commonCatalog);
}
