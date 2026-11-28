# WhatSubb · สถาปัตยกรรม Phase 2
**บัญชี ซิงก์ Tracker รับใบเสร็จที่ส่งต่อ และอีเมลเตือน**

สถานะ แบบออกแบบที่เสนอ · อ้างอิง [Phase 2 specification](./whatsubb-phase-2-spec.md) และ [Architecture Phase 1](./whatsubb-phase-1-architecture.md)

## 1. โครงระบบและการ deploy

ใช้ monorepo เดียวสำหรับ Next.js และ NestJS ตัว backend เป็น modular monolith ที่ build ครั้งเดียวแล้วรันสองโปรเซส ได้แก่ HTTP API และ worker แยกกันเพื่อให้สเกลงานและ restart ได้โดยไม่ตัด request ผู้ใช้ PostgreSQL เป็นแหล่งข้อมูลหลักและคิวในช่วง pilot พื้นที่ต้นฉบับแยกจากฐานข้อมูลและกำหนดอายุได้ โครงที่เสนอคือ `apps/web`, `apps/api` และแชร์เฉพาะ API contracts หรือสูตรที่มีผู้เรียกจริงผ่าน package เมื่อจำเป็น

เสนอให้เสิร์ฟเว็บบน origin เดิม ใช้ reverse proxy ส่ง `/api/v1/*` ไป NestJS เมื่อ login เสร็จ Tracker โหลดข้อมูลจาก API และเก็บ state ฝั่งเว็บเท่าที่จำเป็นต่อหน้าที่เปิดอยู่ ตัว static export ใช้ต่อได้หากโฮสต์ route ตาม path และ proxy ได้ หากต้องเปลี่ยน origin ให้ปล่อยหน้าช่วยย้ายข้อมูลบน origin เดิมก่อน

```mermaid
flowchart LR
    B["Browser / Next.js"] -->|"/api/v1"| A["NestJS API"]
    F["Inbound email provider"] -->|"Signed webhook"| A
    A --> D[("PostgreSQL · business data and jobs")]
    A --> S[("Temporary encrypted objects")]
    W["NestJS worker"] --> D
    W --> S
    W --> O["Outbound email provider"]
    O -->|"Delivery events"| A
```

| โมดูล | สัญญาและเจ้าของข้อมูล |
|---|---|
| Identity | ยืนยันอีเมล จัด session จัด timezone และ lifecycle บัญชี ให้ caller ใช้ account ID จาก session เท่านั้น |
| Tracker | สร้าง แก้ ลบ และอ่าน Subscription ตรวจ version และคำนวณยอด แยกเหตุการณ์จ่ายจริงจากยอดตามแผน |
| Import | แปลงและ preview Phase 1 snapshot ยืนยัน batch และบันทึก mapping ต้นทางกับ ID บน server |
| Receipts | รับ envelope จาก provider อ่านหลักฐานแบบจำกัดข้อมูล สร้าง Candidate และบันทึก Receipt เมื่อผู้ใช้ยืนยัน |
| Reminders | คำนวณงานจากวันที่ที่ยืนยัน จัดงานซ้ำ ยกเลิก ส่ง ตรวจสถานะ delivery และบันทึก suppression |
| Jobs | claim, lease, retry และบันทึกผลของงาน โดยข้อมูลใน payload เป็น ID อ้างอิงเท่าที่ทำได้ |

## 2. แบบจำลองข้อมูลและข้อบังคับ

ทุก entity ของผู้ใช้มี `account_id` ตรวจเจ้าของที่ query และใช้ composite FK สำหรับความสัมพันธ์ข้ามตารางที่ต้องเป็นบัญชีเดียวกัน ใช้ UUID ภายในและห้ามนำเลขอ้างอิงภายนอกมาใช้แทนสิทธิ์เข้าถึง ข้อมูลที่เปลี่ยนพร้อมกันหลายเครื่องมี `version` และ timestamp ของ server

| Entity | ฟิลด์หลักและข้อบังคับ |
|---|---|
| Account, Session | อีเมลที่ยืนยันแล้ว timezone แบบ IANA สถานะบัญชี และค่าเปิดรับเตือน session เก็บตัวอ้างอิงที่ revoke ได้ |
| Subscription | ชื่อ ยอดหน่วยย่อยจำนวนเต็มบวก THB/USD รอบ monthly/annual วันปฏิทินแบบ nullable และที่มาของวันว่า user-confirmed หรือ estimated วันหมดทดลองเก็บแยกจากวันเรียกเก็บ |
| LegacyImport | มี mapping unique ต่อบัญชีและ legacy ID เก็บผลรายแถวและ idempotency key ของ batch ห้ามใช้ชื่อเพื่อรวมรายการเอง |
| ReceiptAddress, InboundDelivery | ที่อยู่สุ่มคาดเดายาก หมุนหรือปิดได้ unique ต่อ provider และ event ID บันทึก expiry ของ object และสถานะ process |
| ReceiptCandidate | สถานะ awaiting review, confirmed, skipped หรือ failed เก็บประเภทเอกสาร ฟิลด์ที่อ่านได้ หลักฐานย่อ และ parser version ฟิลด์ที่อ่านไม่ได้เป็น null |
| Receipt | หลักฐานที่ยืนยันแล้ว ผูก Subscription และ Candidate เมื่อมี เก็บยอดจ่าย วันจ่าย สกุลเงิน รอบหรือช่วงบริการ และตัวระบุเอกสารที่จำเป็น ใช้ unique ต่อ Candidate เดียว และสำหรับเลขใบเสร็จที่ยืนยันได้ใช้ namespace ของผู้ออกเอกสารภายในบัญชี |
| ReminderJob, ReminderDelivery | due date, run_at, state, attempt, lease และ provider reference unique ต่อบัญชี บริการ ประเภท และวันครบกำหนด track สถานะ accepted, delivered, bounced, suppressed และ unknown แยกกัน |

วันที่ทางธุรกิจใช้ PostgreSQL `date` และ ISO date ใน API แปลงเวลาส่งจาก timezone ของบัญชีเป็น UTC instant ค่าเริ่มต้นที่เสนอคือ Bangkok เวลา 09.00 น. ณ วันครบกำหนดลบสามวันปฏิทิน คำนวณเมื่อแก้วันที่ เขตเวลา หรือการตั้งค่า ก่อนส่งจริงตรวจซ้ำกับข้อมูลปัจจุบัน

**ฐานที่มีใน repo** สอง migration ใน `apps/api/db/migrations/` สร้าง `accounts`, `subscriptions`, `legacy_import_batches` และ `legacy_import_items` โดย `node-pg-migrate` บันทึกลำดับและครอบ migration ที่รันพร้อมกันด้วย transaction เมื่อผู้ใช้ลบ Subscription ที่เคยย้ายเข้ามา mapping จะเก็บ legacy ID และตั้งเพียง `subscription_id` เป็น null เพื่อป้องกันการสร้างรายการที่ผู้ใช้ลบแล้วในรอบ retry การลบบัญชีจะลบ mapping ของบัญชีตาม foreign key ชั้น HTTP ยังต้องกำหนดผล preview/confirm สำหรับรายการที่เคยย้ายแล้วแต่ถูกลบ [node-pg-migrate](https://salsita.github.io/node-pg-migrate/api) · [PostgreSQL 16 constraints](https://www.postgresql.org/docs/16/ddl-constraints.html)

`npm run db:migrate` ใช้ `DATABASE_URL` ของสภาพแวดล้อมที่จะปรับ schema ส่วน `npm run test:integration` สร้าง PostgreSQL 16 ด้วย Testcontainers และลบ container หลังทดสอบโดยใช้ข้อมูลจำลอง สำหรับ staging ให้ยืนยันรุ่น PostgreSQL และสิทธิ์ migration ก่อนเปิดบัญชีจริง [แผนทดสอบและส่งมอบ](./whatsubb-quality-testing-plan.md)

## 3. API และความสอดคล้อง

| เส้นทางที่เสนอ | สัญญา |
|---|---|
| `/api/v1/auth/*`, `GET/PATCH /me` | ยืนยันบัญชีและจัดการ session ใช้ cookie แบบ Secure, HttpOnly และตรวจ CSRF สำหรับ mutation |
| `GET/POST /subscriptions`, `PATCH/DELETE /subscriptions/:id` | คืน version เมื่ออ่าน ใช้ If-Match สำหรับแก้หรือลบ ตอบ 412 เมื่อมีการเขียนใหม่ และ 404 เมื่อไม่พบภายในบัญชี |
| `POST /imports/legacy/preview`, `POST /imports/legacy` | ตรวจรายการฝั่ง server ทั้งสองครั้ง ยืนยันกับ batch เดิมผ่าน idempotency key key ซ้ำแต่เนื้อหาต่างคืน conflict คืนผลรายแถวที่สร้างแล้วหรือเคยย้าย |
| `GET /receipt-candidates`, `POST /receipt-candidates/:id/decision` | รับ create, update หรือ skip พร้อม version และฟิลด์ที่ผู้ใช้ตรวจแล้ว การยืนยันล็อก Candidate และตรวจ version ของ Subscription ก่อนทำธุรกรรมเดียว |
| `PATCH /subscriptions/:id/reminder-settings`, `POST /reminders/unsubscribe` | จัดการรายบริการและ opt-out ทั้งบัญชี ลิงก์ opt-out ใช้ token ที่จำกัดวัตถุประสงค์และไม่เปิดข้อมูลบัญชี |
| `POST /webhooks/inbound-email`, `POST /webhooks/email-delivery` | อ่าน raw body เพื่อตรวจลายเซ็นและขอบเวลา กัน event ซ้ำ ก่อนเริ่มงานที่เปลี่ยนข้อมูล |
| `DELETE /me` และ `DELETE /receipts/:id` | ลบบัญชีเริ่มงานลบและปิดการเข้าถึงทันที ลบหลักฐานออกจากประวัติและถอน Candidate ที่ยังรอตรวจตามความสัมพันธ์ รายการ Tracker ที่ยืนยันแล้วจัดการแยก |

การย้าย localStorage อ่านข้อมูลจากเบราว์เซอร์เดิมหลัง sign-in แสดงผล preview และให้ผู้ใช้กดยืนยัน อาจส่ง batch ที่ผ่าน validation ครั้งเดียวใน transaction ชุดเล็ก รายการผิดรูปแสดงให้แก้ก่อนส่ง เก็บ snapshot เดิมไว้จนเห็นผลยืนยันบน server หลังเปิดใช้การซิงก์ ข้อมูลฝั่ง server เป็นแหล่งหลักทุกเครื่อง การสลับกลับไปหน้า Phase 1 จึงไม่ใช่วิธีย้อนข้อมูลหลังมีการเขียนบน server

สำหรับ pilot เสนอเข้าบัญชีด้วยลิงก์ยืนยันอีเมลแบบใช้ครั้งเดียว เก็บ digest ของ token และวันหมดอายุ ตรวจการใช้ซ้ำใน transaction และใช้ response เดียวกันเมื่อขอลิงก์เพื่อจำกัดการเปิดเผยว่ามีบัญชีหรือไม่ จำกัดอัตราตามอีเมลและแหล่งคำขอ ทดสอบ mail scanner เปิดลิงก์ล่วงหน้าโดยให้การเปิดหน้าเพียงอย่างเดียวไม่ใช้สิทธิ์ของลิงก์

## 4. สายงานใบเสร็จและงานแจ้งเตือน

**ใบเสร็จ** ตรวจลายเซ็นและ timestamp ของ webhook ก่อนยอมรับ payload ยืนยันผู้รับจาก envelope ตามที่อยู่เฉพาะบัญชี อนุญาตเฉพาะที่อยู่ผู้ส่งของผู้ใช้ที่ยืนยันแล้วและใช้สัญญาณ authentication ที่ provider ส่งให้ การเทียบ From อย่างเดียวไม่พอ ข้อเสนอสำหรับ pilot คืออ่าน text และแปลง HTML เป็น text แบบไม่โหลด resource ภายนอก จำกัดขนาดและปฏิเสธไฟล์แนบจนกว่าจะเลือกประเภทที่รองรับและทดสอบเสร็จ หลัง persist event และงาน parse แล้วจึงตอบรับ delivery การ staging ต้นฉบับกับ DB อยู่คนละระบบ จัดการ orphan ด้วย expiry และ cleanup งานยืนยันสร้าง Receipt สำหรับหลักฐานชำระเงินที่มีข้อมูลพอ ส่วนการคัดเลือกข้อมูลเข้า Tracker ยังอยู่ภายใต้ผลที่ผู้ใช้กดยืนยัน

**แจ้งเตือน** เขียนงานกับการเปลี่ยนวันหรือ preference ใน transaction เดียว ใช้ state ของงานที่ยกเลิกและแก้กำหนดการได้ Worker claim ด้วย row lock แบบ `SKIP LOCKED` พร้อม lease และใช้ backoff ที่มีขอบเขต ถ้าเลยหน้าต่างส่งที่ตกลงหรือครบกำหนดแล้ว ให้บันทึกหมดเวลา กรณี timeout หลังส่งคำขอให้ตรวจ provider reference หรือ idempotency key ก่อน retry ถ้า provider ยืนยันไม่ได้ให้คง unknown และให้ผู้ดูแลตรวจ งด blind retry ก่อนส่งตรวจสถานะล่าสุดและกันการแข่งขันด้วย atomic transition เป็น dispatching การปิดเตือนหลัง provider รับคำขอแล้วหยุดอีเมลฉบับนั้นไม่ได้ [PostgreSQL SELECT](https://www.postgresql.org/docs/current/sql-select.html)

| ความล้มเหลว | วิธีตรวจและกู้ |
|---|---|
| Provider inbound ส่งซ้ำ | unique event ทำให้ได้ผลเดิม ทดสอบ delivery เดียวและใบเสร็จเดิมคนละ delivery |
| การยืนยันแข่งกับการแก้จากอีกเครื่อง | version conflict และ rollback ทั้ง Receipt กับ Subscription ให้หน้าจอโหลดข้อมูลใหม่ |
| Worker ล่มระหว่าง claim | lease หมดอายุให้งานกลับมา claim ได้ ตรวจสถานะผลข้างเคียงตามชนิดงานก่อนทำใหม่ |
| ผู้ส่งแจ้ง bounce หรือ complaint | อัปเดต suppression ตาม delivery event ที่ยืนยันแล้วและแจ้งสถานะให้ผู้ใช้ตรวจที่อยู่ |
| ลบต้นฉบับไม่สำเร็จ | retry cleanup และแจ้งเตือนเมื่อข้ามอายุสูงสุด ตรวจงานค้างกับรายการใน object storage |

## 5. ปฏิบัติการ ความปลอดภัย และเงื่อนไขเปิดใช้

- **สภาพแวดล้อม** แยก dev, staging และ production ทั้งฐานข้อมูล secrets, email domain หรือ sandbox และ credentials Staging ใช้ที่อยู่ทดสอบที่ควบคุมได้ สำรองและซ้อม restore ก่อนเปิด production
- **ข้อมูล** เข้ารหัสระหว่างส่งและขณะเก็บ แยกสิทธิ์ API, worker และงานลบ จำกัดการเห็นหลักฐานในเครื่องมือ support ข้อเสนอ raw TTL สูงสุด 24 ชั่วโมงและลบเร็วขึ้นเมื่อจบงาน ต้องตกลงกับระยะเก็บ provider ก่อน pilot สิทธิ์ลบครอบคลุม object, queue, records และวงจร backup
- **การสังเกตการณ์** ใช้ correlation ID ที่ไม่ใช่อีเมล วัด oldest queue age, webhook reject, parse outcomes, reminder accepted/unknown, bounce และ object เกิน TTL หลีกเลี่ยง body, credentials, receipt amount และ email ใน log แจ้งผู้ดูแลเมื่อการส่งซ้ำหรือ object เกินอายุเกิดขึ้น
- **Deploy** ใช้ migration แบบเพิ่มก่อนและเปลี่ยนพฤติกรรมด้วย flag เปิดทีละส่วน ได้แก่ account/import, inbound และ reminders เมื่อมี incident ให้หยุดรับหรือส่งของโมดูลที่กระทบ ทิ้งหลักฐานสถานะในคิวไว้ reconciliation แล้วจึง resume
- **ตรวจรับ** ใช้ DB จริงสำหรับ transaction, tenancy, race และ restore ใช้ provider sandbox สำหรับ webhook signature, replay, timeout และ bounce CI ตรวจ API contract และ Playwright สำหรับสองบัญชี สองเครื่อง และการย้ายซ้ำ
- **เจ้าของ** Tech Lead ดูแลสัญญาข้อมูลและการรีวิวสิทธิ์ Backend ดูแลคิวและ email adapters ผู้ดูแลระบบดูแล deploy, alerts และ restore QA ถือชุดหลักฐานตรวจรับ Product ตัดสิน scope ของ providers, เวลาเตือน และเกณฑ์ pilot

**จุดส่งต่อ** Phase 3 อ่าน Subscription ปัจจุบันและ Receipt ที่ยืนยันแล้วผ่านสัญญาใน backend Phase 4 เพิ่มแหล่งนำเข้าและ parser ที่สร้าง Candidate ผ่านกติกาเดียวกัน

[กลับไปสารบัญเอกสาร WhatSubb](./whatsubb-phase-documents.md)
