"use client";
import { useState } from "react";
import { money } from "../lib/bills";
export function AnnualExample() {
  const [annual, setAnnual] = useState("1200");
  const value = Number(annual);
  return (
    <div className="annualExample">
      <label htmlFor="annual">ลองคำนวณค่าบริการรายปี</label>
      <div className="annualValues">
        <label>
          <input
            id="annual"
            type="number"
            min="0"
            step="0.01"
            max="99999999"
            value={annual}
            onChange={(e) => setAnnual(e.target.value)}
          />{" "}
          บาท/ปี
        </label>
        <output aria-live="polite">
          {annual !== "" && value >= 0 && value <= 99999999
            ? money(value / 12, "THB")
            : "กรอกยอดอีกครั้ง"}{" "}
          <small>ต่อเดือน</small>
        </output>
      </div>
    </div>
  );
}
