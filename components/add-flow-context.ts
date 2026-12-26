"use client";
import { createContext, useContext, useLayoutEffect, useEffect, type RefObject } from "react";
import type { BillChoice } from "../lib/bill-draft";
import type { Bill } from "../lib/bills";
import type { TrackerBill } from "../lib/tracker-api";
import type { Starter } from "./bill-form";

/** What a new bill starts as, from what the page is showing. The user can still change it. */
export type BillPreset = { choice: BillChoice; vehicleId?: string };

/** The steps of the shared "Add a bill" overlay. */
export type AddFlowStep = "choose" | "templates" | "manual" | "scan" | "gmail" | "review";

/**
 * What the page that owns the bill list hands to the overlay, so a manual save updates that
 * page's list, totals and confirmation in place. Pages without a list (Account) fall back to
 * the shell's own copy, which refreshes the other views after saving.
 */
export type ManualFormAdapter = {
  /** The page's form is open (mounted in the overlay). */
  open: boolean;
  formKey: string;
  editing: TrackerBill | null;
  starter?: Starter;
  preset?: BillPreset;
  bills: readonly TrackerBill[];
  busy: boolean;
  stale: boolean;
  error: string;
  nameInput: RefObject<HTMLInputElement | null>;
  onError: (message: string) => void;
  /** Closes the page's form without saving. */
  onCancel: () => void;
  onSubmit: (item: Bill, options?: { linkCandidateIds?: string[] }) => Promise<void>;
  /** Starts a new bill, as the chooser's "Add manually" row does. */
  onStartAdd: (opener: HTMLElement) => void;
  /** Drops the stale form and reloads the page's bills. Missing where there is nothing to reload. */
  onLoadLatest?: () => void;
};

export type AddFlowContextValue = {
  /** A signed-in account is known, so the overlay can open. */
  available: boolean;
  isOpen: boolean;
  step: AddFlowStep | null;
  /** Opens the chooser. The opener gets focus back when the overlay closes. */
  openChooser: (opener?: HTMLElement | null) => void;
  /** Opens straight at a step, as quick actions and legacy links do. */
  openStep: (step: "scan" | "gmail", opener?: HTMLElement | null) => void;
  /** Shows the page's form in the overlay. Called when a page opens its form (Add or Edit). */
  showManual: (opener: HTMLElement | null, mode: "add" | "edit") => void;
  /** Closes without asking. Use after a finished action. */
  close: () => void;
  registerManualForm: (owner: symbol, adapter: ManualFormAdapter | null) => void;
  /** True while an upload or scan request is running, so other prompts wait. */
  busy: boolean;
};

export const AddFlowContext = createContext<AddFlowContextValue | null>(null);

export function useAddFlow(): AddFlowContextValue | null {
  return useContext(AddFlowContext);
}

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/** Registers the calling page's bill form with the overlay while the page is mounted. */
export function useRegisterManualForm(owner: symbol, adapter: ManualFormAdapter | null): void {
  const flow = useAddFlow();
  const register = flow?.registerManualForm;
  useIsomorphicLayoutEffect(() => {
    if (!register) return;
    register(owner, adapter);
  }, [register, owner, adapter]);
  useIsomorphicLayoutEffect(() => {
    if (!register) return;
    return () => register(owner, null);
  }, [register, owner]);
}
