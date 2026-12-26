"use client";
import { useEffect } from "react";
import { useLocale } from "../lib/i18n/react";

export function TrackerRedirect() {
  const { locale } = useLocale();
  useEffect(() => {
    window.location.replace("/app/");
  }, []);
  return (
    <main id="main" className="wrap tracker" tabIndex={-1}>
      <p role="status">
        {locale === "th" ? "กำลังพาไปยังหน้าจัดการบิล…" : "Opening your bill tracker…"}{" "}
        <a href="/app/">{locale === "th" ? "ไปที่ /app/" : "Go to /app/"}</a>
      </p>
    </main>
  );
}
