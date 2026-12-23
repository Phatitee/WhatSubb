import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  DEFAULT_INSTALL_PREFS,
  INSTALL_PREFS_KEY,
  INSTALL_SESSION_KEY,
  autoOpenDecision,
  createInstallPrefsStore,
  createMemoryStorage,
  detectBrowser,
  guideSlides,
  prefsAfterExit,
  type InstallPrefs,
} from "../../lib/install-guide";

const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);
const IPHONE_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPHONE_CHROME =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const IPHONE_INSTAGRAM =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0";
const IPAD_DESKTOP_MODE =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const PIXEL_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const SAMSUNG =
  "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36";
const DESKTOP_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function eligible(prefs: InstallPrefs, overrides: Partial<Parameters<typeof autoOpenDecision>[0]> = {}) {
  return autoOpenDecision({ prefs, now: NOW, shownThisSession: false, standalone: false, mobile: true, ...overrides });
}

describe("install guide: when it may open by itself", () => {
  it("opens on a first eligible mobile visit", () => {
    expect(eligible(DEFAULT_INSTALL_PREFS)).toEqual({ open: true });
  });

  it("never opens on desktop, in a standalone launch, or twice in one browser session", () => {
    expect(eligible(DEFAULT_INSTALL_PREFS, { mobile: false })).toEqual({ open: false, reason: "desktop" });
    expect(eligible(DEFAULT_INSTALL_PREFS, { standalone: true })).toEqual({ open: false, reason: "standalone" });
    expect(eligible(DEFAULT_INSTALL_PREFS, { shownThisSession: true })).toEqual({
      open: false,
      reason: "shown-this-session",
    });
  });

  it("dismissing (X, Escape, backdrop, Maybe later, a dismissed browser prompt) waits exactly 7 days", () => {
    const after = prefsAfterExit(DEFAULT_INSTALL_PREFS, "dismissed", false, NOW);
    expect(after.snoozedUntil).toBe(NOW + 7 * DAY_MS);
    expect(eligible(after, { now: NOW + 7 * DAY_MS - 1 })).toEqual({ open: false, reason: "snoozed" });
    expect(eligible(after, { now: NOW + 7 * DAY_MS })).toEqual({ open: true });
  });

  it("Got it waits exactly 30 days and does not count as installed", () => {
    const after = prefsAfterExit(DEFAULT_INSTALL_PREFS, "completed", false, NOW);
    expect(after.installed).toBe(false);
    expect(eligible(after, { now: NOW + 30 * DAY_MS - 1 })).toEqual({ open: false, reason: "snoozed" });
    expect(eligible(after, { now: NOW + 30 * DAY_MS })).toEqual({ open: true });
  });

  it("Don't show this again outranks every snooze until tips are turned back on", () => {
    const optedOut = prefsAfterExit(DEFAULT_INSTALL_PREFS, "dismissed", true, NOW);
    expect(eligible(optedOut, { now: NOW + 365 * DAY_MS })).toEqual({ open: false, reason: "opted-out" });
    const done = prefsAfterExit(DEFAULT_INSTALL_PREFS, "completed", true, NOW);
    expect(eligible(done, { now: NOW + 31 * DAY_MS })).toEqual({ open: false, reason: "opted-out" });
    // Reopened from Account and left with the box cleared: tips come back after the snooze.
    const reEnabled = prefsAfterExit(optedOut, "dismissed", false, NOW + DAY_MS);
    expect(reEnabled.optedOut).toBe(false);
    expect(eligible(reEnabled, { now: NOW + 8 * DAY_MS })).toEqual({ open: true });
  });

  it("a reported installation stops automatic presentation", () => {
    const after = prefsAfterExit(DEFAULT_INSTALL_PREFS, "installed", false, NOW);
    expect(after.installed).toBe(true);
    expect(eligible(after, { now: NOW + 400 * DAY_MS })).toEqual({ open: false, reason: "installed" });
  });
});

describe("install guide: browser-local preferences", () => {
  it("stores preferences under a versioned localStorage key and the session guard in sessionStorage", () => {
    const local = createMemoryStorage();
    const session = createMemoryStorage();
    const store = createInstallPrefsStore(local, session);
    store.write({ snoozedUntil: NOW, optedOut: true, installed: false });
    store.markShownThisSession();
    expect(JSON.parse(local.getItem(INSTALL_PREFS_KEY)!)).toEqual({ snoozedUntil: NOW, optedOut: true, installed: false });
    expect(session.getItem(INSTALL_SESSION_KEY)).toBe("1");
    expect(INSTALL_PREFS_KEY).toMatch(/\.v1$/);
    expect(store.read()).toEqual({ snoozedUntil: NOW, optedOut: true, installed: false });
    expect(store.wasShownThisSession()).toBe(true);
  });

  it("keeps working in memory when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    const store = createInstallPrefsStore(blocked, null);
    expect(store.read()).toEqual(DEFAULT_INSTALL_PREFS);
    store.write({ snoozedUntil: NOW, optedOut: false, installed: false });
    store.markShownThisSession();
    expect(store.read().snoozedUntil).toBe(NOW);
    expect(store.wasShownThisSession()).toBe(true);
  });

  it("ignores damaged values instead of failing", () => {
    const local = createMemoryStorage();
    local.setItem(INSTALL_PREFS_KEY, "{not json");
    expect(createInstallPrefsStore(local, null).read()).toEqual(DEFAULT_INSTALL_PREFS);
    local.setItem(INSTALL_PREFS_KEY, JSON.stringify({ snoozedUntil: "soon", optedOut: "yes", password: "x" }));
    expect(createInstallPrefsStore(local, null).read()).toEqual(DEFAULT_INSTALL_PREFS);
  });
});

describe("install guide: walkthrough for each browser", () => {
  it("detects iPhone Safari, other iOS browsers, iPadOS, Android and desktop", () => {
    expect(detectBrowser(IPHONE_SAFARI)).toEqual({ os: "ios", browser: "safari", mobile: true });
    expect(detectBrowser(IPHONE_CHROME)).toEqual({ os: "ios", browser: "chrome", mobile: true });
    expect(detectBrowser(IPHONE_INSTAGRAM)).toEqual({ os: "ios", browser: "in-app", mobile: true });
    expect(detectBrowser(IPAD_DESKTOP_MODE, 5)).toEqual({ os: "ios", browser: "safari", mobile: true });
    expect(detectBrowser(IPAD_DESKTOP_MODE, 0)).toEqual({ os: "other", browser: "safari", mobile: false });
    expect(detectBrowser(PIXEL_CHROME)).toEqual({ os: "android", browser: "chrome", mobile: true });
    expect(detectBrowser(SAMSUNG).browser).toBe("samsung");
    expect(detectBrowser(DESKTOP_CHROME)).toEqual({ os: "other", browser: "chrome", mobile: false });
  });

  it("iPhone Safari: Page Menu, Share, scroll to Add to Home Screen, Open as Web App, Add", () => {
    const slides = guideSlides(detectBrowser(IPHONE_SAFARI));
    expect(slides.map((s) => [s.heading, s.illustration, s.primary])).toEqual([
      ["Keep WhatSubb on your Home Screen", "home", "Show me how"],
      ["Open Safari’s menu", "page-menu", "Next"],
      ["Tap Share", "menu-share", "Next"],
      ["Scroll to Add to Home Screen", "share-sheet", "Next"],
      ["Turn on Open as Web App, then tap Add", "add", "Got it"],
    ]);
    const menu = slides[1].body.join(" ");
    // Compact layout first, the older More label, and Share already in a top or bottom toolbar
    expect(menu).toMatch(/Page Menu button \(…\)/);
    expect(menu).toMatch(/Some versions call it More/);
    expect(menu).toMatch(/Share button already in your toolbar at the top or bottom\? Tap it and skip the next step/);
    expect(slides[3].body.join(" ")).toMatch(/scroll down and tap Add to Home Screen/);
    expect(slides[3].body.join(" ")).toMatch(/tap Edit Actions, and add Add to Home Screen/);
    expect(slides[4].body.join(" ")).toMatch(/If you see Open as Web App, turn it on/);
    expect(slides[4].body.join(" ")).toMatch(/Tap Add/);
    // No step says Share always sits in one place
    expect(slides.flatMap((s) => s.body).join(" ")).not.toMatch(/Safari’s toolbar\. It is|bottom of Safari/);
  });

  it("each illustration describes the same action as its step", () => {
    const expected: Record<string, RegExp> = {
      "page-menu": /Page Menu button \(…\) highlighted/,
      "menu-share": /Share highlighted/,
      "share-sheet": /Add to Home Screen highlighted .*Edit Actions/,
      add: /Open as Web App switched on and the Add button highlighted/,
    };
    for (const slide of guideSlides(detectBrowser(IPHONE_SAFARI)).slice(1)) {
      expect(slide.art).toMatch(expected[slide.illustration]);
    }
    const chrome: Record<string, RegExp> = {
      menu: /menu button \(⋮\) highlighted/,
      "menu-install": /Install and create shortcut highlighted/,
      confirm: /Install highlighted .*above Create shortcut/,
    };
    for (const slide of guideSlides(detectBrowser(PIXEL_CHROME)).slice(1)) {
      expect(slide.art).toMatch(chrome[slide.illustration]);
    }
  });

  it("in-app browsers on iOS explain how to open the page in Safari", () => {
    const slides = guideSlides(detectBrowser(IPHONE_INSTAGRAM));
    expect(slides[1].heading).toBe("Open this page in Safari");
  });

  it("Android Chrome: ⋮, Install and create shortcut, then Install, with the older labels", () => {
    const slides = guideSlides(detectBrowser(PIXEL_CHROME));
    expect(slides.map((s) => [s.heading, s.illustration])).toEqual([
      ["Keep WhatSubb on your Home Screen", "home"],
      ["Open Chrome’s menu", "menu"],
      ["Tap Install and create shortcut", "menu-install"],
      ["Choose Install", "confirm"],
    ]);
    expect(slides[1].body.join(" ")).toMatch(/menu button \(⋮\)/);
    expect(slides[2].body.join(" ")).toMatch(/Older versions of Chrome say Install app, or Add to Home screen, instead/);
    // Installing the web app is not the same as a shortcut
    expect(slides[3].body.join(" ")).toMatch(/Tap Install\. WhatSubb then opens in its own window/);
    expect(slides[3].body.join(" ")).toMatch(/Create shortcut only adds a link that opens the page in Chrome/);
  });

  it("other Android browsers keep their own fallback steps", () => {
    const samsung = guideSlides(detectBrowser(SAMSUNG));
    expect(samsung[2].body.join(" ")).toMatch(/Add page to, then Home screen/);
    expect(samsung.flatMap((s) => s.body).join(" ")).toMatch(/bookmark shortcut/);
  });
});
