"use client";
import { useCallback, useEffect, useState } from "react";
import { feedApi, type FeedPreferencePatch, type FeedSettingsResponse } from "../lib/feed-api";
import type { FeedPreferences } from "../lib/feed-view";
import { FEED_SERVICES, FIXTURE_SERVICES } from "../lib/feed-catalog";
import { parseAmountInput } from "./bill-dashboard";
import { FeedScreenFrame } from "./feed-detail";
import { InlineRetryCard, SectionRowsSkeleton, useDelayedVisible } from "./loading-ui";

const serviceName = (key: string) => [...FEED_SERVICES, ...FIXTURE_SERVICES].find((s) => s.key === key)?.name ?? key;
const NOT_ANSWERED = "";

type Draft = {
  country: string;
  mobileProvider: string;
  internetProvider: string;
  internetPlan: string;
  internetPrice: string;
  memberships: string[];
  student: "" | "yes" | "no";
};
const draftFrom = (p: FeedPreferences): Draft => ({
  country: p.country,
  mobileProvider: p.mobileProvider ?? NOT_ANSWERED,
  internetProvider: p.internetProvider ?? NOT_ANSWERED,
  internetPlan: p.internetPlan ?? "",
  internetPrice: p.internetMonthlyMinor === null ? "" : (p.internetMonthlyMinor / 100).toFixed(p.internetMonthlyMinor % 100 ? 2 : 0),
  memberships: p.memberships,
  student: p.student === null ? "" : p.student ? "yes" : "no",
});

/** Optional answers that decide which offers fit. Every one can be skipped, changed or cleared. */
export function FeedSettingsView({ onBack, onChanged }: { onBack: () => void; onChanged: () => void }) {
  const [data, setData] = useState<FeedSettingsResponse | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const showSkeleton = useDelayedVisible(!data && !failed, 250);

  const show = useCallback((next: FeedSettingsResponse) => {
    setData(next);
    setDraft(draftFrom(next.preferences));
  }, []);
  const load = useCallback(async () => {
    setFailed(false);
    try {
      show(await feedApi.settings());
    } catch {
      setFailed(true);
    }
  }, [show]);
  useEffect(() => void load(), [load]);

  const set = (patch: Partial<Draft>) => {
    setNotice("");
    setDraft((now) => now && { ...now, ...patch });
  };

  async function act(action: () => Promise<unknown>, done: string) {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await action();
      onChanged();
      setNotice(done);
    } catch {
      setError("Couldn’t save. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const save = (patch: FeedPreferencePatch, done: string) => act(async () => show(await feedApi.saveSettings(patch)), done);

  function submit() {
    if (!draft) return;
    const provider = draft.internetProvider;
    const hasInternet = provider !== NOT_ANSWERED && provider !== "none";
    const price = hasInternet && draft.internetPrice.trim() ? parseAmountInput(draft.internetPrice) : null;
    if (hasInternet && draft.internetPrice.trim() && price === null) {
      setNotice("");
      setError("Enter the internet price as an amount like 599 or 599.50.");
      return;
    }
    void save({
      country: draft.country,
      mobileProvider: draft.mobileProvider || null,
      internetProvider: provider || null,
      internetPlan: hasInternet ? draft.internetPlan.trim() || null : null,
      internetMonthlyMinor: price,
      memberships: draft.memberships,
      student: draft.student === "" ? null : draft.student === "yes",
    }, "Feed settings saved.");
  }

  const prior = Object.entries(data?.preferences.priorServices ?? {});
  const provider = (value: string, onChange: (value: string) => void, id: string, label: string, options: readonly { key: string; name: string }[]) => (
    <label className="pulse-field" htmlFor={id}><span>{label}</span>
      <select id={id} className="pulse-select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value={NOT_ANSWERED}>Not answered</option>
        {options.map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
        <option value="other">Another provider</option>
        <option value="none">None</option>
      </select>
    </label>
  );

  return (
    <FeedScreenFrame title="Feed settings" onBack={onBack}>
      <p className="pulse-feed-lead">These answers decide which offers fit you. Each one is optional, and they are never used to search the web.</p>
      {failed && <InlineRetryCard message="Couldn’t load Feed settings." onRetry={() => void load()} />}
      {showSkeleton && <SectionRowsSkeleton rows={3} />}
      {data && draft && (
        <>
          <form className="pulse-card pulse-feed-form" aria-label="Feed settings" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <label className="pulse-field" htmlFor="feed-country"><span>Country</span>
              <select id="feed-country" className="pulse-select" value={draft.country} onChange={(e) => set({ country: e.target.value })}>
                {data.options.countries.map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}
              </select>
            </label>
            {provider(draft.mobileProvider, (v) => set({ mobileProvider: v }), "feed-mobile", "Mobile network", data.options.mobile)}
            {provider(draft.internetProvider, (v) => set({ internetProvider: v, internetPlan: "", internetPrice: "" }), "feed-internet", "Home internet", data.options.internet)}
            {draft.internetProvider !== NOT_ANSWERED && draft.internetProvider !== "none" && (
              <div className="pulse-feed-row">
                <label className="pulse-field" htmlFor="feed-internet-plan"><span>Internet plan</span>
                  <input id="feed-internet-plan" className="pulse-input" maxLength={120} value={draft.internetPlan} onChange={(e) => set({ internetPlan: e.target.value })} />
                </label>
                <label className="pulse-field" htmlFor="feed-internet-price"><span>Price a month (THB)</span>
                  <input id="feed-internet-price" className="pulse-input pulse-tabular" inputMode="decimal" value={draft.internetPrice} onChange={(e) => set({ internetPrice: e.target.value })} />
                </label>
              </div>
            )}
            {data.options.memberships.length > 0 && (
              <fieldset className="pulse-fieldset">
                <legend>Memberships</legend>
                {data.options.memberships.map((m) => (
                  <label key={m.key} className="pulse-feed-check">
                    <input type="checkbox" checked={draft.memberships.includes(m.key)}
                      onChange={(e) => set({ memberships: e.target.checked ? [...draft.memberships, m.key] : draft.memberships.filter((k) => k !== m.key) })} />
                    <span>{m.name}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <label className="pulse-field" htmlFor="feed-student"><span>Are you a student?</span>
              <select id="feed-student" className="pulse-select" value={draft.student} onChange={(e) => set({ student: e.target.value as Draft["student"] })}>
                <option value="">Not answered</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </label>
            <p className="pulse-field-hint">Feed never asks for a student card or a password.</p>
            {error && <p role="alert" className="pulse-feed-error">{error}</p>}
            <p role="status" className={notice ? "pulse-feed-message" : "sr"}>{notice}</p>
            <div className="pulse-feed-row">
              <button type="submit" className="pulse-btn pulse-btn-dark" disabled={busy}>Save settings</button>
              <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => void save({
                mobileProvider: null, internetProvider: null, internetPlan: null, internetMonthlyMinor: null, memberships: [], student: null,
                priorServices: Object.fromEntries(prior.map(([key]) => [key, null])),
              }, "Your answers were cleared.")}>Clear answers</button>
            </div>
          </form>

          {prior.length > 0 && (
            <section className="pulse-card pulse-feed-form">
              <h2 className="pulse-section-title">Past memberships</h2>
              <ul className="pulse-feed-history">
                {prior.map(([key, was]) => (
                  <li key={key}>
                    <span>{serviceName(key)}: {was ? "member before" : "never a member"}</span>
                    <button type="button" className="pulse-section-link" disabled={busy} aria-label={`Clear ${serviceName(key)}`} onClick={() => void save({ priorServices: { [key]: null } }, "Answer cleared.")}>Clear</button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="pulse-card pulse-feed-form">
            <h2 className="pulse-section-title">Hidden cards</h2>
            <p className="pulse-section-sub">Bring back every card you have hidden.</p>
            <button type="button" className="pulse-btn pulse-btn-surface" disabled={busy} onClick={() => void act(() => feedApi.showHidden(), "Hidden cards are back in your Feed.")}>Show hidden cards</button>
          </section>
        </>
      )}
    </FeedScreenFrame>
  );
}
