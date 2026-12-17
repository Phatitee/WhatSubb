"use client";
import { useEffect, useRef, useState, type MouseEventHandler, type Ref } from "react";
import {
  CalendarBlankIcon,
  CaretDownIcon,
  GearSixIcon,
  ListBulletsIcon,
  PlusIcon,
  SignOutIcon,
} from "@phosphor-icons/react";
import type { AccountProfile } from "../lib/tracker-api";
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

          <nav className="pulse-desktop-tabs" aria-label="Primary">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.key}
                href={item.href}
                className="pulse-tab"
                aria-current={activeNav === item.key ? "page" : undefined}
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
        <nav className="pulse-mobile-nav" aria-label="Mobile navigation">
          {NAV_ITEMS.map((item) => (
            <a
              key={item.key}
              href={item.href}
              className="pulse-mobile-tab"
              aria-current={activeNav === item.key ? "page" : undefined}
            >
              {item.label}
            </a>
          ))}
        </nav>
      </div>
    </>
  );
}
