"use client";
import { useCallback, useEffect, useState } from "react";
import { AccountList } from "../lib/account-list";
import { getVerifiedAccount } from "../lib/session-cache";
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
      setItems(await source.load(force));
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
    return () => window.removeEventListener(event, onChange);
  }, [enabled, event, refresh, source]);

  return { items, loading: items === null && !error, error, refresh };
}
