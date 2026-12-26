"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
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
import { api, type AccountProfile } from "../lib/tracker-api";
import { useLocale } from "../lib/i18n/react";
import { parseAppAction, takePendingNext, withoutActionParam } from "../lib/app-actions";
import { AddFlowProvider } from "./add-bill-flow";
import { useAddFlow } from "./add-flow-context";
import { AppHeader, type AppNavTab } from "./app-header";
import { InstallGuideProvider } from "./install-guide";
import { hasActiveReceiptUpload } from "./receipt-scan";
import { ReviewProvider, useReview } from "./review-center";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type AppHeaderSlot = {
  account: AccountProfile | null;
  onLogout?: () => void;
  busy?: boolean;
  /** Fallback when no Add a bill overlay is mounted; the header and dock open the overlay. */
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
  if (pathname.startsWith("/app/feed")) return "feed";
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
  const { applyAccountLocale, registerPersister } = useLocale();
  const [slot, setSlotState] = useState<AppHeaderSlot>(() => ({
    account: getVerifiedAccount(),
  }));

  // Persist language changes to `/me` while signed in, and apply stored account language on load.
  useEffect(() => {
    if (!slot.account) {
      registerPersister(null);
      return;
    }
    registerPersister((nextLocale) => {
      void api("/me", "PATCH", { locale: nextLocale }).catch(() => {});
    });
    applyAccountLocale(slot.account.locale);
    return () => registerPersister(null);
  }, [slot.account, applyAccountLocale, registerPersister]);

  const handleFallbackAdd = useCallback(() => {
    router.push("/app/bills/?add=1");
  }, [router]);

  // After a Google sign-in, which always returns to /app/, continue to the remembered page.
  useEffect(() => {
    if (window.location.pathname !== "/app/" || window.location.search || window.location.hash) return;
    const next = takePendingNext();
    if (next && next !== "/app/") router.replace(next);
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
    // Feed keeps a position for each of its lists.
    if (currentPath.startsWith("/app/feed")) return;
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
        <AddFlowProvider account={slot.account} pathname={pathname}>
          <ShellChrome pathname={pathname} account={slot.account}>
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
          </ShellChrome>
        </AddFlowProvider>
      </ReviewProvider>
    </AppShellContext.Provider>
  );
}

/** Auth callbacks and other one-time links that a guide must not interrupt. */
function hasPendingCallback(): boolean {
  const params = new URLSearchParams(window.location.search);
  return params.has("action") || params.has("gmail") || params.has("error") || params.has("add");
}

function isTyping(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body) return false;
  if (active.isContentEditable) return true;
  if (active.tagName === "TEXTAREA" || active.tagName === "SELECT") return true;
  if (active.tagName === "INPUT") {
    const type = (active as HTMLInputElement).type;
    return !["checkbox", "radio", "button", "submit", "reset", "file"].includes(type);
  }
  return false;
}

/**
 * Runs a Home Screen quick action once the signed-in shell is ready, then removes it from the
 * address, and hosts the install guide so it never opens over another flow.
 */
function ShellChrome({
  pathname,
  account,
  children,
}: {
  pathname: string | null;
  account: AccountProfile | null;
  children: ReactNode;
}) {
  const addFlow = useAddFlow();
  const review = useReview();
  const addFlowRef = useRef(addFlow);
  addFlowRef.current = addFlow;
  const actionHandled = useRef(false);

  useEffect(() => {
    if (!account || !addFlow?.available || !review || actionHandled.current) return;
    const { pathname: path, search, hash } = window.location;
    const action = parseAppAction(search);
    const cleaned = withoutActionParam(path, search, hash);
    if (cleaned !== null) {
      // Remove the parameter first, so refresh, Back or closing never runs it again.
      window.history.replaceState(window.history.state, "", cleaned);
    }
    actionHandled.current = true;
    if (!action) return;
    if (action === "add") addFlow.openChooser(null);
    else if (action === "scan") addFlow.openStep("scan", null);
    else if (action === "review") review.open({ tab: "pending" });
  }, [account, addFlow, review]);

  const isBusy = useCallback(() => {
    if (addFlowRef.current?.busy) return true;
    if (hasActiveReceiptUpload()) return true;
    if (document.querySelector("dialog[open]")) return true;
    if (hasPendingCallback()) return true;
    return isTyping();
  }, []);

  return (
    <InstallGuideProvider enabled={Boolean(account)} pathname={pathname} isBusy={isBusy}>
      {children}
    </InstallGuideProvider>
  );
}
