"use client";
import { useEffect, useRef, useState } from "react";
import { money } from "../lib/bills";
import { prefersReducedMotion } from "./loading-ui";

export function AnnualExample() {
  const [annual, setAnnual] = useState("1200");
  const [pulseKey, setPulseKey] = useState(0);
  const [announced, setAnnounced] = useState("");
  const mountedRef = useRef(false);

  const value = Number(annual);
  const valid = annual !== "" && Number.isFinite(value) && value >= 0 && value <= 99999999;
  const formattedMonthly = valid ? money(value / 12, "THB") : null;

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    const fadeTimer = window.setTimeout(() => {
      if (!prefersReducedMotion()) {
        setPulseKey((k) => k + 1);
      }
    }, 180);
    const liveTimer = window.setTimeout(() => {
      setAnnounced(
        formattedMonthly
          ? `Monthly average ${formattedMonthly} per month`
          : "Enter a valid amount",
      );
    }, 450);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(liveTimer);
    };
  }, [annual, formattedMonthly]);

  return (
    <div className="pulse-card pulse-annual-card">
      <label className="pulse-annual-label" htmlFor="annual">
        Try converting an annual bill
      </label>
      <p className="pulse-annual-sub">
        Enter any yearly charge to see its exact monthly average.
      </p>
      <div className="pulse-annual-row">
        <div className="pulse-annual-input-wrap">
          <input
            id="annual"
            className="pulse-input pulse-tabular"
            type="number"
            min="0"
            step="0.01"
            max="99999999"
            value={annual}
            onChange={(e) => setAnnual(e.target.value)}
          />
          <span className="pulse-annual-unit">THB / yr</span>
        </div>
        <output className="pulse-annual-output pulse-tabular" htmlFor="annual">
          {formattedMonthly ? (
            <span
              key={pulseKey}
              className={pulseKey > 0 ? "pulse-annual-value-pulse" : undefined}
              style={{ display: "inline-flex", alignItems: "baseline", gap: 4 }}
            >
              <strong>{formattedMonthly}</strong>
              <small>/mo</small>
            </span>
          ) : (
            <span className="pulse-annual-invalid">Enter a valid amount</span>
          )}
        </output>
        <span className="sr" role="status" aria-live="polite" aria-atomic="true">
          {announced}
        </span>
      </div>
    </div>
  );
}
