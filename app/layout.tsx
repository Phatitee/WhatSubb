import type { Metadata } from "next";
import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/noto-sans-thai/index.css";
import "./globals.css";
import { LOCALE_BOOTSTRAP_SCRIPT } from "../lib/i18n";
import { LocaleProvider } from "../lib/i18n/react";

export const metadata: Metadata = {
  title: "WhatSubb | ติดตามบิลสมาชิก",
  description:
    "รวมบิลสมาชิก ตรวจรายการที่ยังจ่าย และดูค่าใช้จ่ายรายเดือนแยกตามสกุลเงิน",
  openGraph: {
    title: "WhatSubb | ติดตามบิลสมาชิก",
    description: "ดูว่าคุณจ่ายให้บริการอะไรอยู่บ้าง",
  },
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/favicon-32x32.png", sizes: "32x32", type: "image/png" },
      { url: "/favicon-16x16.png", sizes: "16x16", type: "image/png" },
      { url: "/favicon.ico", sizes: "any" },
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
    ],
  },
  other: { "page-type": "software", "site-kind": "software" },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-type="software" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: LOCALE_BOOTSTRAP_SCRIPT }} />
        <noscript>
          <style>{`html[data-i18n-pending="1"] body { opacity: 1 !important; }`}</style>
        </noscript>
      </head>
      <body>
        <LocaleProvider>{children}</LocaleProvider>
      </body>
    </html>
  );
}
