/**
 * WhatSubb i18n foundation — stable API shared across all features and workers.
 *
 * Pure module (safe for Node, API, SSR, Vitest, and browser). React provider and hooks
 * live in `./react` (`LocaleProvider`, `useLocale`, `useCatalog`, `useMessages`).
 *
 * Adding translations for a new feature:
 * 1. Create a file in `lib/i18n/messages/<feature>.ts` exporting one or more catalogs
 *    created with `defineCatalog({ en: { ... }, th: { ... } })`.
 * 2. In React components, read strings via `const t = useCatalog(myCatalog)` and
 *    format dates/money via `const { locale, formatDate, formatMoney } = useLocale()`.
 * 3. `tests/unit/i18n.test.ts` automatically verifies every file in `lib/i18n/messages/`
 *    has matching English and Thai keys, non-empty text, and compatible function arities.
 *
 * Formatting contract:
 * - Thai UI displays Buddhist-era years (CE + 543) with ASCII 0-9 digits.
 * - CSV exports and stored dates stay ISO CE (`YYYY-MM-DD`).
 * - Stored money is integer minor units; THB renders as `บาท` in Thai and `THB` in English.
 */

import { DEFAULT_LOCALE, LOCALES, type Locale } from "./format";

export {
  DEFAULT_LOCALE,
  LOCALES,
  formatDate,
  formatDateTime,
  formatDayMonth,
  formatMajorMoney,
  formatMoney,
  formatMonthYear,
  formatNumber,
  formatWeekday,
  formatYear,
  intlLocale,
  type Locale,
} from "./format";

export const LOCALE_STORAGE_KEY = "whatsubb.locale";
export const LOCALE_PRE_AUTH_KEY = "whatsubb.locale.preAuth";
export const LOCALE_CHANNEL_NAME = "whatsubb.locale";

/** Recursively widens string literals so `th` can hold translated strings matching `en`'s structure. */
export type CatalogShape<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => CatalogShape<R>
    : T extends readonly (infer U)[]
      ? readonly CatalogShape<U>[]
      : T extends object
        ? { readonly [K in keyof T]: CatalogShape<T[K]> }
        : T;

export type Catalog<T> = {
  readonly en: T;
  readonly th: CatalogShape<T>;
};

/** Defines a strictly matched English/Thai message catalog for one feature or screen. */
export function defineCatalog<const T>(catalog: {
  readonly en: T;
  readonly th: CatalogShape<T>;
}): Catalog<CatalogShape<T>> {
  return catalog as Catalog<CatalogShape<T>>;
}

/** Selects the active language branch of a catalog. */
export function pickCatalog<T>(catalog: Catalog<T>, locale: Locale): CatalogShape<T> {
  return (locale === "th" ? catalog.th : catalog.en) as CatalogShape<T>;
}

/** Type guard accepting only `"en"` or `"th"`. */
export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "th";
}

function matchBrowserTag(tag: string): Locale | null {
  const base = tag.trim().toLowerCase().split(/[-_]/)[0];
  if (base === "th") return "th";
  if (base === "en") return "en";
  return null;
}

/**
 * Resolves the active locale: saved choice wins, otherwise the first browser language
 * WhatSubb speaks (`th` or `en`), defaulting to English.
 */
export function resolveLocale(
  saved: unknown,
  browserLanguages?: readonly string[] | null,
): Locale {
  if (isLocale(saved)) return saved;
  if (browserLanguages) {
    for (const tag of browserLanguages) {
      if (typeof tag !== "string") continue;
      const matched = matchBrowserTag(tag);
      if (matched) return matched;
    }
  }
  return DEFAULT_LOCALE;
}

/** Reads the saved locale from localStorage, returning `null` if unset or unavailable. */
export function readSavedLocale(): Locale | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** Persists the user's locale choice to localStorage. */
export function writeSavedLocale(locale: Locale): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // ignore storage quota / private mode failures
  }
}

/** Resolves the client's effective locale from localStorage and `navigator.languages`. */
export function detectClientLocale(): Locale {
  if (typeof window === "undefined") return DEFAULT_LOCALE;
  const saved = readSavedLocale();
  const browser =
    typeof navigator !== "undefined"
      ? navigator.languages?.length
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : []
      : [];
  return resolveLocale(saved, browser);
}

/**
 * Inline synchronous bootstrap script for `app/layout.tsx`.
 * Runs before first paint to set `<html lang>` and prevent flashing the wrong language
 * when the resolved client locale differs from the statically exported HTML (`en`).
 */
export const LOCALE_BOOTSTRAP_SCRIPT = `(function(){try{var s=null;try{s=localStorage.getItem(${JSON.stringify(LOCALE_STORAGE_KEY)});}catch(e){}var l=s==="th"||s==="en"?s:null;if(!l){var langs=navigator.languages&&navigator.languages.length?navigator.languages:(navigator.language?[navigator.language]:[]);for(var i=0;i<langs.length;i++){var b=String(langs[i]||"").trim().toLowerCase().split(/[-_]/)[0];if(b==="th"){l="th";break;}if(b==="en"){l="en";break;}}}l=l||${JSON.stringify(DEFAULT_LOCALE)};var r=document.documentElement;r.lang=l;r.dataset.locale=l;if(l!==${JSON.stringify(DEFAULT_LOCALE)}){r.dataset.i18nPending="1";setTimeout(function(){delete r.dataset.i18nPending;},1500);}}catch(e){}})();`;
