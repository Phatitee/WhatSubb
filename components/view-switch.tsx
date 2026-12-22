"use client";
import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { isValidIsoDate } from "../lib/cycles";
import { monthStart } from "../lib/dashboard";

function Links({ view, date }: { view: "week" | "month"; date: string | null }) {
  const week = date ? `/app/?date=${date}` : "/app/";
  const month = date ? `/app/calendar/?month=${monthStart(date)}&date=${date}` : "/app/calendar/";
  return (
    <nav className="pulse-view-switch" aria-label="Schedule view">
      <Link href={week} aria-current={view === "week" ? "page" : undefined}>
        Week
      </Link>
      <Link href={month} aria-current={view === "month" ? "page" : undefined}>
        Month
      </Link>
    </nav>
  );
}

function FromAddress() {
  const raw = useSearchParams().get("date");
  return <Links view="week" date={raw && isValidIsoDate(raw) ? raw : null} />;
}

/** Schedule's Week / Month control. Both views keep the chosen date in the address. */
export function ViewSwitch(props: { view: "week" } | { view: "month"; date: string | null }) {
  if (props.view === "month") return <Links view="month" date={props.date} />;
  return (
    <Suspense fallback={<Links view="week" date={null} />}>
      <FromAddress />
    </Suspense>
  );
}
