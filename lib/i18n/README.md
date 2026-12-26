# WhatSubb i18n Foundation

Shared bilingual (`en` / `th`) layer for the WhatSubb web app and API.

## Quick start

1. **Create a feature catalog** in `lib/i18n/messages/<feature>.ts`:

```ts
import { defineCatalog } from "../index";

export const templatesCatalog = defineCatalog({
  en: {
    title: "Bill templates",
    count: (n: number) => `${n} templates`,
  },
  th: {
    title: "แม่แบบเพิ่มบิล",
    count: (n: number) => `${n} แม่แบบ`,
  },
});
```

2. **Use in React components**:

```tsx
import { useCatalog, useLocale, useMessages } from "../lib/i18n/react";
import { templatesCatalog } from "../lib/i18n/messages/templates";

const { locale, setLocale, formatDate, formatMoney, formatYear } = useLocale();
const t = useCatalog(templatesCatalog);
const common = useMessages();
```

3. **Pure/server helpers** live in `lib/i18n` (no React dependency):
   - `resolveLocale(saved, browserLanguages)` — saved choice wins, then browser language, default `"en"`.
   - `isLocale(value)` — accepts `"en"` or `"th"`.
   - `formatDate(isoDate, locale, options?)` — UTC calendar date; Thai uses Buddhist-era years (`27 ธ.ค. 2569`) with ASCII `0–9` digits.
   - `formatYear(ceYear, locale)` — `"2569"` in Thai, `"2026"` in English.
   - `formatMoney(minorUnits, currency, locale)` — integer minor units, ASCII `0–9` digits (`1,234.50 บาท` / `1,234.50 THB` / `9.99 USD`).
   - `formatMonthYear`, `formatDayMonth`, `formatWeekday`, `formatDateTime`, `formatMajorMoney`, `formatNumber`.

4. **Verification**: `tests/unit/i18n.test.ts` scans every `.ts`/`.tsx` file in `lib/i18n/messages/` and fails if any key is missing, empty, or mismatched between `en` and `th`.

## Rules

- Keep digits ASCII `0–9` everywhere.
- Show Buddhist-era years (พ.ศ.) in Thai UI; keep stored data and CSV exports ISO CE (`YYYY-MM-DD`).
- Keep service names (Netflix, Spotify, PromptPay), PromptPay numbers, and user-typed values untouched.

## Thai glossary (keep terms consistent across features)

| English | Thai |
|---|---|
| Schedule | กำหนดจ่าย |
| Bills | บิลทั้งหมด |
| Feed | ฟีด |
| Account | บัญชี |
| Add bill | เพิ่มบิล |
| Bill template | แม่แบบเพิ่มบิล |
| Payment method | วิธีชำระเงิน |
| Due date | วันครบกำหนด |
| Overdue | เกินกำหนด |
| Mark as paid | บันทึกว่าจ่ายแล้ว |
| Monthly average | เฉลี่ยต่อเดือน |
| 12-month forecast | คาดการณ์ 12 เดือน |
| Pending review | รอตรวจสอบ |
| Split bill | หารบิลกับเพื่อน |
| Space / Spaces | กลุ่มบิล / Spaces |
| Vehicle | รถยนต์ |
| Compulsory insurance | พ.ร.บ. |
| Inspection | ตรวจสภาพรถ (ตรอ.) |
| Annual tax | ภาษีรถประจำปี |
| Voluntary insurance | ประกันภัยภาคสมัครใจ |
| Receipt | ใบเสร็จ |
| Reminder | การแจ้งเตือน |
| Trial | ช่วงทดลองใช้ |
