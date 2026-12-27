"use client";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowLeftIcon,
  CaretRightIcon,
  EnvelopeSimpleIcon,
  PencilSimpleLineIcon,
  PlusIcon,
  ScanIcon,
  SquaresFourIcon,
  XIcon,
  type Icon,
} from "@phosphor-icons/react";
import { currentLocation, loginUrl } from "../lib/app-actions";
import { BILLS_CHANGED_EVENT } from "../lib/review-api";
import { getCachedAccountBills } from "../lib/session-cache";
import type { AccountProfile } from "../lib/tracker-api";
import { billsCatalog } from "../lib/i18n/messages/bills";
import { readGmailOutcome, type GmailConnectOutcome } from "../lib/gmail-connect";
import { useCatalog, useMessages } from "../lib/i18n/react";
import {
  AddFlowContext,
  type AddFlowContextValue,
  type AddFlowStep,
  type ManualFormAdapter,
} from "./add-flow-context";
import { BillForm } from "./bill-form";
import { GmailStep } from "./gmail-step";
import { prefersReducedMotion } from "./loading-ui";
import { lockPageScroll } from "./scroll-lock";
import { hasActiveReceiptUpload, ScanReceiptStep, useActiveReceiptUploads } from "./receipt-scan";
import { TemplatePicker, type TemplatePick } from "./template-picker";
import { templatesCatalog } from "../lib/i18n/messages/templates";
import { CandidateReview, useReview } from "./review-center";
import { localToday, useBillMutations } from "./use-bill-mutations";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

type FlowState = {
  gmailReturn?: { outcome: GmailConnectOutcome; range: 90 | 365 };
  open: boolean;
  step: AddFlowStep;
  mode: "add" | "edit";
  candidateId?: string;
  /** The picker was opened from the form, so Back returns there. */
  fromForm?: boolean;
};

const CLOSED: FlowState = { open: false, step: "choose", mode: "add" };

type ChoiceStep = "templates" | "manual" | "scan" | "gmail";

const CHOICES: { step: Exclude<ChoiceStep, "templates">; title: string; description: string; icon: Icon }[] = [
  { step: "manual", title: "Add manually", description: "Enter your bill details.", icon: PencilSimpleLineIcon },
  { step: "scan", title: "Scan receipt", description: "Take a photo or upload a receipt.", icon: ScanIcon },
  { step: "gmail", title: "Find in Gmail", description: "Find recurring bills in your inbox.", icon: EnvelopeSimpleIcon },
];

function stepTitle(state: FlowState): string {
  switch (state.step) {
    case "choose":
      return "Add a bill";
    case "templates":
      return ""; // translated where it is shown
    case "manual":
      return state.mode === "edit" ? "Edit bill" : "Add manually";
    case "scan":
      return "Scan receipt";
    case "gmail":
      return "Find in Gmail";
    case "review":
      return "Review receipt";
  }
}

const DISCARD_MESSAGE = "Discard this bill? Your changes won’t be saved.";

/**
 * One "Add a bill" overlay for the whole signed-in app. The header button and the dock's +
 * open the same chooser; each choice continues inside the overlay while the page behind it
 * stays where it was.
 */
export function AddFlowProvider({
  account,
  pathname,
  children,
}: {
  account: AccountProfile | null;
  pathname: string | null;
  children: ReactNode;
}) {
  const flowT = useCatalog(billsCatalog).addFlow;
  const [state, setState] = useState<FlowState>(CLOSED);
  const [pageAdapters, setPageAdapters] = useState<ReadonlyArray<[symbol, ManualFormAdapter]>>([]);
  const [dirty, setDirty] = useState(false);
  const [toast, setToast] = useState("");
  const openerRef = useRef<HTMLElement | null>(null);
  const dialogElRef = useRef<HTMLDialogElement | null>(null);
  const adapterByOwner = useRef(new Map<symbol, ManualFormAdapter>());
  const stateRef = useRef(state);
  stateRef.current = state;
  const review = useReview();
  const uploads = useActiveReceiptUploads();

  // Pages without their own bill list (Account) save through this copy.
  const [today] = useState(() => (typeof window !== "undefined" ? localToday() : ""));
  const fallback = useBillMutations({
    today,
    shellOverlay: false,
    onExpired: () => window.location.replace(loginUrl("expired", currentLocation())),
  });
  const {
    formOpen: fallbackOpen,
    editing: fallbackEditing,
    starter: fallbackStarter,
    bills: fallbackBills,
    busy: fallbackBusy,
    stale: fallbackStale,
    error: fallbackError,
    nameInput: fallbackNameInput,
    setError: setFallbackError,
    closeForm: closeFallbackForm,
    openForm: openFallbackForm,
    setBills: setFallbackBills,
    notice: fallbackNotice,
  } = fallback;
  const fallbackSubmitRef = useRef(fallback.submitBill);
  fallbackSubmitRef.current = fallback.submitBill;

  // The template picker's answer. It waits here while the page opens its form.
  const [pick, setPick] = useState<TemplatePick | null>(null);
  const nextPick = useRef<TemplatePick | null>(null);
  const pickCount = useRef(0);

  const showManual = useCallback((opener: HTMLElement | null, mode: "add" | "edit") => {
    if (!stateRef.current.open) openerRef.current = opener;
    setPick(nextPick.current);
    nextPick.current = null;
    setDirty(false);
    setState({ open: true, step: "manual", mode });
  }, []);

  const fallbackAdapter = useMemo<ManualFormAdapter>(
    () => ({
      open: fallbackOpen,
      formKey: `fallback:${fallbackEditing?.id ?? "new"}:${fallbackStarter ?? ""}`,
      editing: fallbackEditing,
      starter: fallbackStarter,
      bills: fallbackBills,
      busy: fallbackBusy,
      stale: fallbackStale,
      error: fallbackError,
      nameInput: fallbackNameInput,
      onError: setFallbackError,
      onCancel: closeFallbackForm,
      onSubmit: (item, options) => fallbackSubmitRef.current(item, options),
      onStartAdd: (opener) => {
        const cached = account ? getCachedAccountBills(account.id) : null;
        setFallbackBills(cached?.bills ?? []);
        openFallbackForm(null, opener);
        showManual(opener, "add");
      },
    }),
    [
      account,
      fallbackOpen,
      fallbackEditing,
      fallbackStarter,
      fallbackBills,
      fallbackBusy,
      fallbackStale,
      fallbackError,
      fallbackNameInput,
      setFallbackError,
      closeFallbackForm,
      openFallbackForm,
      setFallbackBills,
      showManual,
    ],
  );

  // A save through the shell's copy refreshes every view that shows bills.
  useEffect(() => {
    if (!fallbackNotice) return;
    setToast(fallbackNotice);
    window.dispatchEvent(new CustomEvent(BILLS_CHANGED_EVENT));
  }, [fallbackNotice]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 4000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const adapter: ManualFormAdapter =
    pageAdapters.length > 0 ? pageAdapters[pageAdapters.length - 1][1] : fallbackAdapter;
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;

  const registerManualForm = useCallback((owner: symbol, next: ManualFormAdapter | null) => {
    const before = adapterByOwner.current.get(owner);
    if (next) adapterByOwner.current.set(owner, next);
    else adapterByOwner.current.delete(owner);
    // A save closed the page's form. Close the dialog now, before the page moves focus to its
    // confirmation, because nothing outside an open modal dialog can take focus.
    if (before?.open && next && !next.open && stateRef.current.open && stateRef.current.step === "manual") {
      const dialog = dialogElRef.current;
      if (dialog?.open) dialog.close();
    }
    setPageAdapters((prev) => {
      const index = prev.findIndex(([key]) => key === owner);
      if (!next) return index === -1 ? prev : prev.filter(([key]) => key !== owner);
      if (index === -1) return [...prev, [owner, next]];
      if (prev[index][1] === next) return prev;
      const copy = prev.slice();
      copy[index] = [owner, next];
      return copy;
    });
  }, []);

  const restoreFocus = useCallback(() => {
    const opener = openerRef.current;
    openerRef.current = null;
    window.requestAnimationFrame(() => {
      const active = document.activeElement;
      // A page that moved focus to its own confirmation keeps it.
      if (active && active !== document.body && !active.closest("dialog")) return;
      // The page stays where it was, even for a trigger in the sticky header.
      if (opener && opener.isConnected) opener.focus({ preventScroll: true });
    });
  }, []);

  /** Closes without asking. A page form that is still open is closed too. */
  const close = useCallback(() => {
    if (!stateRef.current.open) return;
    if (adapterRef.current.open) adapterRef.current.onCancel();
    setDirty(false);
    setPick(null);
    setState(CLOSED);
    restoreFocus();
  }, [restoreFocus]);

  /** X, Escape, the backdrop and the form's Cancel: asks first when a manual draft changed. */
  const requestClose = useCallback(() => {
    if (adapterRef.current.open && dirty && !window.confirm(flowT.discardConfirm)) return false;
    close();
    return true;
  }, [dirty, close, flowT.discardConfirm]);

  const openChooser = useCallback((opener?: HTMLElement | null) => {
    if (!account) return;
    if (!stateRef.current.open) openerRef.current = opener ?? null;
    setState({ open: true, step: "choose", mode: "add" });
  }, [account]);

  const openStep = useCallback((step: "scan" | "gmail", opener?: HTMLElement | null) => {
    if (!account) return;
    if (!stateRef.current.open) openerRef.current = opener ?? null;
    setState({ open: true, step, mode: "add" });
  }, [account]);

  useEffect(() => {
    if (!account) return;
    const url = new URL(window.location.href);
    const outcome = readGmailOutcome(url.searchParams.get("addGmail"));
    if (!outcome) return;
    const range = url.searchParams.get("rangeDays") === "365" ? 365 : 90;
    url.searchParams.delete("addGmail");
    url.searchParams.delete("rangeDays");
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    setState({ open: true, mode: "add", step: "gmail", gmailReturn: { outcome, range } });
  }, [account]);

  // When the page closes its form itself (after a save, or a reload of stale bills), close too.
  const previousAdapterOpen = useRef(adapter.open);
  useEffect(() => {
    const wasOpen = previousAdapterOpen.current;
    previousAdapterOpen.current = adapter.open;
    if (wasOpen && !adapter.open && stateRef.current.open && stateRef.current.step === "manual") {
      setDirty(false);
      setState(CLOSED);
      restoreFocus();
    }
  }, [adapter.open, restoreFocus]);

  // Leaving the page closes the overlay.
  const previousPath = useRef(pathname);
  useEffect(() => {
    if (previousPath.current !== pathname) {
      previousPath.current = pathname;
      setDirty(false);
      setState(CLOSED);
      openerRef.current = null;
    }
  }, [pathname]);

  // Signing out closes it as well.
  useEffect(() => {
    if (!account) setState(CLOSED);
  }, [account]);

  const value = useMemo<AddFlowContextValue>(
    () => ({
      available: Boolean(account),
      isOpen: state.open,
      step: state.open ? state.step : null,
      openChooser,
      openStep,
      showManual,
      close,
      registerManualForm,
      busy: state.open || uploads.length > 0,
    }),
    [account, state.open, state.step, openChooser, openStep, showManual, close, registerManualForm, uploads.length],
  );

  return (
    <AddFlowContext.Provider value={value}>
      {children}
      {state.open && account && (
        <AddBillOverlay
          dialogElRef={dialogElRef}
          state={state}
          setState={setState}
          adapter={adapter}
          pick={pick}
          onPick={(next) => {
            const answer = { ...next, token: ++pickCount.current };
            const current = adapterRef.current;
            // Back kept a draft: the template goes into it instead of starting another bill.
            if (current.open && !current.editing) {
              setPick(answer);
              setState({ open: true, step: "manual", mode: "add" });
              return;
            }
            nextPick.current = answer;
            current.onStartAdd(openerRef.current ?? document.body);
          }}
          openerRef={openerRef}
          onDirtyChange={setDirty}
          onRequestClose={requestClose}
          onFinish={(message) => {
            if (message) setToast(message);
            close();
          }}
          onOpenPendingReview={() => {
            close();
            window.setTimeout(() => review?.open({ tab: "pending" }), 0);
          }}
        />
      )}
      {toast && (
        <div role="status" className="pulse-toast pulse-flow-toast">
          <p>{toast}</p>
        </div>
      )}
    </AddFlowContext.Provider>
  );
}

function useScrollLock(active: boolean) {
  useIsomorphicLayoutEffect(() => {
    if (!active) return;
    return lockPageScroll();
  }, [active]);
}

/**
 * Keeps full-screen steps inside the visible area when the on-screen keyboard opens. While the
 * user has pinched to zoom, the visible area is a part of the page they chose to look at, so
 * the dialog keeps its size instead of shrinking into it.
 */
function useVisualViewportVars(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const el = ref.current;
    if (!vv || !el) return;
    let height = 0;
    const sync = () => {
      if (Math.abs(vv.scale - 1) > 0.01) return;
      const shrank = height > 0 && vv.height < height - 1;
      height = vv.height;
      el.style.setProperty("--pulse-vv-height", `${vv.height}px`);
      el.style.setProperty("--pulse-vv-top", `${vv.offsetTop}px`);
      if (shrank) revealFocusedField(el);
    };
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
    };
  }, [ref]);
}

/** Scrolls only the overlay's own body so the focused field is clear of the bar and the footer. */
function revealFocusedField(dialog: HTMLElement) {
  const body = dialog.querySelector<HTMLElement>(".pulse-flow-body");
  const field = document.activeElement;
  if (!body || !(field instanceof HTMLElement) || !body.contains(field)) return;
  const foot = body.querySelector<HTMLElement>(".pulse-form-foot");
  if (foot?.contains(field)) return;
  const area = body.getBoundingClientRect();
  const box = field.getBoundingClientRect();
  const bottom = area.bottom - (foot?.offsetHeight ?? 0) - 12;
  if (box.bottom > bottom) body.scrollTop += box.bottom - bottom;
  else if (box.top < area.top + 12) body.scrollTop -= area.top + 12 - box.top;
}

/** The dock's + button, when the phone layout shows it. */
function visibleDockAddButton(): HTMLElement | null {
  if (!window.matchMedia(DOCK_LAYOUT_QUERY).matches) return null;
  const button = document.querySelector<HTMLElement>(".pulse-dock-add");
  if (!button) return null;
  const rect = button.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? button : null;
}

const DOCK_LAYOUT_QUERY = "(max-width: 959px)";
/** Space between the menu's tail and the top of the + button, as in the original dock menu. */
const DOCK_MENU_GAP = 16;
const DOCK_MENU_MAX_WIDTH = 300;
const DOCK_MENU_EDGE = 10;

/**
 * On phones the chooser is a compact menu that floats just above the dock's +, the way the
 * original dock menu did. Only its position is computed here; CSS draws it and plays the 160 ms
 * entrance. Other steps, and the chooser on wider screens, keep their own layout.
 */
function useDockAnchor(ref: React.RefObject<HTMLDialogElement | null>, active: boolean) {
  useIsomorphicLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!active) {
      delete dialog.dataset.anchor;
      return;
    }
    const place = () => {
      const button = visibleDockAddButton();
      if (!button) {
        delete dialog.dataset.anchor;
        return;
      }
      const rect = button.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const width = Math.min(DOCK_MENU_MAX_WIDTH, viewportWidth - DOCK_MENU_EDGE * 2);
      const center = rect.left + rect.width / 2;
      const x = Math.min(Math.max(center, DOCK_MENU_EDGE + width / 2), viewportWidth - DOCK_MENU_EDGE - width / 2);
      dialog.style.setProperty("--pulse-anchor-x", `${x}px`);
      dialog.style.setProperty("--pulse-anchor-dx", `${center - x}px`);
      dialog.style.setProperty("--pulse-anchor-top", `${rect.top - DOCK_MENU_GAP}px`);
      dialog.style.setProperty("--pulse-anchor-width", `${width}px`);
      dialog.dataset.anchor = "dock";
    };
    place();
    const media = window.matchMedia(DOCK_LAYOUT_QUERY);
    const viewport = window.visualViewport;
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    media.addEventListener?.("change", place);
    return () => {
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      media.removeEventListener?.("change", place);
      delete dialog.dataset.anchor;
    };
  }, [ref, active]);
}

function AddBillOverlay({
  dialogElRef,
  state,
  setState,
  adapter,
  pick,
  onPick,
  openerRef,
  onDirtyChange,
  onRequestClose,
  onFinish,
  onOpenPendingReview,
}: {
  dialogElRef: React.MutableRefObject<HTMLDialogElement | null>;
  state: FlowState;
  setState: (next: FlowState) => void;
  adapter: ManualFormAdapter;
  pick: TemplatePick | null;
  onPick: (pick: Omit<TemplatePick, "token">) => void;
  openerRef: React.RefObject<HTMLElement | null>;
  onDirtyChange: (dirty: boolean) => void;
  onRequestClose: () => boolean;
  onFinish: (message?: string) => void;
  onOpenPendingReview: () => void;
}) {
  const common = useMessages();
  const flowT = useCatalog(billsCatalog).addFlow;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const t = useCatalog(templatesCatalog);
  const previousStep = useRef<AddFlowStep | null>(null);
  useScrollLock(true);
  useVisualViewportVars(dialogRef);
  useDockAnchor(dialogRef, state.step === "choose");

  useIsomorphicLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      dialog.showModal();
      if (prefersReducedMotion()) dialog.dataset.reducedMotion = "true";
    }
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  // Move focus with each step so keyboard and screen reader users land in the new content.
  useEffect(() => {
    const step = state.step;
    const before = previousStep.current;
    previousStep.current = step;
    if (step === "manual") return; // the page focuses the service name
    if (step === "review") return; // the review card focuses its first field
    if (step === "choose") {
      const first = dialogRef.current?.querySelector<HTMLElement>(".pulse-flow-choice");
      first?.focus();
      return;
    }
    if (before !== null) titleRef.current?.focus();
  }, [state.step]);

  // The page's form mounts here a render after the page opened it, so focus its first field
  // once it exists (Add manually, Edit, templates and returning to a draft).
  useEffect(() => {
    if (state.step !== "manual" || !adapter.open) return;
    // A template has named the bill, so the amount is next. A vehicle bill starts with its
    // vehicle, so it has no name field yet.
    const first =
      (pick?.template ? dialogRef.current?.querySelector<HTMLElement>('.pulse-flow-manual [name="amount"]') : null) ??
      adapter.nameInput.current ?? dialogRef.current?.querySelector<HTMLElement>("[data-initial-focus]");
    first?.focus();
  }, [state.step, adapter.open, adapter.formKey, adapter.nameInput, pick]);

  const goBack = () => {
    if (state.step === "templates" && state.fromForm) setState({ open: true, step: "manual", mode: "add" });
    else if (state.step === "manual" && pick) setState({ open: true, step: "templates", mode: "add" });
    else if (state.step === "review") setState({ ...state, step: "scan", candidateId: undefined });
    else setState({ open: true, step: "choose", mode: "add" });
  };

  function choose(step: ChoiceStep) {
    if (step !== "manual") {
      setState({ open: true, step, mode: "add" });
      return;
    }
    // Back keeps the draft: return to it instead of starting a new one.
    if (adapter.open && !adapter.editing) {
      setState({ open: true, step: "manual", mode: "add" });
      return;
    }
    adapter.onStartAdd(openerRef.current ?? document.body);
  }

  const showBack = state.step !== "choose" && state.mode !== "edit";
  const currentTitle =
    state.step === "choose"
      ? flowT.addBillTitle
      : state.step === "manual"
        ? state.mode === "edit"
          ? flowT.editBillTitle
          : flowT.addManuallyTitle
        : state.step === "scan"
          ? flowT.scanTitle
          : state.step === "gmail"
            ? flowT.gmailTitle
            : flowT.reviewTitle;

  const choiceText = (step: "manual" | "scan" | "gmail") =>
    step === "manual"
      ? { title: flowT.addManuallyTitle, description: flowT.addManuallyDesc }
      : step === "scan"
        ? { title: flowT.scanTitle, description: flowT.scanDesc }
        : { title: flowT.gmailTitle, description: flowT.gmailDesc };

  return (
    <dialog
      ref={(el) => {
        dialogRef.current = el;
        dialogElRef.current = el;
      }}
      className="pulse-flow"
      data-step={state.step}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onRequestClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onRequestClose();
      }}
    >
      <div className="pulse-flow-sheet">
        <div className="pulse-flow-bar">
          {showBack ? (
            <button type="button" className="pulse-btn-icon" aria-label={common.actions.back} onClick={goBack}>
              <ArrowLeftIcon size={18} aria-hidden="true" />
            </button>
          ) : (
            <span className="pulse-flow-bar-spacer" aria-hidden="true" />
          )}
          <h2 id={titleId} ref={titleRef} tabIndex={-1} className="pulse-flow-title">
            {state.step === "templates" ? t.title : currentTitle}
          </h2>
          <button type="button" className="pulse-btn-icon" aria-label={common.actions.close} onClick={onRequestClose}>
            <XIcon size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="pulse-flow-body">
          {state.step === "choose" && (
            <ul className="pulse-flow-choices" aria-label={flowT.waysToAddAria}>
              <li>
                <button type="button" className="pulse-flow-choice" onClick={() => choose("templates")}>
                  <span className="pulse-flow-choice-icon" aria-hidden="true">
                    <SquaresFourIcon size={22} weight="bold" />
                  </span>
                  <span className="pulse-flow-choice-text">
                    <span className="pulse-flow-choice-title">{t.choiceTitle}</span>
                    <span className="pulse-flow-choice-desc">{t.choiceDescription}</span>
                  </span>
                  <CaretRightIcon size={18} weight="bold" className="pulse-flow-choice-chevron" aria-hidden="true" />
                </button>
              </li>
              {CHOICES.map((choice) => {
                const ChoiceIcon = choice.icon;
                const copy = choiceText(choice.step);
                const hasDraft = choice.step === "manual" && adapter.open && !adapter.editing;
                return (
                  <li key={choice.step}>
                    <button type="button" className="pulse-flow-choice" onClick={() => choose(choice.step)}>
                      <span className="pulse-flow-choice-icon" aria-hidden="true">
                        <ChoiceIcon size={22} weight="bold" />
                      </span>
                      <span className="pulse-flow-choice-text">
                        <span className="pulse-flow-choice-title">{copy.title}</span>
                        <span className="pulse-flow-choice-desc">
                          {hasDraft ? flowT.continueDraft : copy.description}
                        </span>
                      </span>
                      <CaretRightIcon size={18} weight="bold" className="pulse-flow-choice-chevron" aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          {state.step === "templates" && <TemplatePicker onPick={onPick} />}

          {adapter.open && (
            <div className="pulse-flow-manual" hidden={state.step !== "manual"}>
              <BillForm
                key={adapter.formKey}
                starter={adapter.starter}
                presetChoice={adapter.preset?.choice}
                presetVehicleId={adapter.preset?.vehicleId}
                existingBills={adapter.bills}
                editing={adapter.editing}
                busy={adapter.busy}
                stale={adapter.stale}
                error={adapter.error}
                nameInput={adapter.nameInput}
                onError={adapter.onError}
                onCancel={onRequestClose}
                onSubmit={adapter.onSubmit}
                onDirtyChange={onDirtyChange}
                onLoadLatest={adapter.onLoadLatest}
                pick={pick}
                onOpenTemplates={
                  adapter.editing ? undefined : () => setState({ open: true, step: "templates", mode: "add", fromForm: true })
                }
              />
            </div>
          )}

          {state.step === "scan" && (
            <ScanReceiptStep
              onLeave={onRequestClose}
              onReview={(candidateId) => setState({ open: true, step: "review", mode: "add", candidateId })}
              onManual={() => choose("manual")}
            />
          )}

          {state.step === "gmail" && (
            <GmailStep
              returned={state.gmailReturn}
              onOpenReview={onOpenPendingReview}
              onScan={() => setState({ open: true, step: "scan", mode: "add" })}
              onManual={() => choose("manual")}
            />
          )}

          {state.step === "review" && state.candidateId && (
            <CandidateReview
              candidateId={state.candidateId}
              backLabel={flowT.backToReceipts}
              showBack={false}
              onBack={goBack}
              onDone={(message) => onFinish(message)}
            />
          )}
        </div>
      </div>
      {state.step === "choose" && (
        // Drawn over the dock's + while the phone menu is open, in its open state, so tapping
        // the same spot closes the menu. Hidden wherever the chooser is not anchored to the dock.
        <button type="button" className="pulse-flow-dock-close" aria-label={common.actions.close} onClick={onRequestClose}>
          <PlusIcon size={26} weight="bold" aria-hidden="true" />
        </button>
      )}
    </dialog>
  );
}

export { hasActiveReceiptUpload };
