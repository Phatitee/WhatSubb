"use client";
import { useEffect, useRef, useState, type MouseEventHandler, type Ref } from "react";
import {
  CalendarBlankIcon,
  CaretDownIcon,
  GearSixIcon,
  PlusIcon,
  SignOutIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";
import type { AccountProfile } from "../lib/tracker-api";
import { Brand } from "./brand";

export function AppHeader({
  account,
  onLogout,
  busy,
  activeNav = "overview",
  onAdd,
  addButton,
  addDisabled,
}: {
  account: AccountProfile;
  onLogout: () => void;
  busy?: boolean;
  activeNav?: "overview" | "calendar" | "account";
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
    <header className="desk-header">
      <a className="skip-link" href="#main">
        Skip to bills
      </a>
      <div className="desk-wrap desk-header-inner">
        <Brand href="/app/" label="WhatSubb home" />
        <nav className="desk-nav" aria-label="Dashboard">
          <a href="/app/" aria-current={activeNav === "overview" ? "page" : undefined}>Overview</a>
          <a href="/app/calendar/" aria-current={activeNav === "calendar" ? "page" : undefined}>Calendar</a>
          <a href="/app/#bill-list">Your bills</a>
          <a href="/app/account/" aria-current={activeNav === "account" ? "page" : undefined}>Account</a>
        </nav>
        <div className="desk-header-actions">
          <div className="accountMenu" ref={menuRef}>
            <button
              ref={triggerRef}
              type="button"
              className="accountTrigger"
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              <UserCircleIcon size={19} aria-hidden="true" />
              <span className="accountName">{account.name}</span>
              <CaretDownIcon
                size={13}
                aria-hidden="true"
                className={open ? "caretOpen" : undefined}
              />
            </button>
            {open && (
              <div className="accountDropdown" role="menu">
                <div className="accountMeta">
                  <strong>{account.name}</strong>
                  <span>{account.email}</span>
                </div>
                <a
                  href="/app/calendar/"
                  role="menuitem"
                  className="accountMenuItem"
                  onClick={() => setOpen(false)}
                >
                  <CalendarBlankIcon size={17} aria-hidden="true" />
                  Full calendar
                </a>
                <a
                  href="/app/account/"
                  role="menuitem"
                  className="accountMenuItem"
                  onClick={() => setOpen(false)}
                >
                  <GearSixIcon size={17} aria-hidden="true" />
                  Account &amp; reminders
                </a>
                <button
                  type="button"
                  role="menuitem"
                  className="accountMenuItem"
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
              className="desk-add"
              ref={addButton}
              disabled={addDisabled}
              onClick={onAdd}
            >
              <PlusIcon size={16} weight="bold" aria-hidden="true" />
              <span>Add bill</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
