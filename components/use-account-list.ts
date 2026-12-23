"use client";
import { useCallback, useEffect, useState } from "react";
import { AccountList } from "../lib/account-list";
import { getVerifiedAccount, onVerifiedAccountChange } from "../lib/session-cache";
import { ApiError } from "../lib/tracker-api";

export function createAccountList<T extends { id: string }>(event: string, list: () => Promise<T[]>) {
  return new AccountList<T>({
    list,
    account: () => getVerifiedAccount()?.id ?? null,
    onChange: () => {
      if (typeof window !== "undefined") window.dispatchEvent(new Event(event));
    },
  });
}

export function useAccountList<T extends { id: string }>(source: AccountList<T>, event: string, enabled = true) {
  const [items, setItems] = useState<T[] | null>(() => source.current());
  const [error, setError] = useState(false);

  const refresh = useCallback(async (force = true) => {
    try {
      setError(false);
      await source.load(force);
      // Read through the account check, so a late answer can never show another account's list.
      setItems(source.current());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return;
      setError(true);
    }
  }, [source]);

  useEffect(() => {
    if (!enabled) return;
    void refresh(false);
    const onChange = () => setItems(source.current());
    window.addEventListener(event, onChange);
    // The list waits for the account: ask once it is known, and drop it when it goes.
    const stopAccount = onVerifiedAccountChange(() => {
      onChange();
      void refresh(false);
    });
    return () => {
      window.removeEventListener(event, onChange);
      stopAccount();
    };
  }, [enabled, event, refresh, source]);

  return { items, loading: items === null && !error, error, refresh };
}
