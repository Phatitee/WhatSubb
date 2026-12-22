"use client";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeftIcon, ArrowSquareOutIcon, BookmarkSimpleIcon } from "@phosphor-icons/react";
import { feedApi, type FeedPreferencePatch, type FeedSettingsResponse } from "../lib/feed-api";
import type { BenefitDifference } from "../lib/feed";
import type { FeedItemDetail, FeedOfferDetail, FeedQuestion } from "../lib/feed-view";
import { formatMinorUnits } from "../lib/bills";
import type { MissingFact } from "../lib/scenario";
import { api, ApiError, type PaymentRecord } from "../lib/tracker-api";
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

const BENEFIT: Record<BenefitDifference["key"], string> = {
  screens: "Screens at once", quality: "Video quality", ads: "Ads", downloads: "Download devices", storageGb: "Storage (GB)", household: "Household",
};

/** The bar and heading of a screen inside Feed. The heading takes focus when the screen opens. */
export function FeedScreenFrame({ title, eyebrow, onBack, children }: { title: string; eyebrow?: ReactNode; onBack: () => void; children: ReactNode }) {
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
        Back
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
  useEffect(() => void load(), [load, billsKey]);

  if (!item) {
    return (
      <FeedScreenFrame title={state === "missing" ? "This card is no longer available" : "Feed"} onBack={onBack}>
        {state === "missing" && <p className="pulse-page-sub">Its source was withdrawn, or the bill it was about has changed.</p>}
        {state === "error" && <InlineRetryCard message="Couldn’t load this card." onRetry={() => void load()} />}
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
      setSaveError(on ? "Couldn’t save this card. Try again." : "Couldn’t remove this card. Try again.");
    }
  }

  const { offer, comparison } = item;
  const expired = item.status === "expired";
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
      <p className="pulse-feed-lead">{item.summary}</p>
      {state === "error" && <InlineRetryCard message="Couldn’t refresh this card." onRetry={() => void load()} />}
      {expired && <p className="pulse-feed-note" data-tone="warn">This offer has ended{offer?.validUntil ? ` (${billDate(offer.validUntil)})` : ""}. Its link is turned off.</p>}
      {!expired && offer && !offer.url && <p className="pulse-feed-note" data-tone="warn">Feed could not confirm this offer for a week, so its link is turned off.</p>}

      {item.impact && !expired && (
        <section className="pulse-feed-impact" aria-label="What it means for you">
          <h2>What it means for you</h2>
          <p>{item.impact}</p>
        </section>
      )}
      {item.reasons.length > 0 && !expired && (
        <section className="pulse-feed-impact" data-tone="muted" aria-label="Eligibility">
          <h2>Why it does not fit</h2>
          {item.reasons.map((reason) => <p key={reason}>{reason}</p>)}
        </section>
      )}

      {!expired && <FeedQuestionCard item={item} onAnswered={refresh} />}

      {item.increase && <IncreaseSection item={item} onOpen={onOpen} />}

      {(item.whatChanged || item.affectedPlans.length > 0) && (
        <section className="pulse-feed-section">
          <h2>What changed</h2>
          {item.whatChanged && <p>{item.whatChanged}</p>}
          {item.affectedPlans.length > 0 && <p><strong>Plans affected:</strong> {item.affectedPlans.join(", ")}</p>}
        </section>
      )}

      {item.benefits && item.benefits.differences.length > 0 && (
        <section className="pulse-feed-section">
          <h2>What is different</h2>
          {item.benefits.downgrade && <p className="pulse-feed-note" data-tone="warn">{offer ? "You would give something up. This is not the same plan for less." : "This plan gives you less than before."}</p>}
          <table className="pulse-feed-table">
            <thead><tr><th scope="col">Benefit</th><th scope="col">{offer ? "Your plan" : "Before"}</th><th scope="col">{offer ? "This plan" : "After"}</th></tr></thead>
            <tbody>
              {item.benefits.differences.map((d) => (
                <tr key={d.key} data-worse={d.worse || undefined}>
                  <th scope="row">{BENEFIT[d.key]}</th>
                  <td>{d.from}</td>
                  <td>{d.to}{d.worse && <span className="pulse-feed-worse"> Less</span>}</td>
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
            View offer
            <ArrowSquareOutIcon size={17} weight="bold" aria-hidden="true" />
            <span className="pulse-sr-only">on {offer.seller}, opens in a new tab</span>
          </a>
          <p>Opens {offer.seller}. WhatSubb never signs up, switches or cancels for you.</p>
        </div>
      )}
      {offer && !offer.url && <button type="button" className="pulse-btn pulse-btn-surface" disabled>View offer</button>}
      {offer && item.bill && !expired && !offer.provider && (
        <button type="button" className="pulse-btn pulse-btn-surface" onClick={() => onOpen({ kind: "scenario", billId: item.bill!.id, offerId: item.id })}>
          Simulate savings
        </button>
      )}

      {(item.effectiveOn || item.publishedOn || item.source || item.lastCheckedAt) && (
        <section className="pulse-feed-section">
          <h2>Source</h2>
          <dl className="pulse-info-grid">
            {item.effectiveOn && <Fact label="Takes effect" value={billDate(item.effectiveOn)} />}
            {item.publishedOn && <Fact label="Published" value={billDate(item.publishedOn)} />}
            {item.lastCheckedAt && <Fact label="Last checked" value={lastChecked(item.lastCheckedAt)} />}
          </dl>
          {item.source && (
            <a className="pulse-section-link" href={item.source.url} target="_blank" rel="noopener noreferrer">
              {item.source.name}{item.source.kind === "news" ? " (news report)" : item.source.kind === "partner" ? " (partner)" : ""}
              <ArrowSquareOutIcon size={15} aria-hidden="true" />
              <span className="pulse-sr-only">, opens in a new tab</span>
            </a>
          )}
        </section>
      )}

      <div className="pulse-feed-actions">
        <button type="button" className="pulse-feed-tool" aria-pressed={item.saved} onClick={() => void toggleSaved()}>
          <BookmarkSimpleIcon size={19} weight={item.saved ? "fill" : "regular"} aria-hidden="true" />
          {item.saved ? "Saved" : "Save"}
        </button>
      </div>
      <p role="status" className={saveError ? "pulse-feed-message" : "sr"}>{saveError}</p>
      <p className="pulse-feed-foot">Why am I seeing this? {item.why}</p>
    </FeedScreenFrame>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="pulse-info-cell"><dt>{label}</dt><dd>{value}</dd></div>;
}

function IncreaseSection({ item, onOpen }: { item: FeedItemDetail; onOpen: (screen: FeedScreen) => void }) {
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
        <h2>The change</h2>
        <dl className="pulse-info-grid">
          <Fact label={billDate(increase.oldDate)} value={billMoney(increase.oldMinor, increase.currency)} />
          <Fact label={billDate(increase.newDate)} value={billMoney(increase.newMinor, increase.currency)} />
        </dl>
        <p><strong className="pulse-tabular">+{billMoney(increase.deltaMinor, increase.currency)}</strong> compared with the payment before it.</p>
        {increase.announcement && (
          <button type="button" className="pulse-section-link" onClick={() => onOpen({ kind: "item", id: increase.announcement!.id })}>
            Related announcement: {increase.announcement.headline}
          </button>
        )}
      </section>
      <section className="pulse-feed-section">
        <h2>Payment history</h2>
        {failed && <InlineRetryCard message="Couldn’t load the payment history." onRetry={() => void load()} />}
        {!payments && !failed && <p className="pulse-page-sub">Loading…</p>}
        {payments && (
          <ul className="pulse-feed-history">
            {payments.slice(0, 12).map((p) => (
              <li key={p.id}>
                <span>{billDate(p.paidOn)}</span>
                <strong className="pulse-tabular">{billMoney(p.amountInMinorUnits, p.currency)}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

const per = (period: "monthly" | "annual" | null) => (period === "annual" ? "a year" : period === "monthly" ? "a month" : "");

function ComparisonSection({ item, offer, comparison }: { item: FeedItemDetail; offer: FeedOfferDetail; comparison: NonNullable<FeedItemDetail["comparison"]> }) {
  const { items, currency, monthlyDifference: difference } = comparison;
  if (item.match === "ineligible") return null;
  const included = item.type === "included_benefit";
  // No difference is shown until every cost that the offer replaces is known.
  const gap = items.length > 0 && difference === null && !included && !comparison.missing.includes("same_currency") && comparison.monthlyEquivalent !== null;
  return (
    <section className="pulse-feed-section">
      <h2>{items.length ? "Compared with what you pay" : "What it costs"}</h2>
      <table className="pulse-feed-table">
        <thead><tr><th scope="col">Cost</th><th scope="col">A month</th></tr></thead>
        <tbody>
          {items.map((line) => (
            <tr key={line.label}><th scope="row">{line.label} (now)</th><td>{billMoney(line.amountInMinorUnits, line.currency)}</td></tr>
          ))}
          {items.length > 1 && comparison.currentMonthly > 0 && !comparison.missing.includes("same_currency") && (
            <tr><th scope="row">You pay now</th><td>{billMoney(comparison.currentMonthly, currency)}</td></tr>
          )}
          <tr>
            <th scope="row">{included ? `Included with ${offer.provider?.name ?? "your plan"}` : `${item.service.name} ${offer.plan ?? "offer"}${offer.provider ? ` with ${offer.provider.name}` : ""}`}{offer.promo ? " after the promotion" : ""}</th>
            <td>{comparison.monthlyEquivalent === null ? "Not stated" : billMoney(comparison.monthlyEquivalent, currency)}{offer.period === "annual" && comparison.monthlyEquivalent !== null ? "*" : ""}</td>
          </tr>
        </tbody>
        {difference !== null && !included && (
          <tfoot>
            <tr><th scope="row">{difference >= 0 ? "Estimated monthly difference" : "Extra cost a month"}</th><td>{difference > 0 ? "−" : ""}{billMoney(Math.abs(difference), currency)}</td></tr>
          </tfoot>
        )}
      </table>
      {offer.period === "annual" && comparison.monthlyEquivalent !== null && (
        <p className="pulse-field-hint">* {billMoney(offer.ongoingMinor!, currency)} is charged once a year. The monthly figure only helps you compare.</p>
      )}
      {comparison.introLabel && <p><strong>Promotion:</strong> {comparison.introLabel}{offer.ongoingMinor !== null ? `, then ${formatMinorUnits(offer.ongoingMinor, currency)} ${per(offer.period)}` : ""}.</p>}
      {comparison.difference12Months !== null && !included && comparison.offer12Months !== null && (
        <p>
          Over 12 months: <span className="pulse-tabular">{billMoney(comparison.current12Months, currency)}</span> now,{" "}
          <span className="pulse-tabular">{billMoney(comparison.offer12Months, currency)}</span> with this offer
          {comparison.difference12Months !== 0 && <>, {comparison.difference12Months > 0 ? "an estimated " : "which is "}<strong className="pulse-tabular">{billMoney(Math.abs(comparison.difference12Months), currency)}</strong> {comparison.difference12Months > 0 ? "less" : "more"}</>}.
        </p>
      )}
      {comparison.commitmentBeyond12Months > 0 && (
        <p className="pulse-feed-note" data-tone="warn">The contract goes past 12 months. Another {billMoney(comparison.commitmentBeyond12Months, currency)} is due after that.</p>
      )}
      {gap && <p className="pulse-feed-note">This offer also replaces your {offer.provider?.name ?? "provider"} plan. {item.questions.includes("internet_price") ? "Add what you pay for it to see the difference." : "Without its price, there is no difference to show."}</p>}
      {comparison.missing.length > 0 && (
        <ul className="pulse-feed-missing">
          {comparison.missing.map((fact) => <li key={fact}>{MISSING_FACT[fact]}</li>)}
        </ul>
      )}
    </section>
  );
}

function TermsSection({ offer }: { offer: FeedOfferDetail }) {
  const rows: [string, string][] = [];
  rows.push(["Sold by", offer.seller]);
  if (offer.ongoingMinor !== null) rows.push(["Price", offer.ongoingMinor === 0 && offer.provider ? "Included at no extra cost" : `${billMoney(offer.ongoingMinor, offer.currency)} ${per(offer.period)}`.trim()]);
  rows.push(["Joining fee", offer.upfrontMinor === null ? "Not stated" : offer.upfrontMinor === 0 ? "None" : billMoney(offer.upfrontMinor, offer.currency)]);
  rows.push(["Contract", offer.contractMonths === null ? "Not stated" : offer.contractMonths === 0 ? "None" : `${offer.contractMonths} months`]);
  rows.push(["Tax", offer.taxIncluded === null ? "Not stated" : offer.taxIncluded ? "Included" : "Not included"]);
  const who = [
    offer.newSubscribersOnly ? "New members only" : offer.newSubscribersOnly === null ? "Not stated" : "",
    offer.studentOnly ? "Students" : "",
    offer.provider ? `${offer.provider.name} customers${offer.provider.plans.length ? ` (${offer.provider.plans.join(" or ")})` : ""}` : "",
  ].filter(Boolean).join(", ");
  rows.push(["Who can take it", who || "Anyone"]);
  if (offer.validFrom) rows.push(["Starts", billDate(offer.validFrom)]);
  rows.push(["Ends", offer.validUntil ? billDate(offer.validUntil) : "Not stated"]);
  return (
    <section className="pulse-feed-section">
      <h2>Terms</h2>
      <dl className="pulse-info-grid">{rows.map(([label, value]) => <Fact key={label} label={label} value={value} />)}</dl>
      {offer.termsNote && <p className="pulse-field-hint">{offer.termsNote}</p>}
    </section>
  );
}

const MEMBER = { yes: true, no: false } as const;

/** Asks only the next thing that would settle this card, and lets the user skip it. */
function FeedQuestionCard({ item, onAnswered }: { item: FeedItemDetail; onAnswered: () => Promise<void> }) {
  const [skipped, setSkipped] = useState<readonly FeedQuestion[]>([]);
  const [settings, setSettings] = useState<FeedSettingsResponse | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [answered, setAnswered] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const field = useId();
  const question = item.questions.find((q) => !skipped.includes(q)) ?? null;
  const [editingPlan, setEditingPlan] = useState(false);
  const asked: FeedQuestion | null = editingPlan ? "plan" : question;
  const needsOptions = asked === "mobile_provider" || asked === "internet_provider" || asked === "membership";

  useEffect(() => {
    if (!needsOptions || settings) return;
    let live = true;
    feedApi.settings().then((s) => { if (live) setSettings(s); }, () => { if (live) setError("Couldn’t load the choices. Try again from Feed settings."); });
    return () => { live = false; };
  }, [needsOptions, settings]);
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
      setError("Couldn’t save your answer. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const save = (patch: FeedPreferencePatch, done = "Answer saved. You can change it in Feed settings.") => send(() => feedApi.saveSettings(patch), done);
  const skip = () => {
    if (editingPlan) setEditingPlan(false);
    else if (asked) setSkipped((all) => [...all, asked]);
  };

  const provider = item.offer?.provider;
  const plans = item.offer?.provider?.plans ?? [];
  const yesNo = (onPick: (answer: boolean) => void) => (
    <div className="pulse-feed-choices">
      {(["yes", "no"] as const).map((key) => (
        <button key={key} type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => onPick(MEMBER[key])}>{key === "yes" ? "Yes" : "No"}</button>
      ))}
    </div>
  );
  const select = (label: string, options: readonly { key: string; name: string }[], onSave: (key: string) => void, extra: readonly { key: string; name: string }[] = []) => (
    <form className="pulse-feed-answer" onSubmit={(e: FormEvent) => { e.preventDefault(); if (value) onSave(value); }}>
      <label className="pulse-field" htmlFor={field}><span>{label}</span>
        <select id={field} className="pulse-select" value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="">Choose one</option>
          {[...options, ...extra].map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
        </select>
      </label>
      <button type="submit" className="pulse-btn pulse-btn-dark" disabled={!value || busy}>Save</button>
    </form>
  );
  const none = [{ key: "other", name: "Another provider" }, { key: "none", name: "None" }];

  let title = "";
  let body: ReactNode = null;
  switch (asked) {
    case "plan":
      title = `Which ${item.service.name} plan do you have?`;
      body = item.bill && (
        <form className="pulse-feed-answer" onSubmit={(e) => { e.preventDefault(); if (value.trim()) void send(() => feedApi.confirmPlan(item.bill!.id, value.trim()), "Plan confirmed. Your bill was not changed."); }}>
          {item.planOptions.length > 0 && (
            <div className="pulse-feed-choices" role="group" aria-label="Plans">
              {item.planOptions.map((plan) => (
                <button key={plan} type="button" className="pulse-btn pulse-btn-surface" aria-pressed={plan === item.bill?.plan} disabled={busy}
                  onClick={() => void send(() => feedApi.confirmPlan(item.bill!.id, plan), "Plan confirmed. Your bill was not changed.")}>{plan}</button>
              ))}
            </div>
          )}
          <label className="pulse-field" htmlFor={field}><span>Another plan</span>
            <input id={field} className="pulse-input" maxLength={120} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Plan name on your bill" />
          </label>
          <button type="submit" className="pulse-btn pulse-btn-dark" disabled={!value.trim() || busy}>Save</button>
        </form>
      );
      break;
    case "prior_membership":
      title = `Have you been a ${item.service.name} member before?`;
      body = yesNo((answer) => void save({ priorServices: { [item.service.key]: answer } }));
      break;
    case "student":
      title = "Are you a student right now?";
      body = <>{yesNo((answer) => void save({ student: answer }))}<p className="pulse-field-hint">Feed never asks for a student card. The provider checks that itself.</p></>;
      break;
    case "mobile_provider":
      title = "Which mobile network do you use?";
      body = settings && select("Mobile network", settings.options.mobile, (key) => void save({ mobileProvider: key }), none);
      break;
    case "internet_provider":
      title = "Who provides your home internet?";
      body = settings && select("Home internet", settings.options.internet, (key) => void save({ internetProvider: key }), none);
      break;
    case "membership":
      title = "Do you have this membership?";
      body = settings && yesNo((answer) => {
        const key = settings.options.memberships.find((m) => m.name === provider?.name)?.key;
        const others = settings.preferences.memberships.filter((m) => m !== key);
        if (answer && key) void save({ memberships: [...others, key] });
        else skip();
      });
      break;
    case "internet_plan":
      title = `Which ${provider?.name ?? "home internet"} plan do you have?`;
      body = select("Internet plan", plans.map((p) => ({ key: p, name: p })), (plan) => void save({ internetPlan: plan === "other" ? "Another plan" : plan }), [{ key: "other", name: "Another plan" }]);
      break;
    case "internet_price":
      title = "What do you pay for home internet a month?";
      body = (
        <form className="pulse-feed-answer" onSubmit={(e) => {
          e.preventDefault();
          const minor = parseAmountInput(value);
          if (minor === null) setError("Enter an amount like 599 or 599.50.");
          else void save({ internetMonthlyMinor: minor });
        }}>
          <label className="pulse-field" htmlFor={field}><span>Monthly price (THB)</span>
            <input id={field} className="pulse-input pulse-tabular" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
          <button type="submit" className="pulse-btn pulse-btn-dark" disabled={!value.trim() || busy}>Save</button>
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
          <button type="button" className="pulse-section-link" disabled={busy} onClick={skip}>{editingPlan ? "Cancel" : "Skip"}</button>
        </section>
      )}
      {planLine && (
        <p className="pulse-feed-plan">
          Your plan: <strong>{item.bill!.plan}</strong>
          <button type="button" className="pulse-section-link" onClick={() => setEditingPlan(true)}>Change</button>
          <button type="button" className="pulse-section-link" disabled={busy} onClick={() => void send(() => feedApi.confirmPlan(item.bill!.id, null), "Plan cleared.")}>Clear</button>
        </p>
      )}
    </>
  );
}
