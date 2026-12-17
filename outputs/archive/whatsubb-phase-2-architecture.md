> [WhatSubb Roadmap](../whatsubb-roadmap.md) ใช้แทนแผนฉบับนี้แล้ว เอกสารนี้เก็บไว้อ้างอิงย้อนหลัง

# WhatSubb · สถาปัตยกรรม Phase 2
**บัญชี ใช้หลายเครื่อง ย้ายข้อมูล ลบข้อมูล และอีเมลเตือน**

สถานะ แบบออกแบบที่เสนอ · ปรับปรุง 15 ธันวาคม 2026 · อ้างอิง [Phase 2 specification](./whatsubb-phase-2-spec.md), [Architecture Phase 1](./whatsubb-phase-1-architecture.md) และ [WhatSubb Feature List](https://docs.google.com/document/d/1539MLMcPieQia7dhxdEPGPSHD86GDEDA0mu23h5JjMU/edit) (C-16 ถึง C-21)

การรับใบเสร็จทางอีเมล การอ่านเอกสาร และการเก็บไฟล์ ย้ายไป [Architecture Phase 4](./whatsubb-phase-4-architecture.md) แล้ว

## 1. โครงระบบและการ deploy

ใช้ repo เดียวสำหรับเว็บและ API backend เป็น modular monolith ที่ build ครั้งเดียวแล้วรันสองโปรเซส คือ HTTP API และ worker สำหรับงานส่งอีเมล เพื่อให้ restart worker ได้โดยไม่ตัด request ของผู้ใช้ PostgreSQL เป็นทั้งแหล่งข้อมูลหลักและคิวงานในช่วง pilot

T2-02 และ T2-03 ใช้ NestJS แยกโปรเซสจาก static web โดยมี SMTP adapter สำหรับส่งรหัสยืนยัน

เสิร์ฟเว็บบน origin เดิม และส่ง `/api/v1/*` ไปที่ API เพื่อให้ cookie อยู่ origin เดียว `/app/` ต้องมี session ของบัญชีที่ยืนยันแล้ว ไม่มีโหมดเก็บในเบราว์เซอร์อย่างเดียว และไม่ย้ายข้อมูล localStorage ของ Phase 1 (C-18 ยกเลิก)

```mermaid
flowchart LR
    B["Browser / Next.js"] -->|"/api/v1"| A["API"]
    A --> D[("PostgreSQL · ข้อมูลและคิวงาน")]
    W["Worker"] --> D
    W --> O["ผู้ให้บริการส่งอีเมล"]
    O -->|"Delivery events"| A
    O -->|"อีเมลยืนยันและอีเมลเตือน"| U["ผู้ใช้"]
```

| โมดูล | หน้าที่ | รหัส |
|---|---|---|
| Identity | สมัคร ยืนยันอีเมล session เขตเวลา ลบบัญชี | C-16, C-19 |
| Tracker | รายการ รถ ประวัติการจ่าย ตรวจ version ใช้สูตรชุดเดียวกับ Phase 1 | C-17 |
| Import | preview และยืนยันการย้ายข้อมูล Phase 1 บันทึก mapping ID เดิม | C-18 |
| Reminders | คำนวณงานเตือน ยกเลิกเมื่อข้อมูลเปลี่ยน ส่ง ติดตามผล และ suppression | C-20, C-21 |
| Jobs | claim, lease, retry และบันทึกผล payload เก็บเฉพาะ ID อ้างอิง | - |

สูตรรอบจ่ายและค่าใช้จ่ายรถอยู่ใน `lib/` ของ Phase 1 API ต้องเรียกโมดูลเดียวกัน ห้ามเขียนสูตรซ้ำ

## 2. แบบจำลองข้อมูล

ทุกตารางของผู้ใช้มี `account_id` ทุก query กรองด้วยบัญชีจาก session ความสัมพันธ์ข้ามตารางใช้ composite FK `(account_id, id)` เพื่อบังคับว่าอยู่บัญชีเดียวกัน ข้อมูลที่แก้ได้จากหลายเครื่องมี `version`

### มีแล้วใน repo

`apps/api/db/migrations/` มี migration ดังนี้:

| ตาราง | สาระสำคัญ |
|---|---|
| `accounts` | อีเมล (unique ไม่สนตัวพิมพ์), `email_verified_at`, `email_verified`, `display_name`, `password_hash` (scrypt), `google_sub` (unique), `consent_accepted_at`, `timezone` ค่าเริ่มต้น `Asia/Bangkok` |
| `auth_codes`, `oauth_states` | รหัส 6 หลักแบบ digest สำหรับยืนยันอีเมลและรีเซ็ตรหัสผ่าน อายุ 10 นาที รหัสยืนยันผูกรหัสผ่านและชื่อที่รอยืนยันกับ token ใน cookie ของเบราว์เซอร์ที่สมัคร และ state ของ Google OAuth ซึ่งเก็บ `consent_accepted` ว่าผู้ใช้ยอมรับข้อกำหนดก่อนกดสมัครด้วย Google หรือไม่ |
| `subscriptions` | ชื่อ, `amount_in_minor_units`, `currency` THB/USD, `cycle` ทุกแบบของ C-03 พร้อม `cycle_interval`, `installments_total`, `installments_paid`, `variable_recent_amounts`, `category` (C-05 ค่าเริ่มต้น `other`), `logo` (`si:<slug>` / `domain:<host>` / `null`), `reminders_enabled`, `next_billing_date` และที่มาของวัน, `billing_anchor_day` (วันที่ตั้งต้นของรอบ ใช้เลื่อนรอบโดยไม่เลื่อนวันหลังเดือนที่สั้นกว่า), `trial_end_date` (trigger ปฏิเสธการบันทึกที่ทำให้หลัง `next_billing_date` แถวเดิมที่ผิดกติกายังเก็บไว้), `version` |
| `subscription_custom_dates` | เดือน วัน และยอดของรอบ `custom_dates` ลบตามรายการ |
| `payments` | ประวัติยืนยันจ่ายต่อรายการ (C-08) เก็บ `scheduled_due_date`, `paid_on`, `amount_in_minor_units`, `currency`, `idempotency_key` และ snapshot สถานะก่อนจ่ายสำหรับ undo พร้อม unique key ต่อรอบ |
| `reminder_offsets`, `reminder_jobs` | ช่วงเตือนต่อรายการ (ค่าเริ่มต้น 3 วัน รองรับหลายช่วงสำหรับ C-21) และคิวงานเตือนแบบ idempotent ต่อ `(account_id, subscription_id, target_kind, target_date, days_before)` พร้อม lease |
| `logo_cache` | แคชโลโก้แยกตามโดเมนใน PostgreSQL (ขนาดไม่เกิน 200 KB) พร้อม `etag` และ `expires_at` |
| `deletion_audit_logs` | บันทึกหลักฐานการลบ (C-19) แบบไม่มี PII เก็บเฉพาะ SHA-256 hash ของ ID ขอบเขต จำนวนรายการ และเวลา |
| `legacy_import_batches`, `legacy_import_items` | idempotency key ต่อบัญชี mapping legacy ID → subscription เมื่อผู้ใช้ลบรายการที่ย้ายมา mapping ยังอยู่แต่ `subscription_id` เป็น null จึงไม่สร้างรายการที่ลบแล้วซ้ำตอน retry |

เทสต์ใน `apps/api/test/integration/` ตรวจ migration บน PostgreSQL 16 ผ่าน Testcontainers

ตาราง `login_tokens` และ `sessions` เก็บ SHA-256 digest ของรหัสสุ่มและวันหมดอายุ ตาราง `login_rate_limits` ใช้จำกัดคำขอในทุก API instance

### ต้องเพิ่ม (migration ที่วางแผนไว้ ยังไม่ทำ)

| การเปลี่ยน | รองรับ |
|---|---|
| `subscriptions.category`, `payment_method`, `reference`, `note`, `template_id` | C-05 ถึง C-07, C-09 |
| ตาราง `payments` (`subscription_id`, `paid_on`, `amount_in_minor_units`, `due_date`) | ยืนยันจ่าย ยอดผันแปร และประวัติ C-08, C-15 |
| ตาราง `cars` และ `subscriptions.car_id`, `car_item_type` | รถและรายการของรถ C-10 ถึง C-14 |
| `accounts.reminders_enabled` และตาราง `reminder_offsets` (`subscription_id`, `days_before`) ค่าเริ่มต้น 3 วัน | C-20, C-21 |
| ตาราง `reminder_jobs`, `reminder_deliveries`, `email_suppressions` | งานเตือนและผลการส่ง |
| `legacy_import_items` รองรับ ID ของรถ | ย้ายรถจาก Phase 1 ใน C-18 |

migration ใหม่ต้องเพิ่มคอลัมน์ก่อนแล้วจึงเปลี่ยนพฤติกรรม (expand → migrate → contract) และมีเทสต์ integration ทุกตัว

วันที่ทางธุรกิจใช้ PostgreSQL `date` และ ISO date ใน API เวลาส่งอีเมลคำนวณจากเขตเวลาของบัญชีแล้วแปลงเป็น UTC

`npm run db:migrate` ใช้ `DATABASE_URL` ของสภาพแวดล้อมที่จะปรับ `npm run test:integration` สร้างฐานทดสอบเองและลบหลังจบ [node-pg-migrate](https://salsita.github.io/node-pg-migrate/api) · [PostgreSQL 16 constraints](https://www.postgresql.org/docs/16/ddl-constraints.html)

## 3. API และความสอดคล้อง

| เส้นทางที่เสนอ | สัญญา | รหัส |
|---|---|---|
| `POST /auth/signup`, `/auth/verify-email`, `/auth/resend-verification`, `/auth/login`, `/auth/forgot-password`, `/auth/verify-reset-code`, `/auth/reset-password`, `/auth/logout`, `GET /auth/google`, `/auth/google/callback` | สมัครด้วยรหัสผ่านแล้วยืนยันรหัส 6 หลัก เข้าสู่ระบบด้วยอีเมลและรหัสผ่านหรือ Google ลืมรหัสผ่าน และออก ตอบเหมือนกันไม่ว่าจะมีบัญชีหรือไม่ `GET /auth/google?consent=true` ใช้จากหน้าสมัครหลังติ๊กยอมรับ บัญชี Google ใหม่จะบันทึก `consent_accepted_at` ถ้าไม่มี `consent=true` และยังไม่มีบัญชีอีเมลนี้ หรือมีบัญชีอีเมลนี้ที่ยังไม่ยืนยัน จะไม่สร้างหรือเชื่อมบัญชีและส่งกลับไป `/signup/?error=consent_required` เมื่อมี `consent=true` บัญชีที่ยังไม่ยืนยันจะถูกเชื่อมและยืนยัน ใช้ชื่อจาก Google ลบรหัสผ่านเดิม และบันทึก `consent_accepted_at` ใหม่ บัญชีที่ยืนยันแล้วเชื่อม Google ได้ตามเดิมโดยคงชื่อและรหัสผ่าน | C-16 |
| `GET/PATCH /me` | อีเมล เขตเวลา และสวิตช์เตือนทั้งบัญชี | C-16, C-21 |
| `GET/POST /subscriptions`, `PATCH/DELETE /subscriptions/:id` | อ่านคืน `version` รองรับ `?category=<slug>` และ `logo` แก้หรือลบต้องส่ง If-Match ตอบ 412 เมื่อข้อมูลเปลี่ยนแล้ว 404 เมื่อไม่พบในบัญชี | C-05, C-17 |
| `GET/POST /subscriptions/:id/payments`, `POST /subscriptions/:id/payments/undo`, `DELETE /subscriptions/:id/payments/:paymentId` | ประวัติการจ่าย ยืนยันจ่ายแบบ idempotent ต่อรอบ เลื่อนวันครบกำหนดจากรอบเดิม ยกเลิกการจ่ายล่าสุด และซิงก์งานเตือนในธุรกรรมเดียว | C-08, C-15 |
| `GET/POST /cars`, `PATCH/DELETE /cars/:id` | รถและการสร้างรายการ ตรอ. อัตโนมัติ | C-10 ถึง C-14 |
| `POST /imports/legacy/preview`, `POST /imports/legacy` | ตรวจข้อมูลฝั่ง server ทั้งสองครั้ง idempotency key ซ้ำแต่เนื้อหาต่างตอบ conflict คืนผลรายแถว | C-18 |
| `GET/PUT /subscriptions/:id/reminders` | ดูงานเตือน ตั้งช่วงเตือนหลายช่วงหรือปิดเตือนรายการ (`PUT` รับ `{ remindersEnabled?, reminderOffsets? }`) | C-20, C-21 |
| `GET /logos?domain=<host>` | ดึงและแคชโลโก้ฝั่ง server ผ่าน HTTPS เท่านั้น ป้องกัน SSRF ล้าง SVG เฉพาะผู้ใช้ที่เข้าสู่ระบบและจำกัดอัตรา | Logos |
| `POST /reminders/unsubscribe` | ใช้ token เฉพาะวัตถุประสงค์ ไม่เปิดเผยข้อมูลบัญชี | C-21 |
| `DELETE /subscriptions/:id`, `DELETE /me/data`, `DELETE /me` | ลบรายการ ลบข้อมูลทั้งหมดของบัญชี หรือลบบัญชีพร้อมปิดทุก session หยุดงานเตือน และบันทึก audit log แบบไม่มี PII | C-19 |
| `POST /webhooks/email-delivery` | ตรวจลายเซ็นจาก raw body และกัน event ซ้ำ | C-20 |

**Session และความปลอดภัย** cookie แบบ Secure, HttpOnly, SameSite ตรวจ CSRF สำหรับ mutation เก็บ token ยืนยันเป็น digest พร้อมวันหมดอายุ ใช้ซ้ำไม่ได้ จำกัดอัตราตามอีเมลและแหล่งคำขอ การเปิดลิงก์อย่างเดียวไม่ใช้สิทธิ์ของลิงก์ ต้องกดยืนยันบนหน้า เพื่อกัน mail scanner เปิดลิงก์ล่วงหน้า

**การย้ายข้อมูล (C-18) ยกเลิก** ต้องเข้าสู่ระบบก่อนใช้งานทุกครั้ง จึงไม่มีข้อมูลในเบราว์เซอร์ให้ย้าย server เป็นแหล่งข้อมูลหลักทุกเครื่อง

## 4. งานแจ้งเตือน

**การสร้างงาน** เมื่อวันครบกำหนด ช่วงเตือน สวิตช์เตือน หรือเขตเวลาเปลี่ยน ให้ยกเลิกงานที่ยังไม่ส่งและสร้างใหม่ในธุรกรรมเดียวกับการเปลี่ยนข้อมูล หนึ่งงานต่อ (บัญชี, รายการ, วันครบกำหนด, ช่วงเตือน) ด้วย unique key กันซ้ำ

| แหล่งวันครบกำหนด | รหัส |
|---|---|
| `next_due_date` ของทุกรอบจ่าย | C-03, C-20 |
| `trial_end_date` | C-04 |
| พ.ร.บ. และ ตรอ. ต้องเตือนก่อนวันครบกำหนดภาษีของรถคันเดียวกัน | C-12, C-14 |

**เวลาส่ง** 09.00 น. ตามเขตเวลาของบัญชี ณ วันครบกำหนดลบช่วงเตือน ถ้าเวลานั้นผ่านไปแล้วตอนสร้างงาน ให้ข้ามช่วงนั้นและหน้าเว็บแสดงว่าไม่ส่ง

**การส่ง** worker claim งานด้วย `SELECT ... FOR UPDATE SKIP LOCKED` พร้อม lease ก่อนส่งตรวจสถานะล่าสุดของรายการและสวิตช์เตือน เปลี่ยนสถานะเป็น dispatching แบบ atomic ส่งด้วย idempotency key ถ้า timeout ให้ตรวจผลกับผู้ให้บริการก่อน ถ้ายืนยันไม่ได้ให้คงสถานะ unknown และแจ้งผู้ดูแล ห้ามส่งซ้ำแบบไม่ตรวจ การปิดเตือนหลังผู้ให้บริการรับคำขอแล้วหยุดอีเมลฉบับนั้นไม่ได้ [PostgreSQL SELECT](https://www.postgresql.org/docs/current/sql-select.html)

**เนื้อหาอีเมล** ชื่อรายการ วันครบกำหนด ยอดและสกุลเงิน ลิงก์กลับรายการ ลิงก์จัดการเตือน เลขอ้างอิงแสดงเฉพาะ 4 ตัวท้าย ไม่ใส่ทะเบียนรถเต็ม

| ความล้มเหลว | วิธีตรวจและกู้ |
|---|---|
| Worker ล่มระหว่างทำงาน | lease หมดอายุแล้วงานกลับมา claim ได้ ตรวจผลข้างเคียงก่อนทำซ้ำ |
| ผู้ให้บริการส่ง event ซ้ำ | unique event ID ได้ผลเดิม |
| Bounce หรือ complaint | บันทึก suppression แจ้งผู้ใช้ให้ตรวจอีเมล |
| แก้วันพร้อมกับ worker กำลังส่ง | atomic transition ทำให้มีเพียงฝั่งเดียวสำเร็จ |

## 5. การลบข้อมูล (C-19)

- ลบรายการ: ลบรายการ ประวัติการจ่าย และงานเตือนที่ยังไม่ส่ง mapping การย้ายยังเก็บ legacy ID ไว้กันย้ายซ้ำ
- ลบบัญชี: ปิด session ทั้งหมดทันที หยุดงานเตือน ลบข้อมูลด้วย FK cascade เก็บหลักฐานการลบโดยไม่มีเนื้อหารายการ backup หมดอายุตามรอบที่แจ้งผู้ใช้
- ไฟล์แนบเพิ่มใน Phase 4 และใช้เส้นทางลบเดียวกัน

## 6. ปฏิบัติการและเงื่อนไขเปิดใช้

- **สภาพแวดล้อม** แยก dev, staging และ production ทั้งฐานข้อมูล secrets และโดเมนอีเมล staging ส่งอีเมลไปที่อยู่ทดสอบเท่านั้น ซ้อม restore ก่อนเปิด production
- **ข้อมูล** เข้ารหัสระหว่างส่งและขณะเก็บ แยกสิทธิ์ API, worker และงานลบ log ไม่มีอีเมล ยอด หรือเลขอ้างอิง ใช้ correlation ID
- **ตัวชี้วัด** อายุงานเก่าสุดในคิว งานเตือน accepted/unknown, bounce, คำขอ login ที่ถูกจำกัดอัตรา
- **Deploy** migration แบบเพิ่มก่อน เปิดทีละส่วนด้วย flag: บัญชีและการย้าย → การลบ → การเตือน เมื่อมีปัญหาให้หยุดโมดูลที่กระทบ เก็บสถานะคิวไว้ตรวจ แล้วค่อยเปิดใหม่
- **การทดสอบ** ฐานจริงสำหรับ transaction การแยกบัญชี race และ restore sandbox ของผู้ให้บริการอีเมลสำหรับลายเซ็น replay timeout bounce Playwright สองบัญชี สองบริบท และการย้ายซ้ำ
- **เจ้าของ** Tech Lead ดูแลสัญญาข้อมูลและสิทธิ์ Backend ดูแลคิวและ adapter อีเมล ผู้ดูแลระบบดูแล deploy alert และ restore QA ถือชุดหลักฐานตรวจรับ Product ตัดสินผู้ให้บริการ เวลาเตือน และเกณฑ์ pilot

**จุดส่งต่อ** Phase 3 อ่านรายการ ประวัติการจ่าย และรถผ่านโมดูล Tracker Phase 4 เพิ่มไฟล์แนบ การรับใบเสร็จ และ LLM OCR บนบัญชีและสิทธิ์ชุดนี้

[กลับไปสารบัญเอกสาร WhatSubb](./whatsubb-phase-documents.md)
