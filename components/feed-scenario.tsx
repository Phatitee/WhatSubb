"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { feedApi } from "../lib/feed-api";
import type { ScenarioRequest, ScenarioResponse } from "../lib/feed-view";
import type { ScenarioAlternative, ScenarioOutcome } from "../lib/scenario";
import { ApiError } from "../lib/tracker-api";
import { formatMonthYear } from "../lib/i18n";
import { useCatalog, useLocale } from "../lib/i18n/react";
import { feedCatalog } from "../lib/i18n/messages/feed";
import { BillLogo, billDate, billMoney, parseAmountInput } from "./bill-dashboard";
import { FeedScreenFrame } from "./feed-detail";
import { InlineRetryCard, SectionRowsSkeleton, useDelayedVisible } from "./loading-ui";

type Inputs = { price: string; period: "monthly" | "annual"; notice: string; contractEnd: string; exitFee: string };
const EMPTY: Inputs = { price: "", period: "monthly", notice: "", contractEnd: "", exitFee: "" };
type ScenarioMessages = (typeof feedCatalog)["en"]["scenario"];

/** Turns the form into a request, or names the first field that needs another look. */
function requestFrom(billId: string, offerId: string | null, inputs: Inputs, t: ScenarioMessages): ScenarioRequest | { error: string } {
  const request: ScenarioRequest = { subscriptionId: billId };
  if (offerId) request.offerId = offerId;
  else if (inputs.price.trim()) {
    const amount = parseAmountInput(inputs.price);
    if (amount === null) return { error: t.priceError };
    request.target = { amountInMinorUnits: amount, period: inputs.period };
  }
  const terms: NonNullable<ScenarioRequest["terms"]> = {};
  if (inputs.notice.trim()) {
    if (!/^\d{1,3}$/.test(inputs.notice.trim()) || Number(inputs.notice) > 365) return { error: t.noticeError };
    terms.noticeDays = Number(inputs.notice);
  }
  if (inputs.contractEnd) terms.contractEndDate = inputs.contractEnd;
  if (inputs.exitFee.trim()) {
    const fee = /^0+(\.0+)?$/.test(inputs.exitFee.trim()) ? 0 : parseAmountInput(inputs.exitFee);
    if (fee === null) return { error: t.exitFeeError };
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
  const { locale } = useLocale();
  const t = useCatalog(feedCatalog).scenario;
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
    const request = requestFrom(billId, offerId, applied, t);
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
  }, [billId, offerId, applied, t]);
  useEffect(() => void load(), [load, billsKey]);

  const set = (patch: Partial<Inputs>) => setInputs((now) => ({ ...now, ...patch }));
  const title = result ? t.titleWithBill(result.bill.name) : t.titleFallback;

  return (
    <FeedScreenFrame title={title} onBack={onBack} eyebrow={result && (
      <div className="pulse-feed-card-top">
        <BillLogo name={result.bill.name} logo={result.bill.logo} size="md" />
        <div><span className="pulse-feed-service">{result.bill.name}{result.bill.plan ? ` · ${result.bill.plan}` : ""}</span></div>
      </div>
    )}>
      <p className="pulse-feed-lead">{t.lead}</p>

      {state === "error" && <InlineRetryCard message={t.loadError} onRetry={() => void load()} />}
      {state === "missing" && <p className="pulse-feed-note">{t.missingNote}</p>}
      {state === "no_due_date" && (
        <div className="pulse-feed-note">
          <p>{t.noDueDateNote}</p>
          <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={!canEdit} onClick={(e) => onEdit(e.currentTarget)}>{t.editBill}</button>
        </div>
      )}
      {showSkeleton && <SectionRowsSkeleton rows={3} />}

      {result && (
        <>
          <div className="pulse-feed-options" aria-live="polite" aria-busy={state === "loading"}>
            <Option title={t.keepTitle} note={t.keepNote} outcome={result.keep} />
            <Option
              title={t.switchTitle}
              note={result.offer ? result.offer.headline : applied.price ? t.switchToNote(applied.price, result.bill.currency, applied.period === "annual") : ""}
              outcome={result.switch}
              alternative={result.switch}
              warning={result.offer?.downgrade ? t.downgradeWarning : undefined}
              empty={t.switchEmpty}
            />
            <Option title={t.stopTitle} note={t.stopNote} outcome={result.stop} alternative={result.stop} />
          </div>
          <p className="pulse-field-hint">
            {t.twelveMonthsHint(
              result.keep.next12Months
                ? t.rangeFromTo(billDate(result.keep.next12Months.from, locale), billDate(result.keep.next12Months.to, locale))
                : t.todayWord,
            )}
          </p>

          <form
            className="pulse-card pulse-feed-form"
            aria-label={t.previewDetailsAria}
            onSubmit={(e) => {
              e.preventDefault();
              const check = requestFrom(billId, offerId, inputs, t);
              setFormError("error" in check ? check.error : "");
              if (!("error" in check)) setApplied({ ...inputs });
            }}
          >
            {!offerId && (
              <div className="pulse-feed-row">
                <label className="pulse-field" htmlFor={`${field}-price`}><span>{t.newPriceLabel(result.bill.currency)}</span>
                  <input id={`${field}-price`} className="pulse-input pulse-tabular" inputMode="decimal" value={inputs.price} onChange={(e) => set({ price: e.target.value })} />
                </label>
                <label className="pulse-field" htmlFor={`${field}-period`}><span>{t.chargedLabel}</span>
                  <select id={`${field}-period`} className="pulse-select" value={inputs.period} onChange={(e) => set({ period: e.target.value as Inputs["period"] })}>
                    <option value="monthly">{t.everyMonth}</option>
                    <option value="annual">{t.everyYear}</option>
                  </select>
                </label>
              </div>
            )}
            <details className="pulse-feed-terms">
              <summary>{t.termsSummary}</summary>
              <div className="pulse-feed-row">
                <label className="pulse-field" htmlFor={`${field}-notice`}><span>{t.noticeDaysLabel}</span>
                  <input id={`${field}-notice`} className="pulse-input pulse-tabular" inputMode="numeric" value={inputs.notice} onChange={(e) => set({ notice: e.target.value })} />
                </label>
                <label className="pulse-field" htmlFor={`${field}-contract`}><span>{t.contractEndsLabel}</span>
                  <input id={`${field}-contract`} className="pulse-input" type="date" value={inputs.contractEnd} onChange={(e) => set({ contractEnd: e.target.value })} />
                </label>
                <label className="pulse-field" htmlFor={`${field}-fee`}><span>{t.leavingFeeLabel(result.bill.currency)}</span>
                  <input id={`${field}-fee`} className="pulse-input pulse-tabular" inputMode="decimal" value={inputs.exitFee} onChange={(e) => set({ exitFee: e.target.value })} />
                </label>
              </div>
            </details>
            {formError && <p role="alert" className="pulse-feed-error">{formError}</p>}
            <button type="submit" className="pulse-btn pulse-btn-dark">{t.updatePreview}</button>
          </form>

          <section className="pulse-feed-section pulse-feed-confirm">
            <h2>{t.alreadyChangedHeading}</h2>
            <p>{t.alreadyChangedBody(result.bill.name)}</p>
            <label className="pulse-feed-check">
              <input type="checkbox" checked={changed} onChange={(e) => setChanged(e.target.checked)} />
              <span>{t.alreadyChangedCheck(result.bill.name)}</span>
            </label>
            {changed && (
              <button type="button" className="pulse-btn pulse-btn-surface" disabled={!canEdit} onClick={(e) => onEdit(e.currentTarget)}>{t.editBill}</button>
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
  const { locale } = useLocale();
  const ft = useCatalog(feedCatalog);
  const t = ft.scenario;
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
              <dt>{t.nextBill}{outcome.nextBill?.overdue ? t.overdueSuffix : ""}</dt>
              <dd>{outcome.nextBill ? <>{billMoney(outcome.nextBill.amountInMinorUnits, currency, locale)} <small>{billDate(outcome.nextBill.date, locale)}</small></> : outcome.next12Months ? t.none : t.notKnown}</dd>
            </div>
            <div>
              <dt>{outcome.nextCalendarMonth ? formatMonthYear(outcome.nextCalendarMonth.month, locale) : t.nextMonth}</dt>
              <dd>{outcome.nextCalendarMonth ? billMoney(outcome.nextCalendarMonth.amountInMinorUnits, currency, locale) : t.notKnown}</dd>
            </div>
            <div>
              <dt>{t.next12Months}</dt>
              <dd>{outcome.next12Months ? billMoney(outcome.next12Months.amountInMinorUnits, currency, locale) : t.notKnown}</dd>
            </div>
          </dl>
          {alternative && saves !== null && (
            <p className="pulse-feed-option-result" data-more={saves < 0 || undefined}>
              {saves > 0 && <>{t.estLess12}<strong className="pulse-tabular">{billMoney(saves, currency, locale)}</strong>{t.lessOver12}</>}
              {saves === 0 && t.noDiff12}
              {saves < 0 && <><strong className="pulse-tabular">{billMoney(-saves, currency, locale)}</strong>{t.moreOver12}</>}
              {saves !== 0 && alternative.savingsFrom ? t.fromDateSuffix(billDate(alternative.savingsFrom, locale)) : locale === "en" ? "." : ""}
            </p>
          )}
          {alternative && alternative.savingsFrom === null && <p className="pulse-field-hint">{t.alreadyCommitted}</p>}
          {alternative && alternative.commitmentBeyond12Months > 0 && (
            <p className="pulse-field-hint">{t.contractBeyond12(billMoney(alternative.commitmentBeyond12Months, currency, locale))}</p>
          )}
          {warning && <p className="pulse-feed-note" data-tone="warn">{warning}</p>}
          {alternative?.missing.map((fact) => <p key={fact} className="pulse-field-hint">{ft.missingFacts[fact]}</p>)}
        </>
      )}
    </section>
  );
}
