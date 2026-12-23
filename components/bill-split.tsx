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
import { billMoney } from "./bill-dashboard";
import { ActionLabel, InlineRetryCard, SectionRowsSkeleton, useDelayedVisible, useSlowWait } from "./loading-ui";
import { PromptPayDialog } from "./promptpay";
import { ShareQrDialog } from "./split-qr";
import { SplitSetupDialog } from "./split-setup";

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const fullDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const date = (iso: string, format = day) => format.format(new Date(iso + "T00:00:00Z"));

const text = ({ amountInMinorUnits, currency }: Money) => billMoney(amountInMinorUnits, currency);
const totals = (items: Money[], currency: Money["currency"]) =>
  items.length ? items.map(text).join(" + ") : billMoney(0, currency);

const STATUS: Record<ShareStatus, { label: string; badge: string }> = {
  unpaid: { label: "Unpaid", badge: "pulse-badge-warn" },
  paid: { label: "Paid", badge: "pulse-badge-paid" },
  skipped: { label: "Skipped", badge: "pulse-badge-soft" },
};

type Open = { kind: "setup" } | { kind: "promptpay"; then: Qr | null } | Qr;
type Qr = { kind: "qr"; shareId: string; friend: string };

/**
 * Splitting this bill with friends. It loads per bill on its own, so it never depends on the
 * account's shared lists, and it shows the owner's share beside the bill without changing it.
 */
export function BillSplitCard({ bill, disabled }: { bill: TrackerBill; disabled?: boolean }) {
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
      const failed = splitError(err, fallback);
      if (failed.stale) stale(failed.message);
      else setError(failed.message);
      return false;
    } finally {
      setBusy(null);
    }
  }

  const change = (share: SplitShare, status: ShareStatus) => {
    const friend = share.name ?? "Removed friend";
    const done = status === "paid" ? `${friend} marked as paid.` : status === "skipped" ? `${friend} skipped for this period.` : `${friend} is unpaid again.`;
    void run(share.id, () => setShareStatus(bill.id, share.id, status), done, "Couldn’t update that share. Try again.");
  };

  if (state === "off") return null;
  if (state !== "ready" || !view) {
    return (
      <div className="pulse-card" aria-busy={state === "loading"}>
        <h3 className="pulse-section-title">Split with friends</h3>
        {state === "error" ? (
          <InlineRetryCard message="Couldn’t load how this bill is split." retrying={false} onRetry={() => { setState("loading"); void load(); }} />
        ) : showSkeleton ? (
          <SectionRowsSkeleton rows={2} testId="split-skeleton" slowWait={slowWait} slowLabel="Still loading the split…" />
        ) : null}
      </div>
    );
  }

  const { settings, promptPay } = view;
  const { current, carried, carriedTotal, yours, collected, outstanding } = splitSummary(view.collections);
  const canStart = view.amountToSplit !== null;
  const rule = sharingRule(bill);
  const showQr = (share: SplitShare) => {
    const qr: Qr = { kind: "qr", shareId: share.id, friend: share.name ?? "Removed friend" };
    setNotice("");
    setError("");
    setOpen(promptPay.profile ? qr : { kind: "promptpay", then: qr });
  };
  const needsBaht = (collection: SplitCollection) => collection.currency !== "THB" && collection.thbAmountInMinorUnits === null;

  const row = (collection: SplitCollection, share: SplitShare, earlier: boolean) => {
    const friend = share.name ?? "Removed friend";
    const about = earlier ? `${friend}, ${date(collection.dueDate)}` : friend;
    const waiting = disabled || busy !== null;
    return (
      <li key={share.id} className="pulse-split-line" data-share={share.id}>
        <div>
          <strong>{friend}</strong>
          <small className="pulse-tabular">
            {text(shareMoney(collection, share))}
            {share.thbAmountInMinorUnits !== null && ` (${billMoney(share.amountInMinorUnits, collection.currency)})`}
            {earlier && ` · from ${date(collection.dueDate, fullDay)}`}
          </small>
        </div>
        <span className={`pulse-badge ${STATUS[share.status].badge}`}>{STATUS[share.status].label}</span>
        <div className="pulse-split-actions">
          {share.status === "unpaid" ? (
            <>
              {promptPay.available && share.name !== null && !needsBaht(collection) && (
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-dark" disabled={waiting} aria-label={`Show QR for ${about}`} onClick={() => showQr(share)}>
                  <QrCodeIcon size={15} aria-hidden="true" />
                  QR
                </button>
              )}
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={waiting} aria-label={`Mark ${about} as paid`} onClick={() => change(share, "paid")}>
                <ActionLabel idle="Mark paid" busy="Saving…" isBusy={busy === share.id} />
              </button>
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-ghost" disabled={waiting} aria-label={`Skip ${about}`} onClick={() => change(share, "skipped")}>
                Skip
              </button>
            </>
          ) : (
            <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" disabled={waiting} aria-label={`Undo ${STATUS[share.status].label.toLowerCase()} for ${about}`} onClick={() => change(share, "unpaid")}>
              <ActionLabel idle="Undo" busy="Saving…" isBusy={busy === share.id} />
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
      setError("Enter the baht amount to collect.");
      return;
    }
    const ok = await run("thb", () => saveThbTotal(bill.id, current.id, amount), "Baht amount saved.", "Couldn’t save the baht amount. Try again.");
    if (ok) {
      setEditBaht(false);
      setBaht("");
    }
  }

  return (
    <section className="pulse-card pulse-split" aria-labelledby="split-heading">
      <div className="pulse-section-head">
        <div>
          <h3 id="split-heading" className="pulse-section-title">Split with friends</h3>
          <p className="pulse-section-sub">
            {settings && view.active
              ? `${settings.members.length + 1} people, ${settings.mode === "equal" ? "split equally" : "custom amounts"}`
              : view.collections.length
                ? "Stopped. Past periods are kept."
                : "Share the cost and keep track of who has paid you back."}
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
            {view.active ? "Edit split" : "Split this bill"}
          </button>
        )}
      </div>
      {!canStart && !view.active && !view.collections.length && (
        <p className="pulse-section-sub">Only an active bill with a billing date can be split.</p>
      )}

      {notice && <p role="status" className="pulse-banner pulse-banner-notice">{notice}</p>}
      {error && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
      {view.amountsNeedReview && view.active && (
        <p className="pulse-banner pulse-banner-alert">
          The bill is now {billMoney(view.amountToSplit ?? 0, bill.currency)}, so your custom amounts no longer add up. Edit the split to
          start the next period.
        </p>
      )}

      {current && yours && (
        <>
          <dl className="pulse-info-grid pulse-split-figures">
            <div className="pulse-info-cell">
              <dt>Your share</dt>
              <dd className="pulse-tabular">{text(yours)}</dd>
            </div>
            <div className="pulse-info-cell">
              <dt>Collected</dt>
              <dd className="pulse-tabular">{totals(collected, yours.currency)}</dd>
            </div>
            <div className="pulse-info-cell">
              <dt>Outstanding</dt>
              <dd className="pulse-tabular">{totals(outstanding, yours.currency)}</dd>
            </div>
          </dl>
          <div>
            <h4 className="pulse-split-period">
              <span>Charge on <time dateTime={current.dueDate}>{date(current.dueDate, fullDay)}</time></span>
              <span className="pulse-tabular">
                {billMoney(current.amountInMinorUnits, current.currency)}
                {current.thbAmountInMinorUnits !== null && ` · ${billMoney(current.thbAmountInMinorUnits, "THB")}`}
              </span>
            </h4>
            {current.currency !== "THB" && (
              needsBaht(current) || editBaht ? (
                <form className="pulse-split-baht" onSubmit={(event) => void saveBaht(event)} noValidate>
                  <label className="pulse-field">
                    <span>Baht amount to collect for the whole bill</span>
                    <input className="pulse-input" name="thbAmount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={baht} onChange={(event) => setBaht(event.target.value)} />
                    <small className="pulse-field-hint">
                      PromptPay is in baht only. WhatSubb doesn’t convert money, so enter what you were charged.
                    </small>
                  </label>
                  <button type="submit" className="pulse-btn pulse-btn-sm pulse-btn-dark" disabled={disabled || busy !== null}>
                    <ActionLabel idle="Save amount" busy="Saving…" isBusy={busy === "thb"} />
                  </button>
                </form>
              ) : (
                <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-ghost" onClick={() => setEditBaht(true)}>
                  Change baht amount
                </button>
              )
            )}
            {view.canUpdateCurrent && (
              <div className="pulse-banner pulse-banner-notice pulse-split-update">
                <span>The bill or the split changed. This period still has its original amounts.</span>
                <button
                  type="button"
                  className="pulse-btn pulse-btn-sm pulse-btn-surface"
                  disabled={disabled || busy !== null}
                  onClick={() => void run("update", () => updateCurrentPeriod(bill.id, current.id), "This period was updated. Shares already paid stay the same.", "Couldn’t update this period. Try again.")}
                >
                  <ActionLabel idle="Update this period" busy="Updating…" isBusy={busy === "update"} />
                </button>
              </div>
            )}
            <ul className="pulse-split-list" aria-label="Shares this period">
              {current.shares.map((share) => row(current, share, false))}
            </ul>
          </div>
        </>
      )}

      {carried.length > 0 && (
        <div>
          <h4 className="pulse-split-period">
            <span>Carried from earlier periods</span>
            <span className="pulse-tabular">{totals(carriedTotal, "THB")}</span>
          </h4>
          <p className="pulse-field-hint">Still unpaid. Counted in Outstanding, but not added to the shares above.</p>
          <ul className="pulse-split-list" aria-label="Unpaid shares from earlier periods">
            {carried.map(({ collection, share }) => row(collection, share, true))}
          </ul>
        </div>
      )}

      {settled.length > 0 && (
        <details className="pulse-split-past">
          <summary>Past periods</summary>
          {settled.map((collection) => (
            <div key={collection.id}>
              <h4 className="pulse-split-period">
                <span>{date(collection.dueDate, fullDay)}</span>
                <span className="pulse-tabular">{billMoney(collection.amountInMinorUnits, collection.currency)}</span>
              </h4>
              <ul className="pulse-split-list" aria-label={`Settled shares for ${date(collection.dueDate, fullDay)}`}>
                {collection.shares.filter((share) => share.status !== "unpaid").map((share) => row(collection, share, true))}
              </ul>
            </div>
          ))}
        </details>
      )}

      {view.active && view.next && !view.amountsNeedReview && (
        <p className="pulse-section-sub">
          {current ? "Next period" : "Collecting"} starts {date(view.next.createsOn, fullDay)} for the charge on {date(view.next.dueDate, fullDay)}.
        </p>
      )}
      {(view.active || current) && (
        promptPay.available ? (
          <div className="pulse-split-line pulse-split-pay">
            <div>
              <strong>PromptPay</strong>
              <small className="pulse-tabular">{promptPay.profile ? `${promptPay.profile.masked} · ${promptPay.profile.displayName}` : "Add your number to make QR codes."}</small>
            </div>
            <div className="pulse-split-actions">
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" aria-label={promptPay.profile ? "Change PromptPay" : "Add PromptPay"} onClick={() => setOpen({ kind: "promptpay", then: null })}>
                {promptPay.profile ? "Change" : "Add"}
              </button>
            </div>
          </div>
        ) : (
          <p className="pulse-section-sub">QR codes aren’t available right now. You can still track who has paid.</p>
        )
      )}
      <p className="pulse-split-rule">
        {rule ? (
          <>
            {rule.text}{" "}
            <a href={rule.url} target="_blank" rel="noopener noreferrer">
              {rule.source}
              <ArrowSquareOutIcon size={12} aria-hidden="true" />
              <span className="sr"> (opens in a new tab)</span>
            </a>
          </>
        ) : (
          "Some services limit who can share a plan. Check the provider’s terms."
        )}
        {(view.active || current) && " WhatSubb only records who has paid. It doesn’t hold or check any money."}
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
            else setNotice("PromptPay saved.");
          }}
        />
      )}
      {open?.kind === "qr" && (
        <ShareQrDialog billId={bill.id} shareId={open.shareId} friend={open.friend} onClose={() => setOpen(null)} onStale={stale} />
      )}
    </section>
  );
}
