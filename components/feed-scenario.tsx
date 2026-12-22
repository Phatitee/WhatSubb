"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { feedApi } from "../lib/feed-api";
import type { ScenarioRequest, ScenarioResponse } from "../lib/feed-view";
import type { ScenarioAlternative, ScenarioOutcome } from "../lib/scenario";
import { ApiError } from "../lib/tracker-api";
import { BillLogo, billDate, billMoney, parseAmountInput } from "./bill-dashboard";
import { FeedScreenFrame, MISSING_FACT } from "./feed-detail";
import { InlineRetryCard, SectionRowsSkeleton, useDelayedVisible } from "./loading-ui";

const monthName = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
const month = (iso: string) => monthName.format(new Date(iso + "T00:00:00Z"));

type Inputs = { price: string; period: "monthly" | "annual"; notice: string; contractEnd: string; exitFee: string };
const EMPTY: Inputs = { price: "", period: "monthly", notice: "", contractEnd: "", exitFee: "" };

/** Turns the form into a request, or names the first field that needs another look. */
function requestFrom(billId: string, offerId: string | null, inputs: Inputs): ScenarioRequest | { error: string } {
  const request: ScenarioRequest = { subscriptionId: billId };
  if (offerId) request.offerId = offerId;
  else if (inputs.price.trim()) {
    const amount = parseAmountInput(inputs.price);
    if (amount === null) return { error: "Enter the new price as an amount like 299 or 299.50." };
    request.target = { amountInMinorUnits: amount, period: inputs.period };
  }
  const terms: NonNullable<ScenarioRequest["terms"]> = {};
  if (inputs.notice.trim()) {
    if (!/^\d{1,3}$/.test(inputs.notice.trim()) || Number(inputs.notice) > 365) return { error: "Enter the notice period as days, from 0 to 365." };
    terms.noticeDays = Number(inputs.notice);
  }
  if (inputs.contractEnd) terms.contractEndDate = inputs.contractEnd;
  if (inputs.exitFee.trim()) {
    const fee = /^0+(\.0+)?$/.test(inputs.exitFee.trim()) ? 0 : parseAmountInput(inputs.exitFee);
    if (fee === null) return { error: "Enter the leaving fee as an amount like 500." };
    terms.exitFeeMinor = fee;
  }
  if (Object.keys(terms).length) request.terms = terms;
  return request;
}

export function FeedScenarioView({
  billId, offerId, billsKey, onBack, onEdit, canEdit,
}: {
  billId: string;
  offerId: string | null;
  billsKey: string;
  onBack: () => void;
  onEdit: (trigger: HTMLButtonElement) => void;
  canEdit: boolean;
}) {
  const [result, setResult] = useState<ScenarioResponse | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "no_due_date" | "missing">("loading");
  const [inputs, setInputs] = useState<Inputs>(EMPTY);
  const [applied, setApplied] = useState<Inputs>(EMPTY);
  const [formError, setFormError] = useState("");
  const [changed, setChanged] = useState(false);
  const requests = useRef(0);
  const field = useId();
  const showSkeleton = useDelayedVisible(state === "loading" && !result, 250);

  const load = useCallback(async () => {
    const request = requestFrom(billId, offerId, applied);
    if ("error" in request) return;
    const turn = ++requests.current;
    setState("loading");
    try {
      const next = await feedApi.preview(request);
      if (turn !== requests.current) return;
      setResult(next);
      setState("ready");
    } catch (e) {
      if (turn !== requests.current) return;
      if (e instanceof ApiError && e.code === "no_due_date") setState("no_due_date");
      else setState(e instanceof ApiError && e.status === 404 ? "missing" : "error");
    }
  }, [billId, offerId, applied]);
  useEffect(() => void load(), [load, billsKey]);

  const set = (patch: Partial<Inputs>) => setInputs((now) => ({ ...now, ...patch }));
  const title = result ? `What if you changed ${result.bill.name}?` : "What if";

  return (
    <FeedScreenFrame title={title} onBack={onBack} eyebrow={result && (
      <div className="pulse-feed-card-top">
        <BillLogo name={result.bill.name} logo={result.bill.logo} size="md" />
        <div><span className="pulse-feed-service">{result.bill.name}{result.bill.plan ? ` · ${result.bill.plan}` : ""}</span></div>
      </div>
    )}>
      <p className="pulse-feed-lead">This is a preview. Your bill stays exactly as it is.</p>

      {state === "error" && <InlineRetryCard message="Couldn’t work out this preview." onRetry={() => void load()} />}
      {state === "missing" && <p className="pulse-feed-note">This bill or offer is no longer available.</p>}
      {state === "no_due_date" && (
        <div className="pulse-feed-note">
          <p>Add a due date to this bill first, so the preview knows when it is charged.</p>
          <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={!canEdit} onClick={(e) => onEdit(e.currentTarget)}>Edit bill</button>
        </div>
      )}
      {showSkeleton && <SectionRowsSkeleton rows={3} />}

      {result && (
        <>
          <div className="pulse-feed-options" aria-live="polite" aria-busy={state === "loading"}>
            <Option title="Keep" note="Your bill as it is" outcome={result.keep} />
            <Option
              title="Switch"
              note={result.offer ? result.offer.headline : applied.price ? `To ${applied.price} ${result.bill.currency} ${applied.period === "annual" ? "a year" : "a month"}` : ""}
              outcome={result.switch}
              alternative={result.switch}
              warning={result.offer?.downgrade ? "This plan gives you less than the one you have." : undefined}
              empty="Enter the new price below to compare a switch."
            />
            <Option title="Do not renew" note="Stops after what is already paid or owed" outcome={result.stop} alternative={result.stop} />
          </div>
          <p className="pulse-field-hint">
            Twelve months run from {result.keep.next12Months ? `${billDate(result.keep.next12Months.from)} to ${billDate(result.keep.next12Months.to)}` : "today"}, so this can differ from the forecast on Schedule, which counts whole months.
            Estimates include no refund.
          </p>

          <form
            className="pulse-card pulse-feed-form"
            aria-label="Preview details"
            onSubmit={(e) => {
              e.preventDefault();
              const check = requestFrom(billId, offerId, inputs);
              setFormError("error" in check ? check.error : "");
              if (!("error" in check)) setApplied({ ...inputs });
            }}
          >
            {!offerId && (
              <div className="pulse-feed-row">
                <label className="pulse-field" htmlFor={`${field}-price`}><span>New price ({result.bill.currency})</span>
                  <input id={`${field}-price`} className="pulse-input pulse-tabular" inputMode="decimal" value={inputs.price} onChange={(e) => set({ price: e.target.value })} />
                </label>
                <label className="pulse-field" htmlFor={`${field}-period`}><span>Charged</span>
                  <select id={`${field}-period`} className="pulse-select" value={inputs.period} onChange={(e) => set({ period: e.target.value as Inputs["period"] })}>
                    <option value="monthly">Every month</option>
                    <option value="annual">Every year</option>
                  </select>
                </label>
              </div>
            )}
            <details className="pulse-feed-terms">
              <summary>Notice, contract or leaving fee</summary>
              <div className="pulse-feed-row">
                <label className="pulse-field" htmlFor={`${field}-notice`}><span>Notice (days)</span>
                  <input id={`${field}-notice`} className="pulse-input pulse-tabular" inputMode="numeric" value={inputs.notice} onChange={(e) => set({ notice: e.target.value })} />
                </label>
                <label className="pulse-field" htmlFor={`${field}-contract`}><span>Contract ends</span>
                  <input id={`${field}-contract`} className="pulse-input" type="date" value={inputs.contractEnd} onChange={(e) => set({ contractEnd: e.target.value })} />
                </label>
                <label className="pulse-field" htmlFor={`${field}-fee`}><span>Leaving fee ({result.bill.currency})</span>
                  <input id={`${field}-fee`} className="pulse-input pulse-tabular" inputMode="decimal" value={inputs.exitFee} onChange={(e) => set({ exitFee: e.target.value })} />
                </label>
              </div>
            </details>
            {formError && <p role="alert" className="pulse-feed-error">{formError}</p>}
            <button type="submit" className="pulse-btn pulse-btn-dark">Update preview</button>
          </form>

          <section className="pulse-feed-section pulse-feed-confirm">
            <h2>Already changed it yourself?</h2>
            <p>WhatSubb cannot switch or cancel for you. Do that with {result.bill.name} first, then update your bill here.</p>
            <label className="pulse-feed-check">
              <input type="checkbox" checked={changed} onChange={(e) => setChanged(e.target.checked)} />
              <span>I have changed this plan with {result.bill.name}</span>
            </label>
            {changed && (
              <button type="button" className="pulse-btn pulse-btn-surface" disabled={!canEdit} onClick={(e) => onEdit(e.currentTarget)}>Edit bill</button>
            )}
          </section>
        </>
      )}
    </FeedScreenFrame>
  );
}

function Option({
  title, note, outcome, alternative, warning, empty,
}: {
  title: string;
  note: string;
  outcome: ScenarioOutcome | null;
  alternative?: ScenarioAlternative | null;
  warning?: string;
  empty?: string;
}) {
  const currency = outcome?.currency;
  const saves = alternative?.savings12Months ?? null;
  return (
    <section className="pulse-card pulse-feed-option" aria-label={title}>
      <h2>{title}</h2>
      {note && <p className="pulse-page-sub">{note}</p>}
      {!outcome || !currency ? <p className="pulse-page-sub">{empty}</p> : (
        <>
          <dl>
            <div>
              <dt>Next bill{outcome.nextBill?.overdue ? " (overdue)" : ""}</dt>
              <dd>{outcome.nextBill ? <>{billMoney(outcome.nextBill.amountInMinorUnits, currency)} <small>{billDate(outcome.nextBill.date)}</small></> : outcome.next12Months ? "None" : "Not known"}</dd>
            </div>
            <div>
              <dt>{outcome.nextCalendarMonth ? month(outcome.nextCalendarMonth.month) : "Next month"}</dt>
              <dd>{outcome.nextCalendarMonth ? billMoney(outcome.nextCalendarMonth.amountInMinorUnits, currency) : "Not known"}</dd>
            </div>
            <div>
              <dt>Next 12 months</dt>
              <dd>{outcome.next12Months ? billMoney(outcome.next12Months.amountInMinorUnits, currency) : "Not known"}</dd>
            </div>
          </dl>
          {alternative && saves !== null && (
            <p className="pulse-feed-option-result" data-more={saves < 0 || undefined}>
              {saves > 0 && <>Estimated <strong className="pulse-tabular">{billMoney(saves, currency)}</strong> less over 12 months</>}
              {saves === 0 && "No difference over 12 months"}
              {saves < 0 && <><strong className="pulse-tabular">{billMoney(-saves, currency)}</strong> more over 12 months</>}
              {saves !== 0 && alternative.savingsFrom ? `, from ${billDate(alternative.savingsFrom)}.` : "."}
            </p>
          )}
          {alternative && alternative.savingsFrom === null && <p className="pulse-field-hint">Every renewal in the next 12 months is already committed.</p>}
          {alternative && alternative.commitmentBeyond12Months > 0 && (
            <p className="pulse-field-hint">The new contract goes past 12 months. Another {billMoney(alternative.commitmentBeyond12Months, currency)} is due after that.</p>
          )}
          {warning && <p className="pulse-feed-note" data-tone="warn">{warning}</p>}
          {alternative?.missing.map((fact) => <p key={fact} className="pulse-field-hint">{MISSING_FACT[fact]}</p>)}
        </>
      )}
    </section>
  );
}
