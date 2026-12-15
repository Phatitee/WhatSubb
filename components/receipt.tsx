"use client";
import { useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  PlusIcon,
  StackIcon,
  ReceiptIcon,
  ArrowBendDownRightIcon,
  FilmSlateIcon,
  MusicNotesIcon,
  PlayCircleIcon,
  type Icon,
} from "@phosphor-icons/react";
import { examples, money } from "../lib/bills";

const serviceIcons: Record<string, Icon> = {
  netflix: FilmSlateIcon,
  spotify: MusicNotesIcon,
  youtube: PlayCircleIcon,
};

export function Receipt() {
  const [added, setAdded] = useState(false);
  return (
    <div className="receiptStage" aria-label="ตัวอย่างใบสรุปที่ทดลองกดได้">
      <article className="receipt">
        <header className="receiptMeta">
          <span>
            <ReceiptIcon weight="bold" /> WHATSUBB
          </span>
          <span>ตัวอย่าง</span>
        </header>
        <div className="receiptTotal">
          <span>ยอดสมาชิกต่อเดือน</span>
          <strong aria-live="polite">
            {money(
              examples
                .slice(0, added ? 3 : 2)
                .reduce((sum, item) => sum + item.amount, 0),
              "THB",
            )}
          </strong>
          <small>
            <StackIcon /> {added ? 3 : 2} รายการ
          </small>
        </div>
        <div className="receiptRows">
          {examples.slice(0, added ? 3 : 2).map((item) => {
            const ServiceIcon = serviceIcons[item.slug] ?? ReceiptIcon;
            return (
              <div key={item.slug} className="receiptRow">
                <span className="serviceIcon">
                  <ServiceIcon size={22} weight="bold" aria-hidden="true" />
                </span>
                <div className="serviceText">
                  <b>{item.name}</b>
                  <small>{item.plan}</small>
                </div>
                <div className="cost">
                  <b>{money(item.amount, "THB")}</b>
                  <small>ต่อเดือน</small>
                </div>
              </div>
            );
          })}
        </div>
        <button className="demoButton" onClick={() => setAdded(!added)}>
          {added ? <ArrowCounterClockwiseIcon /> : <PlusIcon weight="bold" />}
          {added ? "เอา YouTube ออก" : "ลองเพิ่ม YouTube"}
        </button>
        <div className="barcode" aria-hidden="true"></div>
      </article>
      <span className="stageNote">
        <ArrowBendDownRightIcon /> ใบสรุปที่ลองกดได้
      </span>
    </div>
  );
}
