/**
 * Rules for the "Keep WhatSubb on your Home Screen" guide: browser-local preferences,
 * when the guide may open by itself, and which walkthrough fits the browser.
 *
 * The site cannot tell for sure whether WhatSubb is installed. It only knows about a
 * standalone launch, or an `appinstalled` event in browsers that send one, so nothing here
 * claims more than that. Preferences never hold credentials.
 */

export const INSTALL_PREFS_KEY = "whatsubb.installGuide.v1";
export const INSTALL_SESSION_KEY = "whatsubb.installGuide.shownThisSession.v1";

export const DAY_MS = 24 * 60 * 60 * 1000;
/** X, Escape, backdrop, Maybe later or a dismissed browser prompt. */
export const DISMISS_SNOOZE_DAYS = 7;
/** Got it at the end of the walkthrough. Finishing it does not mean WhatSubb was installed. */
export const DONE_SNOOZE_DAYS = 30;
/** Wait after the signed-in app is ready before the guide may open by itself. */
export const AUTO_OPEN_DELAY_MS = 1500;
/** How often to look again while another flow is active. */
export const AUTO_OPEN_RETRY_MS = 2000;

export type InstallPrefs = {
  /** Epoch ms; automatic presentation waits until then. */
  snoozedUntil: number | null;
  /** "Don't show this again": no automatic presentation until the user turns tips back on. */
  optedOut: boolean;
  /** A supported browser reported an installation. */
  installed: boolean;
};

export const DEFAULT_INSTALL_PREFS: InstallPrefs = { snoozedUntil: null, optedOut: false, installed: false };

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Falls back to memory when the browser blocks storage (private modes, disabled cookies). */
export function createMemoryStorage(): KeyValueStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key),
  };
}

function usable(storage: KeyValueStorage | null | undefined): KeyValueStorage | null {
  if (!storage) return null;
  try {
    const probe = "whatsubb.storageProbe";
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return null;
  }
}

export type InstallPrefsStore = {
  read(): InstallPrefs;
  write(next: InstallPrefs): void;
  wasShownThisSession(): boolean;
  markShownThisSession(): void;
};

export function createInstallPrefsStore(
  local: KeyValueStorage | null | undefined,
  session: KeyValueStorage | null | undefined,
): InstallPrefsStore {
  const localStore = usable(local) ?? createMemoryStorage();
  const sessionStore = usable(session) ?? createMemoryStorage();
  return {
    read() {
      try {
        const raw = localStore.getItem(INSTALL_PREFS_KEY);
        return raw ? normalizePrefs(JSON.parse(raw)) : { ...DEFAULT_INSTALL_PREFS };
      } catch {
        return { ...DEFAULT_INSTALL_PREFS };
      }
    },
    write(next) {
      try {
        localStore.setItem(INSTALL_PREFS_KEY, JSON.stringify(normalizePrefs(next)));
      } catch {
        // A full or blocked store keeps the previous value; the guide still works this visit.
      }
    },
    wasShownThisSession() {
      try {
        return sessionStore.getItem(INSTALL_SESSION_KEY) === "1";
      } catch {
        return false;
      }
    },
    markShownThisSession() {
      try {
        sessionStore.setItem(INSTALL_SESSION_KEY, "1");
      } catch {
        // Ignore: at worst the guide could open once more in this tab.
      }
    },
  };
}

export function normalizePrefs(value: unknown): InstallPrefs {
  const input = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const snoozedUntil = typeof input.snoozedUntil === "number" && Number.isFinite(input.snoozedUntil)
    ? input.snoozedUntil
    : null;
  return {
    snoozedUntil,
    optedOut: input.optedOut === true,
    installed: input.installed === true,
  };
}

/** How the user left the guide. */
export type GuideExit = "dismissed" | "completed" | "installed";

/**
 * Applies the dismissal table. The checkbox outranks every snooze: when it is ticked on
 * leaving any step, automatic tips stay off until the user turns them back on. Leaving with
 * the box cleared (only possible after opening the guide from Account) turns them back on.
 */
export function prefsAfterExit(
  prefs: InstallPrefs,
  exit: GuideExit,
  dontShowAgain: boolean,
  now: number,
): InstallPrefs {
  const snoozeDays = exit === "completed" ? DONE_SNOOZE_DAYS : DISMISS_SNOOZE_DAYS;
  return {
    snoozedUntil: exit === "installed" ? prefs.snoozedUntil : now + snoozeDays * DAY_MS,
    optedOut: dontShowAgain,
    installed: prefs.installed || exit === "installed",
  };
}

export type AutoOpenContext = {
  prefs: InstallPrefs;
  now: number;
  shownThisSession: boolean;
  /** display-mode: standalone, or navigator.standalone on iOS. */
  standalone: boolean;
  /** A phone or tablet browser. Desktop never gets the automatic guide. */
  mobile: boolean;
};

export type AutoOpenDecision =
  | { open: true }
  | { open: false; reason: "standalone" | "installed" | "opted-out" | "desktop" | "shown-this-session" | "snoozed" };

export function autoOpenDecision(context: AutoOpenContext): AutoOpenDecision {
  const { prefs, now } = context;
  if (context.standalone) return { open: false, reason: "standalone" };
  if (prefs.installed) return { open: false, reason: "installed" };
  if (prefs.optedOut) return { open: false, reason: "opted-out" };
  if (!context.mobile) return { open: false, reason: "desktop" };
  if (context.shownThisSession) return { open: false, reason: "shown-this-session" };
  if (prefs.snoozedUntil !== null && now < prefs.snoozedUntil) return { open: false, reason: "snoozed" };
  return { open: true };
}

export type BrowserInfo = {
  os: "ios" | "android" | "other";
  browser: "safari" | "chrome" | "firefox" | "edge" | "samsung" | "in-app" | "other";
  mobile: boolean;
};

/**
 * Reads the platform from the user agent. iPadOS reports itself as a Mac, so a Mac with a
 * touch screen counts as iOS.
 */
export function detectBrowser(userAgent: string, maxTouchPoints = 0): BrowserInfo {
  const ua = userAgent || "";
  const ipadOs = /Macintosh/.test(ua) && maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/.test(ua) || ipadOs) {
    let browser: BrowserInfo["browser"] = "other";
    if (/FBAN|FBAV|Instagram|Line\/|GSA\/|MicroMessenger|TikTok/i.test(ua)) browser = "in-app";
    else if (/CriOS/.test(ua)) browser = "chrome";
    else if (/FxiOS/.test(ua)) browser = "firefox";
    else if (/EdgiOS/.test(ua)) browser = "edge";
    else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = "safari";
    return { os: "ios", browser, mobile: true };
  }
  if (/Android/.test(ua)) {
    let browser: BrowserInfo["browser"] = "other";
    if (/; wv\)|FBAN|FBAV|Instagram|Line\//.test(ua)) browser = "in-app";
    else if (/SamsungBrowser/.test(ua)) browser = "samsung";
    else if (/Firefox\//.test(ua)) browser = "firefox";
    else if (/EdgA\//.test(ua)) browser = "edge";
    else if (/Chrome\//.test(ua)) browser = "chrome";
    return { os: "android", browser, mobile: /Mobile|Android/.test(ua) };
  }
  let browser: BrowserInfo["browser"] = "other";
  if (/Edg\//.test(ua)) browser = "edge";
  else if (/Firefox\//.test(ua)) browser = "firefox";
  else if (/Chrome\//.test(ua)) browser = "chrome";
  else if (/Safari\//.test(ua)) browser = "safari";
  return { os: "other", browser, mobile: false };
}

export type GuideKind = "ios-safari" | "ios-other" | "android" | "desktop";

export function guideKind(info: BrowserInfo): GuideKind {
  if (info.os === "ios") return info.browser === "safari" ? "ios-safari" : "ios-other";
  if (info.os === "android") return "android";
  return "desktop";
}

export type GuideIllustration =
  | "home"
  | "share"
  | "page-menu"
  | "menu-share"
  | "share-sheet"
  | "add"
  | "menu"
  | "menu-install"
  | "confirm"
  | "open-safari";

export type GuideSlide = {
  id: string;
  heading: string;
  body: string[];
  illustration: GuideIllustration;
  /** Describes the illustration for screen readers: the same action the text asks for. */
  art: string;
  primary: string;
};

const INTRO: GuideSlide = {
  id: "intro",
  heading: "Keep WhatSubb on your Home Screen",
  body: ["Open your bills in one tap, like any other app on your phone."],
  illustration: "home",
  art: "Example: the WhatSubb icon on a phone’s Home Screen",
  primary: "Show me how",
};

/** The steps for each browser. The text stays readable without the illustrations. */
export function guideSlides(info: BrowserInfo): GuideSlide[] {
  const kind = guideKind(info);
  if (kind === "ios-safari") {
    // Apple's steps: Page Menu (More on some versions) then Share, or Share straight from the
    // toolbar when the tab bar sits at the top or bottom; scroll to Add to Home Screen (Edit
    // Actions adds it when missing); leave Open as Web App on; tap Add.
    return [
      INTRO,
      {
        id: "page-menu",
        heading: "Open Safari’s menu",
        body: [
          "Tap the Page Menu button (…) beside the address bar. Some versions call it More.",
          "Share button already in your toolbar at the top or bottom? Tap it and skip the next step.",
        ],
        illustration: "page-menu",
        art: "Example: the Page Menu button (…) highlighted beside Safari’s address bar, or the Share button in the toolbar",
        primary: "Next",
      },
      {
        id: "share",
        heading: "Tap Share",
        body: ["In the menu that opens, tap Share. Its icon is a square with an arrow pointing up."],
        illustration: "menu-share",
        art: "Example: Share highlighted in Safari’s Page Menu",
        primary: "Next",
      },
      {
        id: "add-to-home",
        heading: "Scroll to Add to Home Screen",
        body: [
          "In the Share sheet, scroll down and tap Add to Home Screen.",
          "Not in the list? Scroll to the bottom, tap Edit Actions, and add Add to Home Screen.",
        ],
        illustration: "share-sheet",
        art: "Example: Add to Home Screen highlighted lower down in the Share sheet, with Edit Actions at the bottom",
        primary: "Next",
      },
      {
        id: "confirm",
        heading: "Turn on Open as Web App, then tap Add",
        body: [
          "If you see Open as Web App, turn it on so WhatSubb opens in its own window.",
          "Tap Add in the top corner. Then tap the new WhatSubb icon on your Home Screen.",
        ],
        illustration: "add",
        art: "Example: Open as Web App switched on and the Add button highlighted",
        primary: "Got it",
      },
    ];
  }
  if (kind === "ios-other") {
    if (info.browser === "in-app" || info.browser === "other") {
      return [
        INTRO,
        {
          id: "open-safari",
          heading: "Open this page in Safari",
          body: [
            "This browser can’t add pages to your Home Screen.",
            "Use its menu to choose Open in Safari, or copy the address and paste it into Safari.",
          ],
          illustration: "open-safari",
          art: "Example: Open in Safari highlighted in the browser menu",
          primary: "Next",
        },
        {
          id: "add-to-home",
          heading: "Choose Add to Home Screen",
          body: ["In Safari, tap Share, then Add to Home Screen."],
          illustration: "share-sheet",
          art: "Example: Add to Home Screen highlighted in the Share sheet",
          primary: "Next",
        },
        {
          id: "confirm",
          heading: "Tap Add",
          body: [
            "Leave Open as Web App on if you see it, then tap Add.",
            "Tap the new WhatSubb icon to open your bills.",
          ],
          illustration: "add",
          art: "Example: Open as Web App switched on and the Add button highlighted",
          primary: "Got it",
        },
      ];
    }
    const name = info.browser === "chrome" ? "Chrome" : info.browser === "edge" ? "Edge" : "Firefox";
    return [
      INTRO,
      {
        id: "share",
        heading: "Open Share",
        body: [
          `Tap the Share button in ${name}. It is in the address bar or in the menu.`,
          "If your browser has no Add to Home Screen option, open this page in Safari instead.",
        ],
        illustration: "share",
        art: `Example: the Share button highlighted in ${name}’s address bar`,
        primary: "Next",
      },
      {
        id: "add-to-home",
        heading: "Choose Add to Home Screen",
        body: ["Scroll the Share sheet and tap Add to Home Screen. You may need to tap More first."],
        illustration: "share-sheet",
        art: "Example: Add to Home Screen highlighted in the Share sheet",
        primary: "Next",
      },
      {
        id: "confirm",
        heading: "Tap Add",
        body: [
          "Leave Open as Web App on if you see it, then tap Add.",
          "Tap the new WhatSubb icon to open your bills.",
        ],
        illustration: "add",
        art: "Example: Open as Web App switched on and the Add button highlighted",
        primary: "Got it",
      },
    ];
  }
  if (kind === "android") {
    if (info.browser === "chrome") {
      // Chrome's steps: ⋮ then Install and create shortcut (Install app, or Add to Home screen,
      // on older versions), then Install. Create shortcut only adds a link that opens in Chrome.
      return [
        INTRO,
        {
          id: "menu",
          heading: "Open Chrome’s menu",
          body: ["Tap the menu button (⋮) at the right of the address bar."],
          illustration: "menu",
          art: "Example: Chrome’s menu button (⋮) highlighted next to the address bar",
          primary: "Next",
        },
        {
          id: "menu-install",
          heading: "Tap Install and create shortcut",
          body: [
            "Scroll the menu and tap Install and create shortcut.",
            "Older versions of Chrome say Install app, or Add to Home screen, instead.",
          ],
          illustration: "menu-install",
          art: "Example: Install and create shortcut highlighted in Chrome’s menu",
          primary: "Next",
        },
        {
          id: "confirm",
          heading: "Choose Install",
          body: [
            "Tap Install. WhatSubb then opens in its own window from your Home Screen and apps list.",
            "Create shortcut only adds a link that opens the page in Chrome, so pick Install when you see both.",
          ],
          illustration: "confirm",
          art: "Example: Install highlighted in Chrome’s box, above Create shortcut",
          primary: "Got it",
        },
      ];
    }
    const menu =
      info.browser === "samsung"
        ? "Tap the menu button (three lines) at the bottom of Samsung Internet."
        : info.browser === "firefox"
          ? "Tap Firefox’s menu button (three dots)."
          : "Tap the browser’s menu button.";
    return [
      INTRO,
      {
        id: "menu",
        heading: "Open the browser menu",
        body: [menu],
        illustration: "menu",
        art: "Example: the browser menu button highlighted",
        primary: "Next",
      },
      {
        id: "menu-install",
        heading: "Choose Install app",
        body: [
          info.browser === "samsung"
            ? "Tap Add page to, then Home screen."
            : "Tap Install app. Some versions call it Add to Home screen, then Install.",
          "Pick Install when both are offered. Add to Home screen alone can make a bookmark shortcut that opens in the browser.",
        ],
        illustration: "menu-install",
        art: info.browser === "samsung"
          ? "Example: Add page to highlighted in the browser menu"
          : "Example: Install app highlighted in the browser menu",
        primary: "Next",
      },
      {
        id: "confirm",
        heading: "Tap Install",
        body: [
          "Confirm in the box that opens.",
          "Open WhatSubb from the new icon on your Home Screen or in your apps list.",
        ],
        illustration: "confirm",
        art: "Example: the Install button highlighted in the install box",
        primary: "Got it",
      },
    ];
  }
  return [
    {
      id: "intro",
      heading: "Install WhatSubb on this computer",
      body: ["Open your bills in their own window, straight from your dock or Start menu."],
      illustration: "home",
      art: "Example: the WhatSubb icon among other apps",
      primary: "Show me how",
    },
    {
      id: "menu-install",
      heading: "Use your browser’s install option",
      body: [
        info.browser === "safari"
          ? "In Safari on a Mac, choose File, then Add to Dock."
          : "Look for the install icon at the right of the address bar, or open the browser menu and choose Install WhatSubb.",
        "Firefox on a computer has no install option. A bookmark works there instead.",
      ],
      illustration: "menu-install",
      art: info.browser === "safari"
        ? "Example: Add to Dock highlighted in Safari’s File menu"
        : "Example: Install WhatSubb highlighted in the browser menu",
      primary: "Got it",
    },
  ];
}
