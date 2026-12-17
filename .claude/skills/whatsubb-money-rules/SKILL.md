---
name: whatsubb-money-rules
description: WhatSubb money, billing-cycle and car-cost formulas with worked examples. Load before writing or testing any code that computes amounts, monthly averages, due dates, instalments, car tax, compulsory insurance (พ.ร.บ.) or inspection (ตรอ.), or before reviewing such code.
---

# Money and date rules

## Representation

- Store money as integer minor units (satang for THB, cents for USD). Never floats.
- Never add THB and USD together. Every total is per currency.
- Due dates are calendar dates (`YYYY-MM-DD`) with no time zone. "Today" is the user's local date, injected in tests.
- Round only for display, half-up to 2 decimals.

## Monthly average by cycle

Each item shows two numbers: the **monthly average** (long-run burden) and the **amount due in a given month** (cash needed that month).

| Cycle | Monthly average |
|---|---|
| Monthly | amount |
| Yearly | amount ÷ 12 |
| Weekly | amount × 52 ÷ 12 |
| Every N months | amount ÷ N |
| Every N years | amount ÷ (12 × N) |
| N instalments | amount per instalment until the last one, then the item closes |
| Variable | mean of the last 3 paid amounts, labelled "estimate" |
| Custom dates | sum of the year's amounts ÷ 12 |
| One-time | excluded from the average; counted only in its month |

Next due date: advance by the cycle from the last due date, keeping the anchor day (the day of month the user set). When the anchor day does not exist in the target month, use the month's last day, then return to the anchor day when it exists again (31 Jan → 29 Feb 2028 → 31 Mar → 30 Apr; an annual 29 Feb → 28 Feb in non-leap years → 29 Feb in leap years). A bill due today is still "upcoming".

## Car costs

| Item | Rule |
|---|---|
| Annual tax, car ≤ 7 seats | Tiered by cc: first 600 cc × 0.50, cc 601–1,800 × 1.50, above 1,800 × 4.00 baht. Age discount: year 6 −10%, 7 −20%, 8 −30%, 9 −40%, 10+ −50% |
| Annual tax, motorcycle | 100 baht |
| Late tax | +1% per month late |
| พ.ร.บ. | Fixed by type: car ≤ 7 seats 645.21, pickup ≤ 3 t 967.28, motorcycle 161.57–645.21 by cc |
| Voluntary insurance | User-entered; never computed |
| ตรอ. | Required before tax when car age > 7 years or motorcycle age > 5 years; about 200 baht car, 60 baht motorcycle |

พ.ร.บ. and ตรอ. (when required) must be done before the tax can be renewed, so their reminders fire before the tax due date.

Electric vehicles have separate rates and are out of scope until added to the Feature List.

## Worked examples (use as test literals)

| Case | Expected |
|---|---|
| Yearly 1,200 THB | 100.00 THB per month |
| Weekly 100 THB | 433.33 THB per month |
| Every 3 months 900 THB | 300.00 THB per month |
| Every 5 years 1,200 THB | 20.00 THB per month |
| Car 1,500 cc, year 8 | tax 1,650 − 30% = 1,155.00 baht |
| Same car + พ.ร.บ. 645.21 + insurance 18,000 | 19,800.21 baht per year, 1,650.02 per month |

The rates were taken from articles citing the Department of Land Transport, December 2026. Confirm against the official notice before release, and update this file and the Feature List together.
