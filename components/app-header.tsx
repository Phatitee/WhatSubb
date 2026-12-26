"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import Link from "next/link";
import {
  CalendarBlankIcon,
  CaretDownIcon,
  GearSixIcon,
  HouseSimpleIcon,
  DownloadSimpleIcon,
  ListBulletsIcon,
  NewspaperIcon,
  PlusIcon,
  SignOutIcon,
  UserCircleIcon,
  type Icon,
} from "@phosphor-icons/react";
import type { AccountProfile } from "../lib/tracker-api";
import { scheduleCatalog } from "../lib/i18n/messages/schedule";
import { useCatalog, useMessages } from "../lib/i18n/react";
import { userInitials } from "../lib/user-initials";
import { prefersReducedMotion } from "./loading-ui";
import { useAddFlow } from "./add-flow-context";
import { useInstallGuide } from "./install-guide";
import { PulseBrand } from "./pulse-brand";
import { NotificationBell } from "./review-center";

export type AppNavTab = "schedule" | "bills" | "feed" | "account";

const NAV_ITEMS: { key: AppNavTab; href: string; icon: Icon }[] = [
  { key: "schedule", href: "/app/", icon: HouseSimpleIcon },
  { key: "bills", href: "/app/bills/", icon: ListBulletsIcon },
  { key: "feed", href: "/app/feed/", icon: NewspaperIcon },
  { key: "account", href: "/app/account/", icon: UserCircleIcon },
];

/** Mobile dock: two tabs, the center add button, then two tabs. */
const MOBILE_SPLIT = 2;

type IndicatorRect = {
  x: number;
  y: number;
  width: number;
  height: number;
  ready: boolean;
  animate: boolean;
};

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function useSlidingNavIndicator(activeNav: AppNavTab, visible = true) {
  const containerRef = useRef<HTMLElement>(null);
  const itemRefs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const activeNavRef = useRef<AppNavTab>(activeNav);
  const prevNavRef = useRef<AppNavTab>(activeNav);
  const hasMeasuredRef = useRef(false);
  activeNavRef.current = activeNav;

  const [indicator, setIndicator] = useState<IndicatorRect>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    ready: false,
    animate: false,
  });

  const measureKey = useCallback((key: AppNavTab) => {
    const container = containerRef.current;
    const el = itemRefs.current[key];
    if (!container || !el) return null;
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    if (cRect.width === 0 || eRect.width === 0 || eRect.height === 0) return null;
    // Subtract clientLeft/clientTop so coordinates match the padding-box origin of
    // position: absolute; left: 0; top: 0 (avoids the 1px border offset).
    return {
      x: eRect.left - cRect.left - container.clientLeft,
      y: eRect.top - cRect.top - container.clientTop,
      width: eRect.width,
      height: eRect.height,
    };
  }, []);

  // Update indicator when activeNav changes. Animate ONLY when transitioning between
  // tabs after initial mount (never on direct URL load, resize, or font swap).
  useIsomorphicLayoutEffect(() => {
    if (!visible) return;
    const target = measureKey(activeNav);
    const navChanged = prevNavRef.current !== activeNav;
    prevNavRef.current = activeNav;
    if (!target) return;
    const shouldAnimate =
      hasMeasuredRef.current && navChanged && !prefersReducedMotion();
    hasMeasuredRef.current = true;
    setIndicator({
      ...target,
      ready: true,
      animate: shouldAnimate,
    });
  }, [activeNav, visible, measureKey]);

  // Keep indicator pixel-aligned across resize, responsive breakpoint changes,
  // 200% text scaling, and webfont swap — always snapping without a spurious slide.
  useEffect(() => {
    if (!visible) return;
    const syncWithoutAnimation = () => {
      const target = measureKey(activeNavRef.current);
      if (!target) return;
      hasMeasuredRef.current = true;
      setIndicator((prev) => {
        if (
          prev.ready &&
          Math.abs(prev.x - target.x) < 0.25 &&
          Math.abs(prev.y - target.y) < 0.25 &&
          Math.abs(prev.width - target.width) < 0.25 &&
          Math.abs(prev.height - target.height) < 0.25
        ) {
          return prev;
        }
        return { ...target, ready: true, animate: false };
      });
    };

    window.addEventListener("resize", syncWithoutAnimation);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(syncWithoutAnimation);
      if (containerRef.current) observer.observe(containerRef.current);
      for (const el of Object.values(itemRefs.current)) {
        if (el) observer.observe(el);
      }
    }

    let fontsCancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!fontsCancelled) syncWithoutAnimation();
      });
    }

    return () => {
      fontsCancelled = true;
      window.removeEventListener("resize", syncWithoutAnimation);
      observer?.disconnect();
    };
  }, [visible, measureKey]);

  return { containerRef, itemRefs, indicator };
}

export function AppHeader({
  account,
  onLogout,
  busy,
  activeNav = "schedule",
  onAdd,
  addButton,
  addDisabled,
  authError,
}: {
  account: AccountProfile | null;
  onLogout: () => void;
  busy?: boolean;
  activeNav?: AppNavTab;
  onAdd?: (trigger: HTMLButtonElement) => void;
  addButton?: Ref<HTMLButtonElement>;
  addDisabled?: boolean;
  authError?: boolean;
}) {
  const common = useMessages();
  const t = useCatalog(scheduleCatalog).header;
  const navLabel = (key: AppNavTab) => common.nav[key];
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const showNav = !authError;
  const addFlow = useAddFlow();
  const install = useInstallGuide();
  const addEnabled = Boolean(account) && !addDisabled;
  const openAdd = (trigger: HTMLButtonElement) => {
    if (!account || addDisabled) return;
    if (addFlow) addFlow.openChooser(trigger);
    else onAdd?.(trigger);
  };
  const desktopNav = useSlidingNavIndicator(activeNav, showNav);
  const mobileNav = useSlidingNavIndicator(activeNav, showNav);

  // Close profile menu whenever route changes
  useEffect(() => {
    setOpen(false);
  }, [activeNav]);

  useEffect(() => {
    if (!open) return;
    function handleClick(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  function renderMobileTab(item: (typeof NAV_ITEMS)[number]) {
    const TabIcon = item.icon;
    const current = activeNav === item.key;
    return (
      <Link
        key={item.key}
        ref={(el) => {
          mobileNav.itemRefs.current[item.key] = el;
        }}
        href={item.href}
        className="pulse-mobile-tab"
        aria-current={current ? "page" : undefined}
      >
        <TabIcon size={24} weight={current ? "fill" : "regular"} aria-hidden="true" />
        <span className="pulse-mobile-tab-label">{navLabel(item.key)}</span>
      </Link>
    );
  }

  return (
    <>
      <header className="pulse-header">
        <a className="skip-link" href="#main">
          {activeNav === "feed" ? t.skipToFeed : t.skipToBills}
        </a>
        <div className="pulse-header-inner">
          <PulseBrand href="/app/" label={t.homeLabel} />

          {showNav ? (
            <nav
              ref={desktopNav.containerRef}
              className="pulse-desktop-tabs"
              aria-label={t.primaryNav}
              data-indicator-active={desktopNav.indicator.ready || undefined}
            >
              <span
                className="pulse-nav-indicator"
                aria-hidden="true"
                data-ready={desktopNav.indicator.ready || undefined}
                data-animate={desktopNav.indicator.animate || undefined}
                style={{
                  transform: `translate3d(${desktopNav.indicator.x}px, ${desktopNav.indicator.y}px, 0)`,
                  width: `${desktopNav.indicator.width}px`,
                  height: `${desktopNav.indicator.height}px`,
                }}
              />
              {NAV_ITEMS.map((item) => (
                <Link
                  key={item.key}
                  ref={(el) => {
                    desktopNav.itemRefs.current[item.key] = el;
                  }}
                  href={item.href}
                  className="pulse-tab"
                  aria-current={activeNav === item.key ? "page" : undefined}
                >
                  {navLabel(item.key)}
                </Link>
              ))}
            </nav>
          ) : (
            <div />
          )}

          <div className="pulse-header-actions">
            {showNav && (
              <button
                type="button"
                className="pulse-add-cta"
                ref={addButton}
                disabled={Boolean(account && addDisabled)}
                aria-disabled={!account || Boolean(addDisabled) || undefined}
                aria-haspopup="dialog"
                onClick={(event) => openAdd(event.currentTarget)}
              >
                <PlusIcon size={18} weight="bold" aria-hidden="true" />
                <span className="pulse-add-label">{common.nav.addBill}</span>
              </button>
            )}

            {account ? (
              <div className="pulse-account-menu" ref={menuRef}>
                <button
                  ref={triggerRef}
                  type="button"
                  className="pulse-account-trigger"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={() => setOpen((value) => !value)}
                >
                  <span className="pulse-avatar" aria-hidden="true">
                    {userInitials(account.name)}
                  </span>
                  <span className="pulse-account-name">{account.name}</span>
                  <CaretDownIcon
                    size={13}
                    aria-hidden="true"
                    className={open ? "pulse-caret-open" : undefined}
                  />
                </button>
                {open && (
                  <div className="pulse-account-dropdown" role="menu">
                    <div className="pulse-account-meta">
                      <strong>{account.name}</strong>
                      <span>{account.email}</span>
                    </div>
                    <Link
                      href="/app/bills/"
                      role="menuitem"
                      className="pulse-account-item"
                      onClick={() => setOpen(false)}
                    >
                      <ListBulletsIcon size={17} aria-hidden="true" />
                      {t.allBills}
                    </Link>
                    <Link
                      href="/app/calendar/"
                      role="menuitem"
                      className="pulse-account-item"
                      onClick={() => setOpen(false)}
                    >
                      <CalendarBlankIcon size={17} aria-hidden="true" />
                      {t.fullCalendar}
                    </Link>
                    <Link
                      href="/app/account/"
                      role="menuitem"
                      className="pulse-account-item"
                      onClick={() => setOpen(false)}
                    >
                      <GearSixIcon size={17} aria-hidden="true" />
                      {t.accountAndReminders}
                    </Link>
                    {install?.canPrompt && !install.standalone && (
                      <button
                        type="button"
                        role="menuitem"
                        className="pulse-account-item"
                        onClick={() => {
                          setOpen(false);
                          void install.installNow();
                        }}
                      >
                        <DownloadSimpleIcon size={17} aria-hidden="true" />
                        {t.installWhatSubb}
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="pulse-account-item pulse-account-item-danger"
                      disabled={busy}
                      onClick={() => {
                        setOpen(false);
                        onLogout();
                      }}
                    >
                      <SignOutIcon size={17} aria-hidden="true" />
                      {common.nav.signOut}
                    </button>
                  </div>
                )}
              </div>
            ) : authError ? (
              <a className="pulse-btn pulse-btn-sm pulse-btn-surface" href="/login/">
                {common.nav.signIn}
              </a>
            ) : null}

            {account && showNav && <NotificationBell />}
          </div>
        </div>
      </header>

      {showNav && (
        <div className="pulse-mobile-nav-wrap">
          <nav
            ref={mobileNav.containerRef}
            className="pulse-mobile-nav"
            aria-label={t.mobileNav}
            data-indicator-active={mobileNav.indicator.ready || undefined}
          >
            <span
              className="pulse-nav-indicator"
              aria-hidden="true"
              data-ready={mobileNav.indicator.ready || undefined}
              data-animate={mobileNav.indicator.animate || undefined}
              style={{
                transform: `translate3d(${mobileNav.indicator.x}px, ${mobileNav.indicator.y}px, 0)`,
                width: `${mobileNav.indicator.width}px`,
                height: `${mobileNav.indicator.height}px`,
              }}
            />
            {NAV_ITEMS.slice(0, MOBILE_SPLIT).map(renderMobileTab)}
            <div className="pulse-dock-add-wrap">
              <button
                type="button"
                className="pulse-dock-add"
                aria-label={common.nav.addBill}
                aria-haspopup="dialog"
                aria-disabled={!addEnabled || undefined}
                data-open={(addFlow?.isOpen && addFlow.step === "choose") || undefined}
                onClick={(event) => openAdd(event.currentTarget)}
              >
                <PlusIcon size={26} weight="bold" aria-hidden="true" />
              </button>
            </div>
            {NAV_ITEMS.slice(MOBILE_SPLIT).map(renderMobileTab)}
          </nav>
        </div>
      )}
    </>
  );
}
