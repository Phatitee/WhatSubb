"use client";
import { useState } from "react";
import { money } from "../lib/bills";

export function AnnualExample() {
  const [annual, setAnnual] = useState("1200");
  const value = Number(annual);
  const valid = annual !== "" && Number.isFinite(value) && value >= 0 && value <= 99999999;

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
        <output className="pulse-annual-output pulse-tabular" aria-live="polite">
          {valid ? (
            <>
              <strong>{money(value / 12, "THB")}</strong>
              <small>/mo</small>
            </>
          ) : (
            <span className="pulse-annual-invalid">Enter a valid amount</span>
          )}
        </output>
      </div>
    </div>
  );
}
