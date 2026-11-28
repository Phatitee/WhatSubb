import type { Metadata } from "next";
import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/noto-sans-thai/index.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "WhatSubb | ติดตามบิลสมาชิก",
  description:
    "รวมบิลสมาชิก ตรวจรายการที่ยังจ่าย และดูค่าใช้จ่ายรายเดือนแยกตามสกุลเงิน",
  openGraph: {
    title: "WhatSubb | ติดตามบิลสมาชิก",
    description: "ดูว่าคุณจ่ายให้บริการอะไรอยู่บ้าง",
  },
  other: { "page-type": "software", "site-kind": "software" },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="th" data-type="software">
      <body>
        <a className="skip" href="#main">
          ข้ามไปเนื้อหา
        </a>
        {children}
      </body>
    </html>
  );
}
