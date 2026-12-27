"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowSquareOutIcon, QrCodeIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { parseMinorUnits } from "../lib/bills";
import { sharingRule } from "../lib/sharing-rules";
import { shareMoney, splitSummary, type Money, type ShareStatus } from "../lib/splits";
import {
  loadSplitView,
  saveThbTotal,
  setShareStatus,
  splitError,
  updateCurrentPeriod,
  type SplitCollection,
  type SplitShare,
  type SplitView,
} from "../lib/splits-api";
import { ApiError, type TrackerBill } from "../lib/tracker-api";
import { formatDate, formatDayMonth } from "../lib/i18n";
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { receiptsCatalog } from "../lib/i18n/messages/receipts";
import { billMoney } from "./bill-dashboard";
import { ActionLabel, InlineRetryCard, SectionRowsSkeleton, useDelayedVisible, useSlowWait } from "./loading-ui";
import { PromptPayDialog } from "./promptpay";
import { ShareQrDialog } from "./split-qr";
import { SplitSetupDialog } from "./split-setup";

const STATUS_BADGE: Record<ShareStatus, string> = {
  unpaid: "pulse-badge-warn",
  paid: "pulse-badge-paid",
  skipped: "pulse-badge-soft",
};

type Open = { kind: "setup" } | { kind: "promptpay"; then: Qr | null } | Qr;
type Qr = { kind: "qr"; shareId: string; friend: string };

/**
 * Splitting this bill with friends. It loads per bill on its own, so it never depends on the
 * account's shared lists, and it shows the owner's share beside the bill without changing it.
 */
export function BillSplitCard({ bill, disabled }: { bill: TrackerBill; disabled?: boolean }) {
  const { locale } = useLocale();
  const t = useCatalog(receiptsCatalog).split;
  const common = useMessages();
  const [view, setView] = useState<SplitView | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error" | "off">("loading");
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [baht, setBaht] = useState("");
  const [editBaht, setEditBaht] = useState(false);
  const request = useRef(0);
  const showSkeleton = useDelayedVisible(state === "loading", 250);
  const slowWait = useSlowWait(state === "loading", 5000);

  const moneyText = ({ amountInMinorUnits, currency }: Money) => billMoney(amountInMinorUnits, currency, locale);
  const totals = (items: Money[], currency: Money["currency"]) =>
    items.length ? items.map(moneyText).join(" + ") : billMoney(0, currency, locale);
  const shortDate = (iso: string) => formatDayMonth(iso, locale);
  const fullDate = (iso: string) => formatDate(iso, locale);
  const statusLabel = (s: ShareStatus) => common.status[s];

  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const next = await loadSplitView(bill.id);
      if (mine !== request.current) return;
      setView(next);
      setState("ready");
    } catch (err) {
      if (mine !== request.current) return;
      // The web app can be newer than the API for a short time: leave the section out.
      setState(err instanceof ApiError && err.status === 404 ? "off" : "error");
    }
  }, [bill.id]);
  // Marking the bill paid or editing it can change what the split offers.
  useEffect(() => {
    void load();
  }, [load, bill.version]);

  const stale = (message: string) => {
    setOpen(null);
    setNotice("");
    setError(message);
    void load();
  };

  async function run(key: string, action: () => Promise<SplitView>, done: string, fallback: string) {
    if (busy) return false;
    setBusy(key);
    setError("");
    setNotice("");
    try {
      const next = await action();
      request.current += 1;
      setView(next);
      setNotice(done);
      return true;
    } catch (err) {
      const failed = splitError(err, fallback, locale);
      if (failed.stale) stale(failed.message);
      else setError(failed.message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  const change = (share: SplitShare, status: ShareStatus) => {
    const friend = share.name ?? t.removedFriend;
    const done = status === "paid" ? t.markedPaid(friend) : status === "skipped" ? t.markedSkipped(friend) : t.markedUnpaid(friend);
    void run(share.id, () => setShareStatus(bill.id, share.id, status), done, t.updateShareFailed);
  };

  if (state === "off") return null;
  if (state !== "ready" || !view) {
    return (
      <div className="pulse-card" aria-busy={state === "loading"}>
        <h3 className="pulse-section-title">{t.title}</h3>
        {state === "error" ? (
          <InlineRetryCard message={t.loadError} retrying={false} onRetry={() => { setState("loading"); void load(); }} />
        ) : showSkeleton ? (
          <SectionRowsSkeleton rows={2} testId="split-skeleton" slowWait={slowWait} slowLabel={t.stillLoading} />
        ) : null}
      </div>
    );
  }

  const { settings, promptPay } = view;
  const { current, carried, carriedTotal, yours, collected, outstanding } = splitSummary(view.collections);
  const waiting = current?.shares.filter(share => share.status === "unpaid") ?? [];
  const earlierNames = carried.map(({ collection, share }) =>
    `${share.name ?? t.removedFriend} (${shortDate(collection.dueDate)})`,
  );
  const canStart = view.amountToSplit !== null;
  const rule = sharingRule(bill, locale);
  const showQr = (share: SplitShare) => {
    const qr: Qr = { kind: "qr", shareId: share.id, friend: share.name ?? t.removedFriend };
    setNotice("");
    setError("");
    setOpen(promptPay.profile ? qr : { kind: "promptpay", then: qr });
  };
  const needsBaht = (collection: SplitCollection) => collection.currency !== "THB" && collection.thbAmountInMinorUnits === null;

  const row = (collection: SplitCollection, share: SplitShare, earlier: boolean) => {
    const friend = share.name ?? t.removedFriend;
    const about = earlier ? `${friend}, ${shortDate(collection.dueDate)}` : friend;
    const waiting = disabled || busy !== null;
    const sLabel = statusLabel(share.status);
    return (
      <li key={share.id} className="pulse-split-line" data-share={share.id}>
        <div>
          <strong>{friend}</strong>
          <small className="pulse-tabular">
            {moneyText(shareMoney(collection, share))}
            {share.thbAmountInMinorUnits !== null && ` (${billMoney(share.amountInMinorUnits, collection.currency, locale)})`}
            {earlier && t.fromDate(fullDate(collection.dueDate))}
          </small>
        </div>
        <span className={`pulse-badge ${STATUS_BADGE[share.status]}`}>{sLabel}</span>
        <div className="pulse-split-actions">
          {share.status === "unpaid" ? (
            <>
              {promptPay.available && share.name !== null && !needsBaht(collection) && (
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-dark" disabled={waiting} aria-label={t.showQrAria(about)} onClick={() => showQr(share)}>
                  <QrCodeIcon size={15} aria-hidden="true" />
                  QR
                </button>
              )}
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={waiting} aria-label={t.markPaidAria(about)} onClick={() => change(share, "paid")}>
                <ActionLabel idle={t.markPaidBtn} busy={common.actions.saving} isBusy={busy === share.id} />
              </button>
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-ghost" disabled={waiting} aria-label={t.skipAria(about)} onClick={() => change(share, "skipped")}>
                {common.actions.skip}
              </button>
            </>
          ) : (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={waiting} aria-label={t.undoStatusAria(locale === "en" ? sLabel.toLowerCase() : sLabel, about)} onClick={() => change(share, "unpaid")}>
              <ActionLabel idle={common.actions.undo} busy={common.actions.saving} isBusy={busy === share.id} />
            </button>
          )}
        </div>
      </li>
    );
  };

  const settled = view.collections.slice(1).filter((c) => c.shares.some((share) => share.status !== "unpaid"));

  async function saveBaht(event: React.FormEvent) {
    event.preventDefault();
    if (!current) return;
    const amount = parseMinorUnits(baht);
    if (!amount) {
      setNotice("");
      setError(t.enterBahtError);
      return;
    }
    const ok = await run("thb", () => saveThbTotal(bill.id, current.id, amount), t.bahtSaved, t.bahtSaveFailed);
    if (ok) {
      setEditBaht(false);
      setBaht("");
    }
  }

  return (
    <section className="pulse-card pulse-split" aria-labelledby="split-heading">
      <div className="pulse-section-head">
        <div>
          <h3 id="split-heading" className="pulse-section-title">{t.title}</h3>
          <p className="pulse-section-sub">
            {settings && view.active
              ? t.peopleSplit(settings.members.length + 1, settings.mode === "equal")
              : view.collections.length
                ? t.stoppedSub
                : t.startSub}
          </p>
        </div>
        {(canStart || view.active) && (
          <button
            type="button"
            className={`pulse-btn pulse-btn-sm ${view.active ? "pulse-btn-surface" : "pulse-btn-dark"}`}
            disabled={disabled || busy !== null}
            onClick={() => { setNotice(""); setError(""); setOpen({ kind: "setup" }); }}
          >
            <UsersThreeIcon size={15} aria-hidden="true" />
            {view.active ? t.editSplit : t.splitThisBill}
          </button>
        )}
      </div>
      {!canStart && !view.active && !view.collections.length && (
        <p className="pulse-section-sub">{t.onlyActiveWithDate}</p>
      )}

      {notice && <p role="status" className="pulse-banner pulse-banner-notice">{notice}</p>}
      {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
      {view.amountsNeedReview && view.active && (
        <p className="pulse-banner pulse-banner-alert">
          {t.amountsNeedReview(billMoney(view.amountToSplit ?? 0, bill.currency, locale))}
        </p>
      )}

      {current && yours && (
        <>
          <dl className="pulse-info-grid pulse-split-figures">
            <div className="pulse-info-cell">
              <dt>{t.yourShare}</dt>
              <dd className="pulse-tabular">{moneyText(yours)}</dd>
            </div>
            <div className="pulse-info-cell">
              <dt>{t.collected}</dt>
              <dd className="pulse-tabular">{totals(collected, yours.currency)}</dd>
            </div>
            <div className="pulse-info-cell">
              <dt>{t.outstanding}</dt>
              <dd className="pulse-tabular">{totals(outstanding, yours.currency)}</dd>
            </div>
          </dl>
          {(waiting.length > 0 || carried.length > 0) && (
            <div className="pulse-split-owing">
              {waiting.length > 0 && <p className="pulse-split-waiting">{t.waitingNow(waiting.map(share => share.name ?? t.removedFriend).join(", "))}</p>}
              {carried.length > 0 && (
                <p className="pulse-split-waiting">{t.waitingEarlier(earlierNames.join(", "))}</p>
              )}
            </div>
          )}
          <div>
            <h4 className="pulse-split-period">
              <span>{t.chargeOnPrefix}<time dateTime={current.dueDate}>{fullDate(current.dueDate)}</time></span>
              <span className="pulse-tabular">
                {billMoney(current.amountInMinorUnits, current.currency, locale)}
                {current.thbAmountInMinorUnits !== null && ` · ${billMoney(current.thbAmountInMinorUnits, "THB", locale)}`}
              </span>
            </h4>
            {current.currency !== "THB" && (
              needsBaht(current) || editBaht ? (
                <form className="pulse-split-baht" onSubmit={(event) => void saveBaht(event)} noValidate>
                  <label className="pulse-field">
                    <span>{t.bahtLabel}</span>
                    <input className="pulse-input" name="thbAmount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={baht} onChange={(event) => setBaht(event.target.value)} />
                    <small className="pulse-field-hint">
                      {t.bahtHint}
                    </small>
                  </label>
                  <button type="submit" className="pulse-btn pulse-btn-sm pulse-btn-dark" disabled={disabled || busy !== null}>
                    <ActionLabel idle={t.saveAmount} busy={common.actions.saving} isBusy={busy === "thb"} />
                  </button>
                </form>
              ) : (
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-ghost" onClick={() => setEditBaht(true)}>
                  {t.changeBahtAmount}
                </button>
              )
            )}
            {view.canUpdateCurrent && (
              <div className="pulse-banner pulse-banner-notice pulse-split-update">
                <span>{t.periodChangedBanner}</span>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-surface"
                  disabled={disabled || busy !== null}
                  onClick={() => void run("update", () => updateCurrentPeriod(bill.id, current.id), t.periodUpdatedNotice, t.periodUpdateFailed)}
                >
                  <ActionLabel idle={t.updateThisPeriod} busy={t.updating} isBusy={busy === "update"} />
                </button>
              </div>
            )}
            <ul className="pulse-split-list" aria-label={t.sharesThisPeriodAria}>
              {current.shares.map((share) => row(current, share, false))}
            </ul>
          </div>
        </>
      )}

      {carried.length > 0 && (
        <div>
          <h4 className="pulse-split-period">
            <span>{t.carriedHeading}</span>
            <span className="pulse-tabular">{totals(carriedTotal, "THB")}</span>
          </h4>
          <p className="pulse-field-hint">{t.carriedHint}</p>
          <ul className="pulse-split-list" aria-label={t.carriedAria}>
            {carried.map(({ collection, share }) => row(collection, share, true))}
          </ul>
        </div>
      )}

      {settled.length > 0 && (
        <details className="pulse-split-past">
          <summary>{t.pastPeriods}</summary>
          {settled.map((collection) => (
            <div key={collection.id}>
              <h4 className="pulse-split-period">
                <span>{fullDate(collection.dueDate)}</span>
                <span className="pulse-tabular">{billMoney(collection.amountInMinorUnits, collection.currency, locale)}</span>
              </h4>
              <ul className="pulse-split-list" aria-label={t.settledAria(fullDate(collection.dueDate))}>
                {collection.shares.filter((share) => share.status !== "unpaid").map((share) => row(collection, share, true))}
              </ul>
            </div>
          ))}
        </details>
      )}

      {view.active && view.next && !view.amountsNeedReview && (
        <p className="pulse-section-sub">
          {t.nextStartsLine(Boolean(current), fullDate(view.next.createsOn), fullDate(view.next.dueDate))}
        </p>
      )}
      {(view.active || current) && (
        promptPay.available ? (
          <div className="pulse-split-line pulse-split-pay">
            <div>
              <strong>{t.promptPayHeading}</strong>
              <small className="pulse-tabular">{promptPay.profile ? `${promptPay.profile.masked} · ${promptPay.profile.displayName}` : t.promptPayEmptyHint}</small>
            </div>
            <div className="pulse-split-actions">
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" aria-label={promptPay.profile ? t.changePromptPayAria : t.addPromptPayAria} onClick={() => setOpen({ kind: "promptpay", then: null })}>
                {promptPay.profile ? t.changeBtn : common.actions.add}
              </button>
            </div>
          </div>
        ) : (
          <p className="pulse-section-sub">{t.qrUnavailable}</p>
        )
      )}
      <p className="pulse-split-rule">
        {rule ? (
          <>
            {rule.text}{" "}
            <a href={rule.url} target="_blank" rel="noopener noreferrer">
              {rule.source}
              <ArrowSquareOutIcon size={12} aria-hidden="true" />
              <span className="sr">{t.opensNewTabSr}</span>
            </a>
          </>
        ) : (
          t.defaultTermsNote
        )}
        {(view.active || current) && t.recordsOnlyNote}
      </p>

      {open?.kind === "setup" && (
        <SplitSetupDialog
          bill={bill}
          view={view}
          onClose={() => setOpen(null)}
          onSaved={(next, message) => {
            request.current += 1;
            setView(next);
            setNotice(message);
          }}
          onStale={stale}
        />
      )}
      {open?.kind === "promptpay" && (
        <PromptPayDialog
          profile={promptPay.profile}
          onClose={() => setOpen((now) => (now?.kind === "promptpay" ? null : now))}
          onSaved={(next) => {
            setView((now) => now && { ...now, promptPay: next });
            // Go on to the QR the owner asked for before the number was saved.
            if (open.then) setOpen(open.then);
            else setNotice(t.promptPaySaved);
          }}
        />
      )}
      {open?.kind === "qr" && (
        <ShareQrDialog billId={bill.id} shareId={open.shareId} friend={open.friend} onClose={() => setOpen(null)} onStale={stale} />
      )}
    </section>
  );
}
