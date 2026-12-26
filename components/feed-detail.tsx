"use client";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeftIcon, ArrowSquareOutIcon, BookmarkSimpleIcon } from "@phosphor-icons/react";
import { feedApi, type FeedPreferencePatch, type FeedSettingsResponse } from "../lib/feed-api";
import type { BenefitDifference } from "../lib/feed";
import { isEnglishSourceText, type FeedItemDetail, type FeedOfferDetail, type FeedQuestion } from "../lib/feed-view";
import { formatMinorUnits } from "../lib/bills";
import type { MissingFact } from "../lib/scenario";
import { api, ApiError, type PaymentRecord } from "../lib/tracker-api";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { feedCatalog } from "../lib/i18n/messages/feed";
import { BillLogo, billDate, billMoney, parseAmountInput } from "./bill-dashboard";
import type { FeedScreen } from "./feed-page";
import { FeedBadges, lastChecked } from "./feed-parts";
import { InlineRetryCard, SectionRowsSkeleton, useDelayedVisible } from "./loading-ui";

export const MISSING_FACT: Record<MissingFact, string> = {
  renewal_price: "The source does not give the price after the promotion.",
  billing_period: "The source does not say how often it is charged.",
  upfront_fees: "The source does not say whether there is a joining fee.",
  tax: "The source does not say whether tax is included.",
  same_currency: "Prices are in different currencies, so they are not compared.",
};

/** The bar and heading of a screen inside Feed. The heading takes focus when the screen opens. */
export function FeedScreenFrame({ title, eyebrow, onBack, children }: { title: string; eyebrow?: ReactNode; onBack: () => void; children: ReactNode }) {
  const common = useMessages();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    heading.current?.focus({ preventScroll: true });
  }, [title]);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A dialog gets Escape first, and a form keeps what is being typed.
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement) return;
      back.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="pulse-feed-screen">
      <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface pulse-feed-back" onClick={onBack}>
        <ArrowLeftIcon size={15} aria-hidden="true" />
        {common.actions.back}
      </button>
      {eyebrow}
      <h1 ref={heading} tabIndex={-1}>{title}</h1>
      {children}
    </div>
  );
}

export function FeedDetailView({
  id, billsKey, onBack, onOpen, onChanged,
}: {
  id: string;
  billsKey: string;
  onBack: () => void;
  onOpen: (screen: FeedScreen) => void;
  onChanged: () => void;
}) {
  const { locale } = useLocale();
  const ft = useCatalog(feedCatalog);
  const t = ft.detail;
  const common = useMessages();
  const [item, setItem] = useState<FeedItemDetail | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "missing">("loading");
  const [saveError, setSaveError] = useState("");
  const showSkeleton = useDelayedVisible(state === "loading" && !item, 250);

  const load = useCallback(async () => {
    setState("loading");
    try {
      setItem(await feedApi.detail(id));
      setState("ready");
    } catch (e) {
      setState(e instanceof ApiError && e.status === 404 ? "missing" : "error");
    }
  }, [id]);
  useEffect(() => void load(), [load, billsKey, locale]);

  if (!item) {
    return (
      <FeedScreenFrame title={state === "missing" ? t.unavailableTitle : ft.page.title} onBack={onBack}>
        {state === "missing" && <p className="pulse-page-sub">{t.unavailableSub}</p>}
        {state === "error" && <InlineRetryCard message={t.loadError} onRetry={() => void load()} />}
        {showSkeleton && <SectionRowsSkeleton rows={2} />}
      </FeedScreenFrame>
    );
  }

  const refresh = () => {
    onChanged();
    return load();
  };
  async function toggleSaved() {
    if (!item) return;
    const on = !item.saved;
    setSaveError("");
    setItem({ ...item, saved: on });
    try {
      await feedApi.setSaved(item.id, on);
      onChanged();
    } catch {
      setItem((now) => now && { ...now, saved: !on });
      setSaveError(on ? ft.page.saveCardFailed : ft.page.removeCardFailed);
    }
  }

  const { offer, comparison } = item;
  const expired = item.status === "expired";
  const showEnglishSourceLabel =
    locale === "th" &&
    item.type !== "bill_increase" &&
    item.type !== "what_if" &&
    isEnglishSourceText(item.headline, item.summary, item.whatChanged, offer?.termsNote);
  return (
    <FeedScreenFrame
      title={item.headline}
      onBack={onBack}
      eyebrow={
        <div className="pulse-feed-card-top">
          <BillLogo name={item.service.name} logo={item.service.logo} size="md" />
          <div>
            <span className="pulse-feed-service">{item.service.name}</span>
            <FeedBadges item={item} />
          </div>
        </div>
      }
    >
      {showEnglishSourceLabel && (
        <p className="pulse-feed-source-lang">{ft.badges.englishOriginal}</p>
      )}
      <p className="pulse-feed-lead">{item.summary}</p>
      {state === "error" && <InlineRetryCard message={t.refreshError} onRetry={() => void load()} />}
      {expired && <p className="pulse-feed-note" data-tone="warn">{t.offerEnded(offer?.validUntil ? billDate(offer.validUntil, locale) : null)}</p>}
      {!expired && offer && !offer.url && <p className="pulse-feed-note" data-tone="warn">{t.unconfirmedLink}</p>}

      {item.impact && !expired && (
        <section className="pulse-feed-impact" aria-label={t.whatItMeans}>
          <h2>{t.whatItMeans}</h2>
          <p>{item.impact}</p>
        </section>
      )}
      {item.reasons.length > 0 && !expired && (
        <section className="pulse-feed-impact" data-tone="muted" aria-label={t.eligibilityAria}>
          <h2>{t.whyNotFit}</h2>
          {item.reasons.map((reason) => <p key={reason}>{reason}</p>)}
        </section>
      )}

      {!expired && <FeedQuestionCard item={item} onAnswered={refresh} />}

      {item.increase && <IncreaseSection item={item} onOpen={onOpen} />}

      {(item.whatChanged || item.affectedPlans.length > 0) && (
        <section className="pulse-feed-section">
          <h2>{t.whatChanged}</h2>
          {item.whatChanged && <p>{item.whatChanged}</p>}
          {item.affectedPlans.length > 0 && <p><strong>{t.plansAffected}</strong> {item.affectedPlans.join(", ")}</p>}
        </section>
      )}

      {item.benefits && item.benefits.differences.length > 0 && (
        <section className="pulse-feed-section">
          <h2>{t.whatIsDifferent}</h2>
          {item.benefits.downgrade && <p className="pulse-feed-note" data-tone="warn">{offer ? t.downgradeOffer : t.downgradePlan}</p>}
          <table className="pulse-feed-table">
            <thead><tr><th scope="col">{t.benefitCol}</th><th scope="col">{offer ? t.yourPlanCol : t.beforeCol}</th><th scope="col">{offer ? t.thisPlanCol : t.afterCol}</th></tr></thead>
            <tbody>
              {item.benefits.differences.map((d) => (
                <tr key={d.key} data-worse={d.worse || undefined}>
                  <th scope="row">{ft.benefits[d.key as BenefitDifference["key"]]}</th>
                  <td>{d.from}</td>
                  <td>{d.to}{d.worse && <span className="pulse-feed-worse">{t.lessTag}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {offer && comparison && <ComparisonSection item={item} offer={offer} comparison={comparison} />}
      {offer && <TermsSection offer={offer} />}

      {(offer?.url && !expired && item.match !== "ineligible") && (
        <div className="pulse-feed-out">
          <a className="pulse-btn pulse-btn-accent" href={offer.url} target="_blank" rel="noopener noreferrer">
            {t.viewOffer}
            <ArrowSquareOutIcon size={17} weight="bold" aria-hidden="true" />
            <span className="pulse-sr-only">{t.viewOfferSr(offer.seller)}</span>
          </a>
          <p>{t.opensSellerHint(offer.seller)}</p>
        </div>
      )}
      {offer && !offer.url && <button type="button" className="pulse-btn pulse-btn-surface" disabled>{t.viewOffer}</button>}
      {offer && item.bill && !expired && !offer.provider && (
        <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => onOpen({ kind: "scenario", billId: item.bill!.id, offerId: item.id })}>
          {t.simulateSavings}
        </button>
      )}

      {(item.effectiveOn || item.publishedOn || item.source || item.lastCheckedAt) && (
        <section className="pulse-feed-section">
          <h2>{t.sourceHeading}</h2>
          <dl className="pulse-info-grid">
            {item.effectiveOn && <Fact label={t.takesEffect} value={billDate(item.effectiveOn, locale)} />}
            {item.publishedOn && <Fact label={t.published} value={billDate(item.publishedOn, locale)} />}
            {item.lastCheckedAt && <Fact label={t.lastChecked} value={lastChecked(item.lastCheckedAt, locale)} />}
          </dl>
          {item.source && (
            <a className="pulse-section-link" href={item.source.url} target="_blank" rel="noopener noreferrer">
              {item.source.name}{item.source.kind === "news" ? t.sourceNews : item.source.kind === "partner" ? t.sourcePartner : ""}
              <ArrowSquareOutIcon size={15} aria-hidden="true" />
              <span className="pulse-sr-only">{t.opensNewTabSr}</span>
            </a>
          )}
        </section>
      )}

      <div className="pulse-feed-actions">
        <button type="button" className="pulse-feed-tool" aria-pressed={item.saved} onClick={() => void toggleSaved()}>
          <BookmarkSimpleIcon size={19} weight={item.saved ? "fill" : "regular"} aria-hidden="true" />
          {item.saved ? ft.page.savedLabel : common.actions.save}
        </button>
      </div>
      <p role="status" className={saveError ? "pulse-feed-message" : "sr"}>{saveError}</p>
      <p className="pulse-feed-foot">{t.whyFoot(item.why)}</p>
    </FeedScreenFrame>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="pulse-info-cell"><dt>{label}</dt><dd>{value}</dd></div>;
}

function IncreaseSection({ item, onOpen }: { item: FeedItemDetail; onOpen: (screen: FeedScreen) => void }) {
  const { locale } = useLocale();
  const t = useCatalog(feedCatalog).detail;
  const common = useMessages();
  const increase = item.increase!;
  const billId = item.bill?.id;
  const [payments, setPayments] = useState<PaymentRecord[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    if (!billId) return;
    setFailed(false);
    try {
      const rows = (await (await api(`/subscriptions/${billId}/payments`)).json()) as unknown;
      setPayments(Array.isArray(rows) ? (rows as PaymentRecord[]) : []);
    } catch {
      setFailed(true);
    }
  }, [billId]);
  useEffect(() => void load(), [load]);

  return (
    <>
      <section className="pulse-feed-section">
        <h2>{t.theChange}</h2>
        <dl className="pulse-info-grid">
          <Fact label={billDate(increase.oldDate, locale)} value={billMoney(increase.oldMinor, increase.currency, locale)} />
          <Fact label={billDate(increase.newDate, locale)} value={billMoney(increase.newMinor, increase.currency, locale)} />
        </dl>
        <p><strong className="pulse-tabular">+{billMoney(increase.deltaMinor, increase.currency, locale)}</strong>{t.comparedWithBefore}</p>
        {increase.announcement && (
          <button type="button" className="pulse-section-link" onClick={() => onOpen({ kind: "item", id: increase.announcement!.id })}>
            {t.relatedAnnouncement(increase.announcement.headline)}
          </button>
        )}
      </section>
      <section className="pulse-feed-section">
        <h2>{t.paymentHistory}</h2>
        {failed && <InlineRetryCard message={t.paymentHistoryError} onRetry={() => void load()} />}
        {!payments && !failed && <p className="pulse-page-sub">{common.actions.loading}</p>}
        {payments && (
          <ul className="pulse-feed-history">
            {payments.slice(0, 12).map((p) => (
              <li key={p.id}>
                <span>{billDate(p.paidOn, locale)}</span>
                <strong className="pulse-tabular">{billMoney(p.amountInMinorUnits, p.currency, locale)}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function ComparisonSection({ item, offer, comparison }: { item: FeedItemDetail; offer: FeedOfferDetail; comparison: NonNullable<FeedItemDetail["comparison"]> }) {
  const { locale } = useLocale();
  const ft = useCatalog(feedCatalog);
  const t = ft.detail;
  const per = (period: "monthly" | "annual" | null) => (period === "annual" ? t.perYear : period === "monthly" ? t.perMonth : "");
  const { items, currency, monthlyDifference: difference } = comparison;
  if (item.match === "ineligible") return null;
  const included = item.type === "included_benefit";
  // No difference is shown until every cost that the offer replaces is known.
  const gap = items.length > 0 && difference === null && !included && !comparison.missing.includes("same_currency") && comparison.monthlyEquivalent !== null;
  const p12 = t.over12MonthsParts;
  return (
    <section className="pulse-feed-section">
      <h2>{items.length ? t.comparedHeading : t.costHeading}</h2>
      <table className="pulse-feed-table">
        <thead><tr><th scope="col">{t.costCol}</th><th scope="col">{t.monthCol}</th></tr></thead>
        <tbody>
          {items.map((line) => (
            <tr key={line.label}><th scope="row">{t.nowRow(line.label)}</th><td>{billMoney(line.amountInMinorUnits, line.currency, locale)}</td></tr>
          ))}
          {items.length > 1 && comparison.currentMonthly > 0 && !comparison.missing.includes("same_currency") && (
            <tr><th scope="row">{t.youPayNow}</th><td>{billMoney(comparison.currentMonthly, currency, locale)}</td></tr>
          )}
          <tr>
            <th scope="row">
              {included
                ? t.includedWith(offer.provider?.name ?? t.yourPlanFallback)
                : t.offerRow(item.service.name, offer.plan, offer.provider?.name ?? null, Boolean(offer.promo))}
            </th>
            <td>{comparison.monthlyEquivalent === null ? t.notStated : billMoney(comparison.monthlyEquivalent, currency, locale)}{offer.period === "annual" && comparison.monthlyEquivalent !== null ? "*" : ""}</td>
          </tr>
        </tbody>
        {difference !== null && !included && (
          <tfoot>
            <tr><th scope="row">{difference >= 0 ? t.estMonthlyDiff : t.extraMonthlyCost}</th><td>{difference > 0 ? "−" : ""}{billMoney(Math.abs(difference), currency, locale)}</td></tr>
          </tfoot>
        )}
      </table>
      {offer.period === "annual" && comparison.monthlyEquivalent !== null && (
        <p className="pulse-field-hint">{t.annualFootnote(billMoney(offer.ongoingMinor!, currency, locale))}</p>
      )}
      {comparison.introLabel && (
        <p>
          <strong>{t.promotionLabel}</strong> {comparison.introLabel}
          {offer.ongoingMinor !== null ? t.thenPrice(locale === "th" ? billMoney(offer.ongoingMinor, currency, locale) : formatMinorUnits(offer.ongoingMinor, currency), per(offer.period)) : ""}
          {locale === "en" ? "." : ""}
        </p>
      )}
      {comparison.difference12Months !== null && !included && comparison.offer12Months !== null && (
        <p>
          {p12.lead}<span className="pulse-tabular">{billMoney(comparison.current12Months, currency, locale)}</span>{p12.between}
          <span className="pulse-tabular">{billMoney(comparison.offer12Months, currency, locale)}</span>
          {comparison.difference12Months !== 0 ? (
            <>
              {p12.afterOffer}
              {comparison.difference12Months > 0 ? p12.lessPrefix : p12.morePrefix}
              <strong className="pulse-tabular">{billMoney(Math.abs(comparison.difference12Months), currency, locale)}</strong>
              {comparison.difference12Months > 0 ? p12.lessSuffix : p12.moreSuffix}
            </>
          ) : (
            locale === "en" ? p12.afterOffer : ""
          )}
          {locale === "en" ? "." : ""}
        </p>
      )}
      {comparison.commitmentBeyond12Months > 0 && (
        <p className="pulse-feed-note" data-tone="warn">{t.contractBeyond12(billMoney(comparison.commitmentBeyond12Months, currency, locale))}</p>
      )}
      {gap && <p className="pulse-feed-note">{t.replacesProviderGap(offer.provider?.name ?? t.providerFallback, item.questions.includes("internet_price"))}</p>}
      {comparison.missing.length > 0 && (
        <ul className="pulse-feed-missing">
          {comparison.missing.map((fact) => <li key={fact}>{ft.missingFacts[fact]}</li>)}
        </ul>
      )}
    </section>
  );
}

function TermsSection({ offer }: { offer: FeedOfferDetail }) {
  const { locale } = useLocale();
  const t = useCatalog(feedCatalog).detail;
  const per = (period: "monthly" | "annual" | null) => (period === "annual" ? t.perYear : period === "monthly" ? t.perMonth : "");
  const rows: [string, string][] = [];
  rows.push([t.soldBy, offer.seller]);
  if (offer.ongoingMinor !== null) rows.push([t.price, offer.ongoingMinor === 0 && offer.provider ? t.includedNoExtra : `${billMoney(offer.ongoingMinor, offer.currency, locale)} ${per(offer.period)}`.trim()]);
  rows.push([t.joiningFee, offer.upfrontMinor === null ? t.notStated : offer.upfrontMinor === 0 ? t.none : billMoney(offer.upfrontMinor, offer.currency, locale)]);
  rows.push([t.contract, offer.contractMonths === null ? t.notStated : offer.contractMonths === 0 ? t.none : t.contractMonths(offer.contractMonths)]);
  rows.push([t.tax, offer.taxIncluded === null ? t.notStated : offer.taxIncluded ? t.included : t.notIncluded]);
  const who = [
    offer.newSubscribersOnly ? t.newMembersOnly : offer.newSubscribersOnly === null ? t.notStated : "",
    offer.studentOnly ? t.students : "",
    offer.provider ? t.providerCustomers(offer.provider.name, offer.provider.plans.join(t.orWord)) : "",
  ].filter(Boolean).join(", ");
  rows.push([t.whoCanTake, who || t.anyone]);
  if (offer.validFrom) rows.push([t.starts, billDate(offer.validFrom, locale)]);
  rows.push([t.ends, offer.validUntil ? billDate(offer.validUntil, locale) : t.notStated]);
  return (
    <section className="pulse-feed-section">
      <h2>{t.termsHeading}</h2>
      <dl className="pulse-info-grid">{rows.map(([label, value]) => <Fact key={label} label={label} value={value} />)}</dl>
      {offer.termsNote && <p className="pulse-field-hint">{offer.termsNote}</p>}
    </section>
  );
}

const MEMBER = { yes: true, no: false } as const;

/** Asks only the next thing that would settle this card, and lets the user skip it. */
function FeedQuestionCard({ item, onAnswered }: { item: FeedItemDetail; onAnswered: () => Promise<void> }) {
  const q = useCatalog(feedCatalog).detail.question;
  const common = useMessages();
  const [skipped, setSkipped] = useState<readonly FeedQuestion[]>([]);
  const [settings, setSettings] = useState<FeedSettingsResponse | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answered, setAnswered] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useId();
  const question = item.questions.find((entry) => !skipped.includes(entry)) ?? null;
  const [editingPlan, setEditingPlan] = useState(false);
  const asked: FeedQuestion | null = editingPlan ? "plan" : question;
  const needsOptions = asked === "mobile_provider" || asked === "internet_provider" || asked === "membership";

  useEffect(() => {
    if (!needsOptions || settings) return;
    let live = true;
    feedApi.settings().then((s) => { if (live) setSettings(s); }, () => { if (live) setError(q.loadChoicesError); });
    return () => { live = false; };
  }, [needsOptions, settings, q.loadChoicesError]);
  useEffect(() => { setValue(""); setError(""); }, [asked]);

  async function send(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError("");
    try {
      await action();
      await onAnswered();
      setEditingPlan(false);
      setAnswered(done);
      heading.current?.focus({ preventScroll: true });
    } catch {
      setError(q.saveAnswerError);
    } finally {
      setBusy(false);
    }
  }
  const save = (patch: FeedPreferencePatch, done = q.answerSaved) => send(() => feedApi.saveSettings(patch), done);
  const skip = () => {
    if (editingPlan) setEditingPlan(false);
    else if (asked) setSkipped((all) => [...all, asked]);
  };

  const provider = item.offer?.provider;
  const plans = item.offer?.provider?.plans ?? [];
  const yesNo = (onPick: (answer: boolean) => void) => (
    <div className="pulse-feed-choices">
      {(["yes", "no"] as const).map((key) => (
        <button key={key} type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => onPick(MEMBER[key])}>{key === "yes" ? q.yes : q.no}</button>
      ))}
    </div>
  );
  const select = (label: string, options: readonly { key: string; name: string }[], onSave: (key: string) => void, extra: readonly { key: string; name: string }[] = []) => (
    <form className="pulse-feed-answer" onSubmit={(e: FormEvent) => { e.preventDefault(); if (value) onSave(value); }}>
      <label className="pulse-field" htmlFor={field}><span>{label}</span>
        <select id={field} className="pulse-select" value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">{q.chooseOne}</option>
          {[...options, ...extra].map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
        </select>
      </label>
      <button type="submit" className="pulse-btn pulse-btn-dark" disabled={!value || busy}>{common.actions.save}</button>
    </form>
  );
  const none = [{ key: "other", name: q.anotherProvider }, { key: "none", name: q.none }];

  let title = "";
  let body: ReactNode = null;
  switch (asked) {
    case "plan":
      title = q.whichPlan(item.service.name);
      body = item.bill && (
        <form className="pulse-feed-answer" onSubmit={(e) => { e.preventDefault(); if (value.trim()) void send(() => feedApi.confirmPlan(item.bill!.id, value.trim()), q.planConfirmed); }}>
          {item.planOptions.length > 0 && (
            <div className="pulse-feed-choices" role="group" aria-label={q.plansAria}>
              {item.planOptions.map((plan) => (
                <button key={plan} type="button" className="pulse-btn pulse-btn-surface" aria-pressed={plan === item.bill?.plan} disabled={busy}
                  onClick={() => void send(() => feedApi.confirmPlan(item.bill!.id, plan), q.planConfirmed)}>{plan}</button>
              ))}
            </div>
          )}
          <label className="pulse-field" htmlFor={field}><span>{q.anotherPlan}</span>
            <input id={field} className="pulse-input" maxLength={120} value={value} onChange={(e) => setValue(e.target.value)} placeholder={q.planPlaceholder} />
          </label>
          <button type="submit" className="pulse-btn pulse-btn-dark" disabled={!value.trim() || busy}>{common.actions.save}</button>
        </form>
      );
      break;
    case "prior_membership":
      title = q.priorMember(item.service.name);
      body = yesNo((answer) => void save({ priorServices: { [item.service.key]: answer } }));
      break;
    case "student":
      title = q.studentQuestion;
      body = <>{yesNo((answer) => void save({ student: answer }))}<p className="pulse-field-hint">{q.studentHint}</p></>;
      break;
    case "mobile_provider":
      title = q.mobileQuestion;
      body = settings && select(q.mobileLabel, settings.options.mobile, (key) => void save({ mobileProvider: key }), none);
      break;
    case "internet_provider":
      title = q.internetQuestion;
      body = settings && select(q.internetLabel, settings.options.internet, (key) => void save({ internetProvider: key }), none);
      break;
    case "membership":
      title = q.membershipQuestion;
      body = settings && yesNo((answer) => {
        const key = settings.options.memberships.find((m) => m.name === provider?.name)?.key;
        const others = settings.preferences.memberships.filter((m) => m !== key);
        if (answer && key) void save({ memberships: [...others, key] });
        else skip();
      });
      break;
    case "internet_plan":
      title = q.internetPlanQuestion(provider?.name ?? q.internetPlanFallback);
      body = select(q.internetPlanLabel, plans.map((p) => ({ key: p, name: p })), (plan) => void save({ internetPlan: plan === "other" ? q.anotherPlan : plan }), [{ key: "other", name: q.anotherPlan }]);
      break;
    case "internet_price":
      title = q.internetPriceQuestion;
      body = (
        <form className="pulse-feed-answer" onSubmit={(e) => {
          e.preventDefault();
          const minor = parseAmountInput(value);
          if (minor === null) setError(q.internetPriceError);
          else void save({ internetMonthlyMinor: minor });
        }}>
          <label className="pulse-field" htmlFor={field}><span>{q.internetPriceLabel}</span>
            <input id={field} className="pulse-input pulse-tabular" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
          <button type="submit" className="pulse-btn pulse-btn-dark" disabled={!value.trim() || busy}>{common.actions.save}</button>
        </form>
      );
      break;
  }

  const planLine = item.bill?.plan && !editingPlan;
  return (
    <>
      <p role="status" className={answered && !asked ? "pulse-feed-message" : "sr"}>{answered}</p>
      {asked && (
        <section className="pulse-feed-question" aria-labelledby={`${field}-q`}>
          <h2 id={`${field}-q`} ref={heading} tabIndex={-1}>{title}</h2>
          {body}
          {error && <p role="alert" className="pulse-feed-error">{error}</p>}
          <button type="button" className="pulse-section-link" disabled={busy} onClick={skip}>{editingPlan ? common.actions.cancel : common.actions.skip}</button>
        </section>
      )}
      {planLine && (
        <p className="pulse-feed-plan">
          {q.yourPlanPrefix}<strong>{item.bill!.plan}</strong>
          <button type="button" className="pulse-section-link" onClick={() => setEditingPlan(true)}>{q.changeBtn}</button>
          <button type="button" className="pulse-section-link" disabled={busy} onClick={() => void send(() => feedApi.confirmPlan(item.bill!.id, null), q.planCleared)}>{q.clearBtn}</button>
        </p>
      )}
    </>
  );
}
