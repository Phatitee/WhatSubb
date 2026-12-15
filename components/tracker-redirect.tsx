"use client";
import { useEffect } from "react";

export function TrackerRedirect() {
  useEffect(() => {
    window.location.replace("/app/");
  }, []);
  return (
    <main id="main" className="wrap tracker" tabIndex={-1}>
      <p role="status">
        กำลังพาไปยังตัวติดตามบิลสมาชิก… <a href="/app/">ไปที่ /app/</a>
      </p>
    </main>
  );
}
