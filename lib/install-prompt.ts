/**
 * Captures the browser's install prompt (`beforeinstallprompt`) as early as possible, so a
 * later tap on "Install WhatSubb" can show it. The prompt only ever opens from a user action,
 * and each captured event is used once.
 */

export type InstallChoice = "accepted" | "dismissed" | "unavailable";

type DeferredPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
};

type Listener = () => void;

let deferred: DeferredPrompt | null = null;
let installedThisVisit = false;
let started = false;
const listeners = new Set<Listener>();

function emit() {
  for (const listener of listeners) listener();
}

/** Starts listening once per page. Safe to call many times and on the server. */
export function startInstallPromptCapture(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  // The app layout's inline script may have caught the event before this module loaded.
  const early = (window as Window & { __wsInstallPrompt?: DeferredPrompt | null }).__wsInstallPrompt;
  if (early) deferred = early;
  window.addEventListener("beforeinstallprompt", (event) => {
    // Keep the browser's own mini-infobar from appearing; WhatSubb offers the action itself.
    event.preventDefault();
    deferred = event as DeferredPrompt;
    emit();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installedThisVisit = true;
    emit();
  });
}

export function canPromptInstall(): boolean {
  return deferred !== null;
}

export function wasInstalledThisVisit(): boolean {
  return installedThisVisit;
}

export function subscribeInstallPrompt(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Shows the browser's install prompt. Call only from a click or key press. */
export async function promptInstall(): Promise<InstallChoice> {
  const event = deferred;
  if (!event) return "unavailable";
  // The browser accepts each event once, so drop it before showing it.
  deferred = null;
  emit();
  try {
    await event.prompt();
    const choice = await event.userChoice;
    return choice.outcome;
  } catch {
    return "unavailable";
  }
}

/** True when WhatSubb runs from the Home Screen or as an installed app window. */
export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const iosStandalone = (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  let mediaStandalone = false;
  try {
    mediaStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: window-controls-overlay)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches;
  } catch {
    mediaStandalone = false;
  }
  return iosStandalone || mediaStandalone;
}

if (typeof window !== "undefined") startInstallPromptCapture();
