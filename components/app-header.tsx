"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEventHandler,
  type Ref,
} from "react";
import {
  CalendarBlankIcon,
  CaretDownIcon,
  GearSixIcon,
  ListBulletsIcon,
  PlusIcon,
  SignOutIcon,
} from "@phosphor-icons/react";
import {
  readPrevNavTab,
  readRouteScroll,
  saveRouteScroll,
  writePrevNavTab,
} from "../lib/session-cache";
import type { AccountProfile } from "../lib/tracker-api";
import { prefersReducedMotion } from "./loading-ui";
import { PulseBrand } from "./pulse-brand";

export type AppNavTab = "schedule" | "bills" | "calendar" | "account";

const NAV_ITEMS: { key: AppNavTab; label: string; href: string }[] = [
  { key: "schedule", label: "Schedule", href: "/app/" },
  { key: "bills", label: "Bills", href: "/app/bills/" },
  { key: "calendar", label: "Calendar", href: "/app/calendar/" },
  { key: "account", label: "Account", href: "/app/account/" },
];

function userInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return (parts[0]?.slice(0, 2) || "WS").toUpperCase();
}

function useSlidingNavIndicator(activeNav: AppNavTab) {
  const containerRef = useRef<HTMLElement>(null);
  const itemRefs = useRef<Record<string, HTMLAnchorElement | null>>({});
  const [indicator, setIndicator] = useState<{
    x: number;
    width: number;
    ready: boolean;
    animate: boolean;
  }>({ x: 0, width: 0, ready: false, animate: false });

  const measureKey = useCallback((key: string) => {
    const container = containerRef.current;
    const el = itemRefs.current[key];
    if (!container || !el) return null;
    const cRect = container.getBoundingClientRect();
    const eRect = el.getBoundingClientRect();
    if (cRect.width === 0 || eRect.width === 0) return null;
    return { x: eRect.left - cRect.left, width: eRect.width };
  }, []);

  useLayoutEffect(() => {
    const target = measureKey(activeNav);
    if (!target) return;
    const prevKey = readPrevNavTab();
    const reduced = prefersReducedMotion();
    if (prevKey && prevKey !== activeNav && !reduced) {
      const from = measureKey(prevKey);
      if (from) {
        setIndicator({ x: from.x, width: from.width, ready: true, animate: false });
        const raf = window.requestAnimationFrame(() => {
          setIndicator({ x: target.x, width: target.width, ready: true, animate: true });
        });
        return () => window.cancelAnimationFrame(raf);
      }
    }
    setIndicator({ x: target.x, width: target.width, ready: true, animate: false });
  }, [activeNav, measureKey]);

  useEffect(() => {
    const onResize = () => {
      const target = measureKey(activeNav);
      if (target) {
        setIndicator({ x: target.x, width: target.width, ready: true, animate: false });
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [activeNav, measureKey]);

  const previewTab = useCallback(
    (nextKey: AppNavTab) => {
      writePrevNavTab(activeNav);
      if (typeof window !== "undefined") {
        saveRouteScroll(window.location.pathname, window.scrollY);
      }
      const target = measureKey(nextKey);
      if (target) {
        setIndicator({
          x: target.x,
          width: target.width,
          ready: true,
          animate: !prefersReducedMotion(),
        });
      }
    },
    [activeNav, measureKey],
  );

  return { containerRef, itemRefs, indicator, previewTab };
}

export function AppHeader({
  account,
  onLogout,
  busy,
  activeNav = "schedule",
  onAdd,
  addButton,
  addDisabled,
}: {
  account: AccountProfile;
  onLogout: () => void;
  busy?: boolean;
  activeNav?: AppNavTab;
  onAdd?: MouseEventHandler<HTMLButtonElement>;
  addButton?: Ref<HTMLButtonElement>;
  addDisabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const desktopNav = useSlidingNavIndicator(activeNav);
  const mobileNav = useSlidingNavIndicator(activeNav);

  useEffect(() => {
    writePrevNavTab(activeNav);
    if (typeof window !== "undefined" && !window.location.hash) {
      const saved = readRouteScroll(window.location.pathname);
      if (saved && saved > 0 && window.scrollY === 0) {
        window.scrollTo({ top: saved, behavior: "instant" as ScrollBehavior });
      }
    }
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

  return (
    <>
      <header className="pulse-header">
        <a className="skip-link" href="#main">
          Skip to bills
        </a>
        <div className="pulse-header-inner">
          <PulseBrand href="/app/" label="WhatSubb home" />

          <nav
            ref={desktopNav.containerRef}
            className="pulse-desktop-tabs"
            aria-label="Primary"
            data-indicator-active={desktopNav.indicator.ready || undefined}
          >
            <span
              className="pulse-nav-indicator"
              aria-hidden="true"
              data-ready={desktopNav.indicator.ready || undefined}
              data-animate={desktopNav.indicator.animate || undefined}
              style={{
                transform: `translateX(${desktopNav.indicator.x}px)`,
                width: `${desktopNav.indicator.width}px`,
              }}
            />
            {NAV_ITEMS.map((item) => (
              <a
                key={item.key}
                ref={(el) => {
                  desktopNav.itemRefs.current[item.key] = el;
                }}
                href={item.href}
                className="pulse-tab"
                aria-current={activeNav === item.key ? "page" : undefined}
                onClick={() => desktopNav.previewTab(item.key)}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div className="pulse-header-actions">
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
                  <a
                    href="/app/bills/"
                    role="menuitem"
                    className="pulse-account-item"
                    onClick={() => setOpen(false)}
                  >
                    <ListBulletsIcon size={17} aria-hidden="true" />
                    All bills
                  </a>
                  <a
                    href="/app/calendar/"
                    role="menuitem"
                    className="pulse-account-item"
                    onClick={() => setOpen(false)}
                  >
                    <CalendarBlankIcon size={17} aria-hidden="true" />
                    Full calendar
                  </a>
                  <a
                    href="/app/account/"
                    role="menuitem"
                    className="pulse-account-item"
                    onClick={() => setOpen(false)}
                  >
                    <GearSixIcon size={17} aria-hidden="true" />
                    Account &amp; reminders
                  </a>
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
                    Sign out
                  </button>
                </div>
              )}
            </div>

            {onAdd && (
              <button
                type="button"
                className="pulse-add-cta"
                ref={addButton}
                disabled={addDisabled}
                onClick={onAdd}
              >
                <PlusIcon size={18} weight="bold" aria-hidden="true" />
                <span className="pulse-add-label">Add bill</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="pulse-mobile-nav-wrap">
        <nav
          ref={mobileNav.containerRef}
          className="pulse-mobile-nav"
          aria-label="Mobile navigation"
          data-indicator-active={mobileNav.indicator.ready || undefined}
        >
          <span
            className="pulse-nav-indicator"
            aria-hidden="true"
            data-ready={mobileNav.indicator.ready || undefined}
            data-animate={mobileNav.indicator.animate || undefined}
            style={{
              transform: `translateX(${mobileNav.indicator.x}px)`,
              width: `${mobileNav.indicator.width}px`,
            }}
          />
          {NAV_ITEMS.map((item) => (
            <a
              key={item.key}
              ref={(el) => {
                mobileNav.itemRefs.current[item.key] = el;
              }}
              href={item.href}
              className="pulse-mobile-tab"
              aria-current={activeNav === item.key ? "page" : undefined}
              onClick={() => mobileNav.previewTab(item.key)}
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>
    </>
  );
}
