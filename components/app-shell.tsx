"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  clearVerifiedAccount,
  getVerifiedAccount,
  readRouteScroll,
  saveRouteScroll,
} from "../lib/session-cache";
import type { AccountProfile } from "../lib/tracker-api";
import { AppHeader, type AppNavTab } from "./app-header";
import { ReviewProvider } from "./review-center";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type AppHeaderSlot = {
  account: AccountProfile | null;
  onLogout?: () => void;
  busy?: boolean;
  /** Opens the add-bill form; the trigger gets focus back when the form closes. */
  onAdd?: (trigger: HTMLButtonElement) => void;
  addButton?: Ref<HTMLButtonElement>;
  addDisabled?: boolean;
  authError?: boolean;
};

type AppShellContextValue = {
  setSlot: (slot: AppHeaderSlot) => void;
  clearAccount: () => void;
};

const AppShellContext = createContext<AppShellContextValue | null>(null);

function navFromPathname(pathname: string | null): AppNavTab {
  if (!pathname) return "schedule";
  if (pathname.startsWith("/app/bills")) return "bills";
  if (pathname.startsWith("/app/calendar")) return "calendar";
  if (pathname.startsWith("/app/account")) return "account";
  return "schedule";
}

export function useAppShell() {
  return useContext(AppShellContext);
}

export function useRegisterAppHeader(slot: AppHeaderSlot) {
  const shell = useContext(AppShellContext);
  const {
    account,
    onLogout,
    busy,
    onAdd,
    addButton,
    addDisabled,
    authError,
  } = slot;

  // Commit header slot synchronously before paint so header controls (+ Add bill,
  // account pill, mobile dock) never lag a frame behind <main>.
  useIsomorphicLayoutEffect(() => {
    if (!shell) return;
    shell.setSlot({
      account,
      onLogout,
      busy,
      onAdd,
      addButton,
      addDisabled,
      authError,
    });
  }, [shell, account, onLogout, busy, onAdd, addButton, addDisabled, authError]);
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const activeNav = navFromPathname(pathname);
  const [slot, setSlotState] = useState<AppHeaderSlot>(() => ({
    account: getVerifiedAccount(),
  }));

  const handleFallbackAdd = useCallback(() => {
    router.push("/app/bills/?add=1");
  }, [router]);

  const setSlot = useCallback((next: AppHeaderSlot) => {
    setSlotState((prev) => ({
      ...next,
      // Keep the verified same-runtime account while switching between /app/* routes so
      // the persistent header and dock never unmount or blink. Any authError, explicit
      // clearAccount(), logout, 401, or page reload clears it immediately.
      account: next.authError ? null : (next.account ?? prev.account),
    }));
  }, []);

  const clearAccount = useCallback(() => {
    clearVerifiedAccount();
    setSlotState({ account: null });
  }, []);

  // Preserve scroll position per /app/* route across tab switches
  useEffect(() => {
    if (typeof window === "undefined") return;
    const currentPath = window.location.pathname;
    if (!window.location.hash) {
      const saved = readRouteScroll(currentPath);
      if (saved && saved > 0 && window.scrollY === 0) {
        window.scrollTo({ top: saved, behavior: "instant" as ScrollBehavior });
      }
    }
    return () => {
      saveRouteScroll(currentPath, window.scrollY);
    };
  }, [pathname]);

  // Clear account immediately if another tab signals sign-out / session change
  useEffect(() => {
    const bus =
      typeof BroadcastChannel === "function"
        ? new BroadcastChannel("whatsubb.session")
        : null;
    if (!bus) return;
    bus.onmessage = () => {
      clearVerifiedAccount();
      setSlotState({ account: null });
    };
    return () => bus.close();
  }, []);

  const ctxValue = useMemo<AppShellContextValue>(
    () => ({
      setSlot,
      clearAccount,
    }),
    [setSlot, clearAccount],
  );

  return (
    <AppShellContext.Provider value={ctxValue}>
      <ReviewProvider enabled={Boolean(slot.account)}>
      <AppHeader
        account={slot.account}
        onLogout={slot.onLogout ?? (() => {})}
        busy={slot.busy}
        activeNav={activeNav}
        onAdd={slot.onAdd ?? handleFallbackAdd}
        addButton={slot.addButton}
        addDisabled={slot.addDisabled}
        authError={slot.authError}
      />
      {children}
      </ReviewProvider>
    </AppShellContext.Provider>
  );
}
