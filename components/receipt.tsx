"use client";
import { useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { examples, money } from "../lib/bills";

const BAR_COLORS = ["#C6FF3D", "#5EEAD4", "#94A3B8"] as const;

export function Receipt() {
  const [added, setAdded] = useState(false);
  const visibleItems = examples.slice(0, added ? 3 : 2);
  const total = visibleItems.reduce((sum, item) => sum + item.amount, 0);
  const addedItem = examples[2];

  return (
    <div
      className="pulse-preview-stage"
      aria-label="Interactive monthly schedule preview"
    >
      <div className="pulse-card-dark pulse-preview-summary">
        <div className="pulse-hero-top">
          <p className="pulse-hero-label">Monthly average · THB</p>
          <span className="pulse-preview-pill">Live preview</span>
        </div>
        <p className="pulse-hero-amount" aria-live="polite">
          {money(total, "THB")}
          <span className="pulse-hero-unit">/mo</span>
          {added && addedItem && (
            <span className="pulse-preview-delta pulse-tabular">
              +฿{addedItem.amount}
            </span>
          )}
        </p>
        <div className="pulse-hero-subrow">
          <span>
            Active bills: <strong>{visibleItems.length}</strong>
          </span>
          <span>
            Next up: <strong>{visibleItems[0]?.name}</strong>
          </span>
        </div>
        <div className="pulse-cat-bar" aria-hidden="true">
          {examples.slice(0, 3).map((item, index) => {
            const isVisible = index < visibleItems.length;
            const pct = isVisible
              ? Math.max(12, Math.round((item.amount / total) * 100))
              : 0;
            return (
              <span
                key={item.slug}
                className="pulse-cat-bar-seg"
                style={{
                  width: `${pct}%`,
                  minWidth: isVisible ? 6 : 0,
                  opacity: isVisible ? 1 : 0,
                  backgroundColor: BAR_COLORS[index % BAR_COLORS.length],
                }}
              />
            );
          })}
        </div>
      </div>

      <div className="pulse-card pulse-preview-list-card">
        <div className="pulse-section-head">
          <div>
            <p className="pulse-section-title">Upcoming schedule</p>
            <p className="pulse-section-sub">Tap below to preview adding a bill</p>
          </div>
          <span className="pulse-badge pulse-badge-soft">THB</span>
        </div>

        <button
          type="button"
          className={
            added
              ? "pulse-btn pulse-btn-surface pulse-btn-full pulse-preview-action"
              : "pulse-btn pulse-btn-dark pulse-btn-full pulse-preview-action"
          }
          style={{ marginTop: 0, marginBottom: 12 }}
          onClick={() => setAdded((prev) => !prev)}
        >
          {added ? (
            <ArrowCounterClockwiseIcon size={17} weight="bold" aria-hidden="true" />
          ) : (
            <PlusIcon size={17} weight="bold" aria-hidden="true" />
          )}
          {added ? "Remove YouTube" : "Try adding YouTube"}
        </button>

        <div className="pulse-stack pulse-preview-rows">
          {visibleItems.map((item, index) => (
            <div
              key={item.slug}
              className={`pulse-bill-card pulse-preview-row${index === 2 ? " pulse-preview-row-enter" : ""}`}
              data-next={index === 0 || undefined}
            >
              <span className="pulse-logo" aria-hidden="true">
                <img
                  src={`/brands/${item.slug}.svg`}
                  alt=""
                  width={22}
                  height={22}
                />
              </span>
              <div className="pulse-bill-mid">
                <div className="pulse-bill-name-row">
                  <span className="pulse-bill-name">{item.name}</span>
                  {index === 0 && (
                    <span className="pulse-badge pulse-badge-lime">Next up</span>
                  )}
                </div>
                <div className="pulse-bill-meta">{item.plan}</div>
              </div>
              <div className="pulse-bill-right">
                <span className="pulse-bill-price">
                  {money(item.amount, "THB")}
                </span>
                <span className="pulse-bill-subprice">/mo</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
