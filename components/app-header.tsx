"use client";
import { useEffect, useRef, useState } from "react";
import {
  CaretDownIcon,
  SignOutIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";
import type { AccountProfile } from "../lib/tracker-api";
import { Brand } from "./brand";

export function AppHeader({
  account,
  onLogout,
  busy,
}: {
  account: AccountProfile;
  onLogout: () => void;
  busy?: boolean;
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
    <header className="nav">
      <a className="skip-link" href="#main">
        ข้ามไปเนื้อหา
      </a>
      <div className="wrap navInner appNavInner">
        <Brand href="/app/" />
        <div className="accountMenu" ref={menuRef}>
          <button
            ref={triggerRef}
            type="button"
            className="accountTrigger"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <UserCircleIcon size={20} aria-hidden="true" />
            <span className="accountName">{account.name}</span>
            <CaretDownIcon
              size={14}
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
                <SignOutIcon size={18} aria-hidden="true" />
                ออกจากระบบ
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
