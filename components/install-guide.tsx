"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  CaretDownIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckCircleIcon,
  CompassIcon,
  CopyIcon,
  DeviceMobileIcon,
  DotsThreeIcon,
  DotsThreeVerticalIcon,
  ExportIcon,
  LinkIcon,
  ListIcon,
  PlusSquareIcon,
  XIcon,
} from "@phosphor-icons/react";
import {
  AUTO_OPEN_DELAY_MS,
  AUTO_OPEN_RETRY_MS,
  autoOpenDecision,
  createInstallPrefsStore,
  detectBrowser,
  guideSlides,
  prefsAfterExit,
  type BrowserInfo,
  type GuideExit,
  type GuideIllustration,
  type InstallPrefs,
  type InstallPrefsStore,
} from "../lib/install-guide";
import {
  canPromptInstall,
  isStandaloneDisplay,
  promptInstall,
  subscribeInstallPrompt,
  wasInstalledThisVisit,
} from "../lib/install-prompt";
import { prefersReducedMotion } from "./loading-ui";
import { lockPageScroll } from "./scroll-lock";

type InstallGuideContextValue = {
  /** Opens the guide from an explicit action, whatever the snooze or opt-out. */
  openGuide: (opener?: HTMLElement | null) => void;
  /** The browser offered its own install prompt, ready for a tap. */
  canPrompt: boolean;
  /** WhatSubb runs from the Home Screen or as an installed app window. */
  standalone: boolean;
  prefs: InstallPrefs;
  /** Turns automatic tips back on, or off. */
  setAutoTips: (enabled: boolean) => void;
  /** Shows the browser's install prompt. Call only from a user action. */
  installNow: () => Promise<void>;
};

const InstallGuideContext = createContext<InstallGuideContextValue | null>(null);

export function useInstallGuide() {
  return useContext(InstallGuideContext);
}

function browserStores(): InstallPrefsStore {
  let local: Storage | null = null;
  let session: Storage | null = null;
  try {
    local = window.localStorage;
  } catch {
    local = null;
  }
  try {
    session = window.sessionStorage;
  } catch {
    session = null;
  }
  return createInstallPrefsStore(local, session);
}

function usePromptAvailable(): boolean {
  return useSyncExternalStore(subscribeInstallPrompt, canPromptInstall, () => false);
}

function useInstalledThisVisit(): boolean {
  return useSyncExternalStore(subscribeInstallPrompt, wasInstalledThisVisit, () => false);
}

type GuideSession = { source: "auto" | "manual"; opener: HTMLElement | null };

/**
 * Offers the Home Screen guide on phones once the signed-in app is ready and idle, and lets
 * Account reopen it at any time. It never opens on top of another flow.
 */
export function InstallGuideProvider({
  enabled,
  pathname,
  isBusy,
  children,
}: {
  /** The signed-in app is ready. */
  enabled: boolean;
  pathname: string | null;
  /** Another flow, form, upload, review or one-time action is active. */
  isBusy: () => boolean;
  children: ReactNode;
}) {
  const storeRef = useRef<InstallPrefsStore | null>(null);
  const [prefs, setPrefs] = useState<InstallPrefs>({ snoozedUntil: null, optedOut: false, installed: false });
  const [standalone, setStandalone] = useState(false);
  const [info, setInfo] = useState<BrowserInfo | null>(null);
  const [session, setSession] = useState<GuideSession | null>(null);
  const canPrompt = usePromptAvailable();
  const installed = useInstalledThisVisit();
  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  const store = useCallback(() => {
    if (!storeRef.current) storeRef.current = browserStores();
    return storeRef.current;
  }, []);

  useEffect(() => {
    setPrefs(store().read());
    setStandalone(isStandaloneDisplay());
    setInfo(detectBrowser(window.navigator.userAgent, window.navigator.maxTouchPoints || 0));
    let media: MediaQueryList | null = null;
    try {
      media = window.matchMedia("(display-mode: standalone)");
    } catch {
      media = null;
    }
    const onChange = () => setStandalone(isStandaloneDisplay());
    media?.addEventListener?.("change", onChange);
    return () => media?.removeEventListener?.("change", onChange);
  }, [store]);

  // A supported browser reported an installation: stop offering the guide.
  useEffect(() => {
    if (!installed) return;
    const next = { ...store().read(), installed: true };
    store().write(next);
    setPrefs(next);
  }, [installed, store]);

  // Automatic presentation: wait after the app is ready, recheck right before opening, and wait
  // while anything else is going on. Navigation or unmount cancels a pending timer.
  useEffect(() => {
    if (!enabled || !info || session) return;
    const eligible = () =>
      autoOpenDecision({
        prefs: store().read(),
        now: Date.now(),
        shownThisSession: store().wasShownThisSession(),
        standalone: isStandaloneDisplay(),
        mobile: info.mobile,
      }).open;
    if (!eligible()) return;
    let timer = 0;
    const attempt = () => {
      if (!eligible()) return;
      if (document.visibilityState !== "visible" || isBusyRef.current()) {
        timer = window.setTimeout(attempt, AUTO_OPEN_RETRY_MS);
        return;
      }
      store().markShownThisSession();
      setSession({ source: "auto", opener: null });
    };
    timer = window.setTimeout(attempt, AUTO_OPEN_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, info, pathname, session, store]);

  const openGuide = useCallback((opener?: HTMLElement | null) => {
    setSession({ source: "manual", opener: opener ?? null });
  }, []);

  const setAutoTips = useCallback(
    (on: boolean) => {
      const next = { ...store().read(), optedOut: !on, snoozedUntil: on ? null : store().read().snoozedUntil };
      store().write(next);
      setPrefs(next);
    },
    [store],
  );

  const installNow = useCallback(async () => {
    const outcome = await promptInstall();
    if (outcome === "dismissed") {
      const next = prefsAfterExit(store().read(), "dismissed", store().read().optedOut, Date.now());
      store().write(next);
      setPrefs(next);
    } else if (outcome === "accepted") {
      const next = { ...store().read(), installed: true };
      store().write(next);
      setPrefs(next);
    }
  }, [store]);

  const finish = useCallback(
    (exit: GuideExit, dontShowAgain: boolean) => {
      const opener = session?.opener ?? null;
      const next = prefsAfterExit(store().read(), exit, dontShowAgain, Date.now());
      store().write(next);
      setPrefs(next);
      setSession(null);
      window.requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus();
      });
    },
    [session, store],
  );

  const value = useMemo<InstallGuideContextValue>(
    () => ({ openGuide, canPrompt, standalone, prefs, setAutoTips, installNow }),
    [openGuide, canPrompt, standalone, prefs, setAutoTips, installNow],
  );

  return (
    <InstallGuideContext.Provider value={value}>
      {children}
      {session && info && (
        <InstallGuideDialog
          info={info}
          canPrompt={canPrompt}
          standalone={standalone}
          installed={installed || prefs.installed}
          initialDontShow={prefs.optedOut}
          onExit={finish}
        />
      )}
    </InstallGuideContext.Provider>
  );
}

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export function InstallGuideDialog({
  info,
  canPrompt,
  standalone,
  installed,
  initialDontShow,
  onExit,
}: {
  info: BrowserInfo;
  canPrompt: boolean;
  standalone: boolean;
  installed: boolean;
  initialDontShow: boolean;
  onExit: (exit: GuideExit, dontShowAgain: boolean) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [index, setIndex] = useState(0);
  const [dontShow, setDontShow] = useState(initialDontShow);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [prompting, setPrompting] = useState(false);
  const [promptResult, setPromptResult] = useState<"" | "dismissed">("");
  const exitedRef = useRef(false);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const headingId = useId();
  const statusId = useId();
  const slides = useMemo(() => guideSlides(info), [info]);
  const total = slides.length;
  const slide = slides[Math.min(index, total - 1)];
  const showStatusOnly = standalone || installed;

  useIsomorphicLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
    const unlock = lockPageScroll();
    return () => {
      unlock();
      if (dialog?.open) dialog.close();
    };
  }, []);

  const exit = useCallback(
    (kind: GuideExit) => {
      if (exitedRef.current) return;
      exitedRef.current = true;
      onExit(kind, dontShow);
    },
    [dontShow, onExit],
  );

  const go = useCallback(
    (next: number) => {
      if (next < 0 || next >= total || next === index) return;
      setDirection(next > index ? 1 : -1);
      setIndex(next);
    },
    [index, total],
  );

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [index, showStatusOnly]);

  async function install() {
    if (prompting) return;
    setPrompting(true);
    const outcome = await promptInstall();
    setPrompting(false);
    if (outcome === "accepted") {
      exit("installed");
    } else if (outcome === "dismissed") {
      setPromptResult("dismissed");
      exit("dismissed");
    } else {
      // The browser withdrew its prompt; the manual steps still work.
      go(1);
    }
  }

  function primary() {
    if (index === total - 1) exit("completed");
    else go(index + 1);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (showStatusOnly) return;
    const target = event.target as HTMLElement;
    if (target.tagName === "INPUT" || target.tagName === "SELECT") return;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      go(index + 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(index - 1);
    }
  }

  const reduced = typeof window !== "undefined" && prefersReducedMotion();

  return (
    <dialog
      ref={dialogRef}
      className="pulse-install"
      aria-label="Home Screen guide"
      aria-describedby={statusId}
      data-reduced-motion={reduced || undefined}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        exit(showStatusOnly ? "completed" : "dismissed");
      }}
      onClose={() => exit("dismissed")}
      onClick={(event) => {
        if (event.target === event.currentTarget) exit(showStatusOnly ? "completed" : "dismissed");
      }}
    >
      <div
        className="pulse-install-panel"
        onPointerDown={(event) => {
          swipeStart.current = { x: event.clientX, y: event.clientY };
        }}
        onPointerUp={(event) => {
          const start = swipeStart.current;
          swipeStart.current = null;
          if (!start || showStatusOnly) return;
          const dx = event.clientX - start.x;
          const dy = event.clientY - start.y;
          if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
          go(dx < 0 ? index + 1 : index - 1);
        }}
      >
        <div className="pulse-install-top">
          <p id={statusId} className="pulse-install-step" aria-live="polite">
            {showStatusOnly ? "Installed" : `Step ${index + 1} of ${total}`}
          </p>
          <button
            type="button"
            className="pulse-install-close"
            aria-label="Close"
            onClick={() => exit(showStatusOnly ? "completed" : "dismissed")}
          >
            <XIcon size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>

        {showStatusOnly ? (
          <div className="pulse-install-slide">
            <div className="pulse-install-art" role="img" aria-label="WhatSubb icon on a Home Screen">
              <HomeScreenArt />
            </div>
            <h2 id={headingId} ref={headingRef} tabIndex={-1} className="pulse-install-heading">
              {standalone ? "You’re using WhatSubb from your Home Screen" : "WhatSubb is installed"}
            </h2>
            <p className="pulse-install-text">
              {standalone
                ? "This window opened from the WhatSubb icon, so there is nothing more to set up."
                : "Open it from the new WhatSubb icon on your Home Screen or in your apps."}
            </p>
          </div>
        ) : (
          <div
            key={slide.id}
            className="pulse-install-slide"
            data-direction={direction > 0 ? "next" : "back"}
          >
            <div className="pulse-install-art" role="img" aria-label={slide.art} data-illustration={slide.illustration}>
              <GuideArt kind={slide.illustration} info={info} />
            </div>
            <h2 id={headingId} ref={headingRef} tabIndex={-1} className="pulse-install-heading">
              {slide.heading}
            </h2>
            {slide.body.map((line) => (
              <p key={line} className="pulse-install-text">
                {line}
              </p>
            ))}
            {index === 0 && (
              <p className="pulse-install-note">
                This shows where to tap. Your browser’s own menus finish the setup.
              </p>
            )}
            {promptResult === "dismissed" && (
              <p role="status" className="pulse-install-note">The install was cancelled.</p>
            )}
          </div>
        )}

        <div className="pulse-install-footer">
          {!showStatusOnly && (
            <div className="pulse-install-dots" aria-hidden="true">
              {slides.map((s, i) => (
                <span key={s.id} data-active={i === index || undefined} />
              ))}
            </div>
          )}
          <label className="pulse-install-optout">
            <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} />
            <span>Don’t show this again</span>
          </label>
          <div className="pulse-install-actions">
            {showStatusOnly ? (
              <button type="button" className="pulse-btn pulse-btn-accent pulse-install-primary" onClick={() => exit("completed")}>
                Done
              </button>
            ) : (
              <>
                {index === 0 ? (
                  <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => exit("dismissed")}>
                    Maybe later
                  </button>
                ) : (
                  <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => go(index - 1)}>
                    <CaretLeftIcon size={16} weight="bold" aria-hidden="true" /> Back
                  </button>
                )}
                {index === 0 && canPrompt ? (
                  <>
                    <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => go(1)}>
                      Show me how
                    </button>
                    <button
                      type="button"
                      className="pulse-btn pulse-btn-accent pulse-install-primary"
                      disabled={prompting}
                      onClick={() => void install()}
                    >
                      Install WhatSubb
                    </button>
                  </>
                ) : (
                  <button type="button" className="pulse-btn pulse-btn-accent pulse-install-primary" onClick={primary}>
                    {slide.primary}
                    {index < total - 1 && <CaretRightIcon size={16} weight="bold" aria-hidden="true" />}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}

function AppIcon({ size = 44 }: { size?: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/apple-touch-icon.png" alt="" width={size} height={size} className="pulse-install-appicon" />
  );
}

function Tap() {
  return <span className="pulse-install-tap" aria-hidden="true" />;
}

function HomeScreenArt() {
  return (
    <div className="pulse-art-phone">
      <div className="pulse-art-grid">
        {Array.from({ length: 7 }, (_, i) => (
          <span key={i} className="pulse-art-app" />
        ))}
        <span className="pulse-art-app pulse-art-app-whatsubb pulse-art-hl">
          <AppIcon />
          <small>WhatSubb</small>
          <Tap />
        </span>
      </div>
    </div>
  );
}

/** Stand-in lines for menu entries that the step does not use. */
function Filler({ width = "62%" }: { width?: string }) {
  return (
    <div className="pulse-art-row pulse-art-row-muted pulse-art-row-filler" aria-hidden="true">
      <span className="pulse-art-filler" style={{ width }} />
    </div>
  );
}

function GuideArt({ kind, info }: { kind: GuideIllustration; info: BrowserInfo }) {
  if (kind === "home") return <HomeScreenArt />;
  if (kind === "page-menu") {
    // Safari's compact layout: the Page Menu sits beside the address bar. Where the tab bar is
    // at the top or bottom, Share is already in the toolbar.
    return (
      <div className="pulse-art-phone pulse-art-phone-bottom">
        <div className="pulse-art-page" />
        <div className="pulse-art-addressbar pulse-art-addressbar-compact">
          <span className="pulse-art-url">whatsubb</span>
          <span className="pulse-art-hl" data-art-target="page-menu">
            <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
            <Tap />
          </span>
        </div>
        <p className="pulse-art-caption">
          Or tap <ExportIcon size={14} weight="bold" aria-hidden="true" /> in your toolbar
        </p>
      </div>
    );
  }
  if (kind === "menu-share") {
    return (
      <div className="pulse-art-phone pulse-art-phone-bottom">
        <div className="pulse-art-menu">
          <Filler width="55%" />
          <div className="pulse-art-row pulse-art-hl" data-art-target="share">
            <ExportIcon size={16} weight="bold" aria-hidden="true" /> Share
            <Tap />
          </div>
          <Filler width="70%" />
          <Filler width="48%" />
        </div>
        <div className="pulse-art-addressbar pulse-art-addressbar-compact">
          <span className="pulse-art-url">whatsubb</span>
          <DotsThreeIcon size={20} weight="bold" aria-hidden="true" />
        </div>
      </div>
    );
  }
  if (kind === "share") {
    // Chrome, Edge and Firefox on iPhone keep Share in the address bar.
    return (
      <div className="pulse-art-phone">
        <div className="pulse-art-addressbar">
          <span className="pulse-art-url">whatsubb</span>
          <span className="pulse-art-hl" data-art-target="share">
            <ExportIcon size={20} weight="bold" aria-hidden="true" />
            <Tap />
          </span>
        </div>
        <div className="pulse-art-page" />
      </div>
    );
  }
  if (kind === "share-sheet") {
    return (
      <div className="pulse-art-phone pulse-art-phone-bottom">
        <div className="pulse-art-sheet">
          <div className="pulse-art-row">
            <CopyIcon size={16} aria-hidden="true" /> Copy
          </div>
          <Filler width="60%" />
          <div className="pulse-art-row pulse-art-hl" data-art-target="add-to-home">
            <PlusSquareIcon size={16} weight="bold" aria-hidden="true" /> Add to Home Screen
            <Tap />
          </div>
          <div className="pulse-art-row pulse-art-row-muted">Edit Actions…</div>
        </div>
        <p className="pulse-art-caption">
          <CaretDownIcon size={14} weight="bold" aria-hidden="true" /> Scroll down
        </p>
      </div>
    );
  }
  if (kind === "add") {
    return (
      <div className="pulse-art-phone">
        <div className="pulse-art-navbar">
          <span>Cancel</span>
          <strong>Add to Home Screen</strong>
          <span className="pulse-art-hl pulse-art-link" data-art-target="add">
            <span className="pulse-art-step" aria-hidden="true">2</span>
            Add
            <Tap />
          </span>
        </div>
        <div className="pulse-art-row">
          <AppIcon size={32} /> WhatSubb
        </div>
        <div className="pulse-art-row pulse-art-hl" data-art-target="web-app">
          <span className="pulse-art-step" aria-hidden="true">1</span>
          Open as Web App <span className="pulse-art-switch" data-on="true" aria-hidden="true" />
        </div>
      </div>
    );
  }
  if (kind === "menu") {
    return (
      <div className="pulse-art-phone">
        <div className="pulse-art-addressbar">
          <span className="pulse-art-url">whatsubb</span>
          <span className="pulse-art-hl" data-art-target="menu">
            {info.browser === "samsung" ? (
              <ListIcon size={20} weight="bold" aria-hidden="true" />
            ) : (
              <DotsThreeVerticalIcon size={20} weight="bold" aria-hidden="true" />
            )}
            <Tap />
          </span>
        </div>
        <div className="pulse-art-page" />
      </div>
    );
  }
  if (kind === "menu-install") {
    if (info.os === "android" && info.browser === "chrome") {
      return (
        <div className="pulse-art-phone">
          <div className="pulse-art-menu">
            <Filler width="45%" />
            <Filler width="58%" />
            <div className="pulse-art-row pulse-art-hl" data-art-target="install-and-shortcut">
              <DeviceMobileIcon size={16} weight="bold" aria-hidden="true" /> Install and create shortcut
              <Tap />
            </div>
            <Filler width="50%" />
          </div>
          <p className="pulse-art-caption">Older versions: Install app, or Add to Home screen</p>
        </div>
      );
    }
    const label =
      info.browser === "samsung"
        ? "Add page to"
        : info.os === "other"
          ? info.browser === "safari"
            ? "Add to Dock…"
            : "Install WhatSubb…"
          : "Install app";
    return (
      <div className="pulse-art-phone">
        <div className="pulse-art-menu">
          <Filler width="45%" />
          <Filler width="58%" />
          <div className="pulse-art-row pulse-art-hl" data-art-target="install">
            {label}
            <Tap />
          </div>
          {info.os === "android" && info.browser !== "samsung" && (
            <div className="pulse-art-row pulse-art-row-muted">Add to Home screen</div>
          )}
        </div>
      </div>
    );
  }
  if (kind === "confirm") {
    const chrome = info.os === "android" && info.browser === "chrome";
    return (
      <div className="pulse-art-phone">
        <div className="pulse-art-box">
          <div className="pulse-art-row">
            <AppIcon size={28} /> WhatSubb
          </div>
          {chrome ? (
            <div className="pulse-art-choices">
              <span className="pulse-art-hl pulse-art-choice" data-art-target="install">
                <DeviceMobileIcon size={16} weight="bold" aria-hidden="true" /> Install
                <Tap />
              </span>
              <span className="pulse-art-choice pulse-art-row-muted">
                <LinkIcon size={16} aria-hidden="true" /> Create shortcut
              </span>
            </div>
          ) : (
            <div className="pulse-art-buttons">
              <span>Cancel</span>
              <span className="pulse-art-hl pulse-art-link" data-art-target="install">
                Install
                <Tap />
              </span>
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="pulse-art-phone">
      <div className="pulse-art-menu">
        <div className="pulse-art-row">Copy link</div>
        <div className="pulse-art-row pulse-art-hl" data-art-target="open-safari">
          <CompassIcon size={16} aria-hidden="true" /> Open in Safari
          <Tap />
        </div>
      </div>
    </div>
  );
}

/** Account entry for reopening the guide and turning automatic tips back on. */
export function InstallWhatSubbCard() {
  const guide = useInstallGuide();
  if (!guide) return null;
  const { standalone, prefs, canPrompt } = guide;
  return (
    <section className="pulse-card" id="install-whatsubb" aria-labelledby="install-heading">
      <h2 id="install-heading" className="pulse-section-title">
        <CheckCircleIcon size={18} aria-hidden="true" /> Install WhatSubb
      </h2>
      <p className="pulse-section-sub">
        {standalone
          ? "You’re using WhatSubb from your Home Screen."
          : prefs.installed
            ? "This browser reported that WhatSubb was installed. Open it from its icon."
            : "Keep WhatSubb on your Home Screen to open your bills in one tap."}
      </p>
      <div className="pulse-attach-actions" style={{ justifyContent: "flex-start", marginTop: 10 }}>
        <button
          type="button"
          className="pulse-btn pulse-btn-sm pulse-btn-dark"
          aria-haspopup="dialog"
          onClick={(event) => guide.openGuide(event.currentTarget)}
        >
          {standalone ? "Installation status" : "Show me how"}
        </button>
        {canPrompt && !standalone && (
          <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => void guide.installNow()}>
            Install now
          </button>
        )}
      </div>
      <div className="pulse-switch-row" style={{ marginTop: 12 }}>
        <div className="pulse-switch-info">
          <strong>Install tips on phones</strong>
          <small>Show the Home Screen guide by itself in this browser, at most once per visit.</small>
        </div>
        <label className="pulse-toggle">
          <input
            type="checkbox"
            aria-label="Show install tips automatically"
            checked={!prefs.optedOut}
            onChange={(e) => guide.setAutoTips(e.target.checked)}
          />
          <span className="pulse-toggle-track" aria-hidden="true" />
        </label>
      </div>
    </section>
  );
}
