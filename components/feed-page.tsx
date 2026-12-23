"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { BookmarkSimpleIcon, EyeSlashIcon, InfoIcon, SlidersHorizontalIcon } from "@phosphor-icons/react";
import { isActiveBill } from "../lib/bills";
import { FEED_FILTERS, FEED_TABS, type FeedFilter, type FeedTab } from "../lib/feed";
import { feedApi } from "../lib/feed-api";
import type { FeedItem, FeedPage } from "../lib/feed-view";
import { expireCachedFeed, getCachedFeedList, setCachedFeedList } from "../lib/session-cache";
import { ApiError } from "../lib/tracker-api";
import { useAddFlow } from "./add-flow-context";
import { useRegisterAppHeader } from "./app-shell";
import { BillLogo, billMoney } from "./bill-dashboard";
import { FeedDetailView } from "./feed-detail";
import { ACTION_LABEL, FeedBadges, itemDate, lastChecked } from "./feed-parts";
import { FeedScenarioView } from "./feed-scenario";
import { FeedSettingsView } from "./feed-settings";
import { InlineRetryCard, SectionRowsSkeleton, useDelayedVisible, useSlowWait } from "./loading-ui";
import { useSignedInPage } from "./use-bill-mutations";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const TAB_LABEL: Record<FeedTab, string> = { for_you: "For You", explore: "Explore", saved: "Saved" };
const FILTER_LABEL: Record<FeedFilter, string> = { all: "All", deals: "Deals", news: "News", insights: "Insights", tips: "Tips" };
const FRESH_FOR = 60_000;
const PAGE_SIZE = 20;

const oneOf = <T extends string>(allowed: readonly T[], value: string | null, fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

/** The screens inside Feed. They live in the address, so Back always returns to the list. */
export type FeedScreen =
  | { kind: "list" }
  | { kind: "item"; id: string }
  | { kind: "scenario"; billId: string; offerId: string | null }
  | { kind: "settings" };

function screenFrom(params: URLSearchParams): FeedScreen {
  if (params.has("settings")) return { kind: "settings" };
  const scenario = params.get("scenario");
  if (scenario) return { kind: "scenario", billId: scenario, offerId: params.get("offer") };
  const id = params.get("item");
  return id ? { kind: "item", id } : { kind: "list" };
}

function addressFor(tab: FeedTab, filter: FeedFilter, screen: FeedScreen): string {
  const params = new URLSearchParams();
  if (tab !== "for_you") params.set("tab", tab);
  if (filter !== "all") params.set("filter", filter);
  if (screen.kind === "item") params.set("item", screen.id);
  if (screen.kind === "settings") params.set("settings", "1");
  if (screen.kind === "scenario") {
    params.set("scenario", screen.billId);
    if (screen.offerId) params.set("offer", screen.offerId);
  }
  const query = params.toString();
  return "/app/feed/" + (query ? `?${query}` : "");
}

export function FeedPageView() {
  const page = useSignedInPage("trigger");
  const { account, mode, bills, billsLoading, billsError, busy, stale, notice, error, formOpen, openForm, logout, loadAll, addButton } = page;
  const params = useSearchParams();
  const tab = oneOf(FEED_TABS, params.get("tab"), "for_you");
  const filter = oneOf(FEED_FILTERS, params.get("filter"), "all");
  const screen = useMemo(() => screenFrom(new URLSearchParams(params.toString())), [params]);
  const depth = useRef(0);
  const opener = useRef<string | null>(null);

  const showAuthChecking = useDelayedVisible(mode === "loading", 250);
  const handleAdd = useCallback((trigger: HTMLButtonElement) => openForm(null, trigger), [openForm]);
  const handleLogout = useCallback(() => void logout(), [logout]);
  useRegisterAppHeader({
    account: mode === "ready" ? account : null,
    onLogout: handleLogout,
    busy,
    onAdd: mode === "ready" ? handleAdd : undefined,
    addButton,
    addDisabled: billsLoading || busy || stale,
    authError: mode === "error",
  });

  const goTo = useCallback((next: FeedScreen, from?: string) => {
    if (from) opener.current = from;
    depth.current += 1;
    window.history.pushState(null, "", addressFor(tab, filter, next));
  }, [tab, filter]);

  const goBack = useCallback(() => {
    if (depth.current > 0) {
      window.history.back();
      return;
    }
    // Opened from a link: there is no list behind this screen yet.
    window.history.replaceState(null, "", addressFor(tab, filter, { kind: "list" }));
  }, [tab, filter]);

  useEffect(() => {
    const onPop = () => { depth.current = Math.max(0, depth.current - 1); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  if (mode === "loading") {
    return (
      <main id="main" className="pulse-main" tabIndex={-1} aria-busy="true">
        {showAuthChecking && <p role="status" className="pulse-loading-card">Checking your account…</p>}
      </main>
    );
  }
  if (mode === "error" || !account) {
    return (
      <main id="main" className="pulse-main" tabIndex={-1}>
        <InlineRetryCard message="Couldn’t check your account." onRetry={() => void loadAll()} />
      </main>
    );
  }

  const banners = (
    <>
      <p role="status" className={notice ? "pulse-banner pulse-banner-notice" : "sr"}>{notice}</p>
      {error && !formOpen && <p role="alert" className="pulse-banner pulse-banner-alert">{error}</p>}
    </>
  );
  // A saved edit changes what the cards say, so every screen reloads when the bills do.
  const billsKey = bills.map((b) => `${b.id}:${b.version ?? 0}`).join(",");

  return (
    <main id="main" className="pulse-main pulse-feed" tabIndex={-1}>
      {banners}
      <FeedList
        key={account.id}
        accountId={account.id}
        tab={tab}
        filter={filter}
        active={screen.kind === "list"}
        opener={opener}
        billsKey={billsLoading ? null : billsKey}
        hasBills={billsLoading || Boolean(billsError) || bills.some(isActiveBill)}
        onOpen={goTo}
        onExpired={() => void loadAll()}
      />
      {screen.kind === "item" && (
        <FeedDetailView
          key={screen.id}
          id={screen.id}
          billsKey={billsKey}
          onBack={goBack}
          onOpen={goTo}
          onChanged={() => expireCachedFeed(account.id)}
        />
      )}
      {screen.kind === "scenario" && (
        <FeedScenarioView
          key={`${screen.billId}:${screen.offerId ?? ""}`}
          billId={screen.billId}
          offerId={screen.offerId}
          billsKey={billsKey}
          onBack={goBack}
          onEdit={(trigger) => {
            const bill = bills.find((b) => b.id === screen.billId);
            if (bill) openForm(bill, trigger);
          }}
          canEdit={bills.some((b) => b.id === screen.billId) && !busy && !stale}
        />
      )}
      {screen.kind === "settings" && (
        <FeedSettingsView onBack={goBack} onChanged={() => expireCachedFeed(account.id)} />
      )}
    </main>
  );
}

function FeedList({
  accountId, tab, filter, active, opener, billsKey, hasBills, onOpen, onExpired,
}: {
  accountId: string;
  tab: FeedTab;
  filter: FeedFilter;
  active: boolean;
  opener: React.RefObject<string | null>;
  billsKey: string | null;
  hasBills: boolean;
  onOpen: (screen: FeedScreen, from?: string) => void;
  onExpired: () => void;
}) {
  const key = `${tab}|${filter}`;
  const [lists, setLists] = useState<Record<string, FeedPage | undefined>>({});
  const [loading, setLoading] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [justHidden, setJustHidden] = useState<ReadonlySet<string>>(new Set());
  const [moreBusy, setMoreBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const requests = useRef(0);
  const shownKey = useRef(key);
  shownKey.current = key;
  const addFlow = useAddFlow();
  const page = lists[key] ?? getCachedFeedList(accountId, key)?.page;
  const showSkeleton = useDelayedVisible(!page && loading === key, 250);
  const slow = useSlowWait(!page && loading === key, 5000);
  const expired = useRef(onExpired);
  expired.current = onExpired;

  const store = useCallback((name: string, next: FeedPage, updatedAt: number) => {
    const scrollY = getCachedFeedList(accountId, name)?.scrollY ?? 0;
    setCachedFeedList(accountId, name, { page: next, updatedAt, scrollY });
    setLists((all) => ({ ...all, [name]: next }));
  }, [accountId]);

  const load = useCallback(async () => {
    const request = ++requests.current;
    const shown = getCachedFeedList(accountId, key)?.page.items.length ?? 0;
    setLoading(key);
    setFailed(null);
    try {
      // Ask for as many cards as are on screen, so a refresh never shortens the page being read.
      const next = await feedApi.page({ tab, filter, limit: Math.min(50, Math.max(PAGE_SIZE, shown)) });
      if (request !== requests.current) return;
      setJustHidden(new Set());
      store(key, next, Date.now());
    } catch (e) {
      if (request !== requests.current) return;
      if (e instanceof ApiError && e.status === 401) expired.current();
      else setFailed(key);
    } finally {
      if (request === requests.current) setLoading(null);
    }
  }, [accountId, key, tab, filter, store]);

  // Cards wait for the bill list only to notice a change; the first load does not.
  const seenBills = useRef<string | null>(null);
  useEffect(() => {
    if (billsKey !== null) {
      if (seenBills.current !== null && seenBills.current !== billsKey) expireCachedFeed(accountId);
      seenBills.current = billsKey;
    }
    if (!active) return;
    const cached = getCachedFeedList(accountId, key);
    if (!cached || Date.now() - cached.updatedAt > FRESH_FOR) void load();
  }, [accountId, active, billsKey, key, load, revision]);

  // Every list keeps its own place. It is recorded while the list is on screen and put back
  // when the reader returns from an article, another list or another page.
  const ready = Boolean(page);
  // The cleanup must run while the old list is still laid out: a shorter one moves the page up.
  useIsomorphicLayoutEffect(() => {
    if (!active || !ready) return;
    let timer = 0;
    let latest = getCachedFeedList(accountId, key)?.scrollY ?? 0;
    const write = () => {
      const cached = getCachedFeedList(accountId, key);
      if (cached) setCachedFeedList(accountId, key, { ...cached, scrollY: latest });
    };
    const onScroll = () => {
      latest = window.scrollY;
      window.clearTimeout(timer);
      timer = window.setTimeout(write, 150);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(timer);
      write();
    };
  }, [accountId, active, key, ready]);
  useEffect(() => {
    if (!active || !ready) return;
    window.scrollTo({ top: getCachedFeedList(accountId, key)?.scrollY ?? 0, behavior: "instant" as ScrollBehavior });
    const from = opener.current;
    opener.current = null;
    if (from) document.getElementById(from)?.focus({ preventScroll: true });
  }, [accountId, active, key, opener, ready]);

  function choose(nextTab: FeedTab, nextFilter: FeedFilter) {
    setMessage("");
    window.history.replaceState(null, "", addressFor(nextTab, nextFilter, { kind: "list" }));
  }

  async function loadMore() {
    if (!page?.nextCursor || moreBusy) return;
    setMoreBusy(true);
    try {
      const next = await feedApi.page({ tab, filter, cursor: page.nextCursor, limit: PAGE_SIZE });
      const seen = new Set(page.items.map((i) => i.id));
      store(key, { ...next, items: [...page.items, ...next.items.filter((i) => !seen.has(i.id))] }, Date.now());
    } catch {
      setMessage("Couldn’t load more. Try again.");
    } finally {
      setMoreBusy(false);
    }
  }

  const patch = (id: string, change: Partial<FeedItem>) => {
    // The newest copy, since another card may have changed while a request was running.
    const latest = getCachedFeedList(accountId, key)?.page;
    if (!latest) return;
    store(key, { ...latest, items: latest.items.map((i) => (i.id === id ? { ...i, ...change } : i)) }, Date.now());
  };

  /** The other lists now differ from the server. One opened while the change was being sent reloads. */
  const settle = () => {
    expireCachedFeed(accountId, key);
    if (shownKey.current !== key) setRevision((n) => n + 1);
  };

  async function toggleSaved(item: FeedItem) {
    const on = !item.saved;
    patch(item.id, { saved: on });
    setMessage(on ? "Saved. Find it in the Saved tab." : "Removed from Saved.");
    try {
      await feedApi.setSaved(item.id, on);
      settle();
    } catch {
      patch(item.id, { saved: !on });
      setMessage(on ? "Couldn’t save this card. Try again." : "Couldn’t remove this card. Try again.");
    }
  }

  async function setHidden(item: FeedItem, on: boolean) {
    const mark = (hidden: boolean) => setJustHidden((all) => {
      const next = new Set(all);
      if (hidden) next.add(item.id);
      else next.delete(item.id);
      return next;
    });
    mark(on);
    setMessage("");
    try {
      await feedApi.setHidden(item.id, on);
      settle();
      patch(item.id, { hidden: on });
    } catch {
      mark(!on);
      setMessage(on ? "Couldn’t hide this card. Try again." : "Couldn’t bring this card back. Try again.");
    }
  }

  const items = page?.items ?? [];
  const savings = tab === "for_you" && filter === "all" ? page?.estimatedSavings : null;
  const checked = page?.lastCheckedAt ? `Sources last checked ${lastChecked(page.lastCheckedAt)}.` : "Sources have not been checked yet.";

  return (
    <div className="pulse-feed-list" hidden={!active} aria-busy={loading === key}>
      <div className="pulse-page-head pulse-feed-head">
        <h1>Feed</h1>
        <button type="button" id="feed-settings-open" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={() => onOpen({ kind: "settings" }, "feed-settings-open")}>
          <SlidersHorizontalIcon size={17} weight="bold" aria-hidden="true" />
          Feed settings
        </button>
      </div>

      <div className="pulse-feed-tabs" role="group" aria-label="Feed view">
        {FEED_TABS.map((name) => (
          <button key={name} type="button" aria-pressed={name === tab} onClick={() => choose(name, filter)}>
            {TAB_LABEL[name]}
          </button>
        ))}
      </div>
      <div className="pulse-chip-scroll pulse-feed-filters" role="group" aria-label="Show">
        {FEED_FILTERS.map((name) => (
          <button key={name} type="button" className="pulse-filter-chip" aria-pressed={name === filter} onClick={() => choose(tab, name)}>
            {FILTER_LABEL[name]}
          </button>
        ))}
      </div>

      <p role="status" className={message ? "pulse-feed-message" : "sr"}>{message}</p>

      {failed === key && (
        <InlineRetryCard
          message={page ? "Couldn’t refresh Feed. These are the cards you had before." : "Couldn’t load Feed. Your bills are not affected."}
          retrying={loading === key}
          onRetry={() => void load()}
        />
      )}
      {!page && failed !== key && <p role="status" className="sr">Loading price changes, news and offers for you…</p>}
      {!page && failed !== key && showSkeleton && (
        <SectionRowsSkeleton rows={3} testId="feed-skeleton" slowWait={slow} slowLabel="Still loading Feed. This is taking longer than usual." />
      )}

      {page && (
        <>
          {page.stale && tab !== "saved" && (
            <p className="pulse-feed-note" data-tone="warn">Some sources could not be refreshed, so a card may be out of date. {checked}</p>
          )}
          {!page.market.covered && tab !== "saved" && (
            <p className="pulse-feed-note">Feed does not cover {page.market.name} yet. You can choose another country in Feed settings.</p>
          )}
          {tab === "for_you" && page.fallback === "no_bills" && (
            <div className="pulse-feed-note">
              <p>{hasBills ? "Your bills are paused or closed, so these are public updates." : "These are public updates. Add a bill to see what changes for you."}</p>
              <button type="button" className="pulse-btn pulse-btn-sm pulse-btn-surface" onClick={(e) => addFlow?.openChooser(e.currentTarget)}>
                Add bill
              </button>
            </div>
          )}
          {tab === "for_you" && page.fallback === "no_matches" && (
            <p className="pulse-feed-note">Nothing new for your bills right now. {checked} These are public updates.</p>
          )}
          {savings && (
            <p className="pulse-feed-savings">
              <strong className="pulse-tabular">{billMoney(savings.next12Months, savings.currency)}</strong>{" "}
              <span>
                estimated less over the next 12 months if you {savings.itemIds.length === 1 ? "took the offer below that fits you" : `took ${savings.itemIds.length} offers below that fit together`}.
                Nothing is saved until you change a plan yourself.
              </span>
            </p>
          )}

          {items.length > 0 ? (
            <ul className="pulse-feed-cards">
              {items.map((item) => (
                <li key={item.id}>
                  {justHidden.has(item.id) || (item.hidden && tab !== "saved") ? (
                    <HiddenCard item={item} onUndo={() => void setHidden(item, false)} />
                  ) : (
                    <FeedCard
                      item={item}
                      showWhy={tab === "for_you" && !page.fallback}
                      onOpen={() => onOpen(
                        item.type === "what_if" && item.billId
                          ? { kind: "scenario", billId: item.billId, offerId: null }
                          : { kind: "item", id: item.id },
                        `open-${item.id}`,
                      )}
                      onSave={() => void toggleSaved(item)}
                      onHide={tab === "saved" ? null : () => void setHidden(item, true)}
                    />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <div className="pulse-card pulse-feed-empty">
              <p>
                {tab === "saved"
                  ? filter === "all" ? "Nothing saved yet. Tap Save on a card to keep it here." : `You have no saved ${FILTER_LABEL[filter].toLowerCase()}.`
                  : filter === "all" ? `Nothing to show right now. ${checked}` : `No ${FILTER_LABEL[filter].toLowerCase()} right now. ${checked}`}
              </p>
            </div>
          )}

          {page.nextCursor && (
            <button type="button" className="pulse-btn pulse-btn-surface pulse-feed-more" disabled={moreBusy} onClick={() => void loadMore()}>
              {moreBusy ? "Loading…" : "Show more"}
            </button>
          )}
          {items.length > 0 && tab !== "saved" && page.fallback !== "no_matches" && !page.stale && <p className="pulse-feed-foot">{checked}</p>}
        </>
      )}
    </div>
  );
}

function HiddenCard({ item, onUndo }: { item: FeedItem; onUndo: () => void }) {
  const undo = useRef<HTMLButtonElement>(null);
  // The button that was pressed is gone, so focus goes to the one that reverses it.
  useIsomorphicLayoutEffect(() => undo.current?.focus({ preventScroll: true }), []);
  return (
    <div className="pulse-feed-hidden" role="status">
      <span>Hidden: {item.headline}</span>
      <button ref={undo} type="button" className="pulse-section-link" onClick={onUndo}>Undo</button>
    </div>
  );
}

function FeedCard({
  item, showWhy, onOpen, onSave, onHide,
}: {
  item: FeedItem;
  showWhy: boolean;
  onOpen: () => void;
  onSave: () => void;
  onHide: (() => void) | null;
}) {
  const [whyOpen, setWhyOpen] = useState(false);
  const date = itemDate(item);
  const title = `feed-${item.id}`;
  return (
    <article className="pulse-card pulse-feed-card" aria-labelledby={title}>
      <div className="pulse-feed-card-top">
        <BillLogo name={item.service.name} logo={item.service.logo} size="sm" />
        <div>
          <span className="pulse-feed-service">{item.service.name}</span>
          <FeedBadges item={item} />
        </div>
      </div>
      <h2 id={title}>{item.headline}</h2>
      <p className="pulse-feed-summary">{item.summary}</p>
      {item.conditions.length > 0 && <p className="pulse-feed-conditions">{item.conditions.join(" · ")}</p>}
      {date && <p className="pulse-feed-date">{date}</p>}
      <div className="pulse-feed-actions">
        <button type="button" id={`open-${item.id}`} className="pulse-btn pulse-btn-accent" aria-describedby={title} onClick={onOpen}>
          {ACTION_LABEL[item.type]}
        </button>
        <button type="button" className="pulse-feed-tool" aria-pressed={item.saved} aria-label={`Save: ${item.headline}`} onClick={onSave}>
          <BookmarkSimpleIcon size={19} weight={item.saved ? "fill" : "regular"} aria-hidden="true" />
          {item.saved ? "Saved" : "Save"}
        </button>
        {onHide && (
          <button type="button" className="pulse-feed-tool" aria-label={`Hide: ${item.headline}`} onClick={onHide}>
            <EyeSlashIcon size={19} aria-hidden="true" />
            Hide
          </button>
        )}
      </div>
      <button type="button" className="pulse-feed-why" aria-expanded={whyOpen} onClick={() => setWhyOpen((open) => !open)}>
        <InfoIcon size={16} aria-hidden="true" />
        Why am I seeing this?
      </button>
      {whyOpen && <p className="pulse-feed-why-text">{item.why}{showWhy ? " Feed uses only your bills and the answers in Feed settings." : ""}</p>}
    </article>
  );
}
