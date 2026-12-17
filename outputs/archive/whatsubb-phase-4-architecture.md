> [WhatSubb Roadmap](../whatsubb-roadmap.md) ใช้แทนแผนฉบับนี้แล้ว เอกสารนี้เก็บไว้อ้างอิงย้อนหลัง

# WhatSubb · สถาปัตยกรรม Phase 4
**เอกสารแนบ ส่งต่อใบเสร็จทางอีเมล และ LLM OCR**

สถานะ พัฒนาแล้ว (pluggable adapters + synthetic eval set) · ปรับปรุง 17 ธันวาคม 2026 · อ้างอิง [ข้อกำหนด Phase 4](./whatsubb-phase-4-notes.md), [Architecture Phase 2](./whatsubb-phase-2-architecture.md) และ [WhatSubb Feature List](https://docs.google.com/document/d/1539MLMcPieQia7dhxdEPGPSHD86GDEDA0mu23h5JjMU/edit) (C-28 ถึง C-32)

## 1. โครงระบบ

เพิ่มสามโมดูลใน backend เดียวกับ Phase 2 และใช้ worker กับคิว PostgreSQL ชุดเดิม

```mermaid
flowchart LR
    U["ผู้ใช้"] -->|"อัปโหลด"| A["API"]
    U -->|"ส่งต่ออีเมล"| I["ผู้ให้บริการรับอีเมล"]
    I -->|"Webhook ที่ตรวจลายเซ็น"| A
    A --> S[("Object storage แบบ private")]
    A --> D[("PostgreSQL · เอกสาร ข้อเสนอ คิวงาน")]
    W["Worker"] --> D
    W --> S
    W -->|"เฉพาะเอกสารที่ผู้ใช้ยินยอม"| L["ผู้ให้บริการ LLM"]
    U -->|"ตรวจและยืนยัน"| A
```

| โมดูล | หน้าที่ | รหัส |
|---|---|---|
| Documents | รับไฟล์ ตรวจชนิดและขนาด เก็บแบบ private ออก signed URL ลบไฟล์ | C-28, C-19 |
| Inbound | ที่อยู่รับต่อบัญชี ตรวจลายเซ็น webhook ตรวจผู้ส่ง กันซ้ำ แตกไฟล์แนบเป็น Document | C-29 |
| Extraction | เรียก LLM OCR สร้าง Candidate เก็บผลต่อช่องพร้อมความมั่นใจและข้อความอ้างอิง | C-30, C-32 |
| Review | แสดง Candidate ให้ตรวจ ยืนยันแล้วอัปเดตรายการและประวัติการจ่ายในธุรกรรมเดียว | C-31 |

## 2. แบบจำลองข้อมูล

ทุกตารางมี `account_id` และ composite FK แบบเดียวกับ Phase 2

| Entity | ฟิลด์หลัก |
|---|---|
| `documents` | `id`, `subscription_id` (ว่างได้), `car_id` (ว่างได้), `source` (`upload`/`email`), `mime_type`, `size_bytes`, `sha256`, `storage_key`, `created_at`, `delete_after` |
| `receipt_addresses` | ที่อยู่สุ่มยาวคาดเดายาก, `active`, หมุนหรือปิดได้ |
| `inbound_deliveries` | `provider_event_id` (unique), `received_at`, `status`, `raw_expires_at` |
| `extraction_jobs` | `document_id`, `state` (`queued`/`reading`/`ready`/`failed`), `attempt`, `model_id`, `prompt_version`, `error_code` |
| `candidates` | `document_id`, `state` (`awaiting_review`/`confirmed`/`skipped`), ช่องที่อ่านได้ และ `fields_meta` (ความมั่นใจ ข้อความอ้างอิง ตำแหน่งหน้า) ต่อช่อง, `version` |
| `candidate_decisions` | การตัดสินของผู้ใช้ ช่องที่แก้ ใช้วัด C-32 |

ช่องที่อ่านได้มีชุดเดียวกับรายการของ Phase 1: ชื่อ ยอดหน่วยย่อย สกุลเงิน รอบจ่าย วันครบกำหนด วันที่จ่าย วันสิ้นสุดทดลอง เลขอ้างอิง และประเภทเอกสาร (`receipt`, `insurance_policy`, `vehicle_tax`, `other`)

## 3. การรับไฟล์ (C-28)

- รับ JPEG, PNG, PDF ตรวจจาก magic bytes ไม่เชื่อนามสกุลหรือ content type ที่ส่งมา จำกัดขนาดต่อไฟล์และจำนวนหน้า PDF (ค่าที่ต้องตกลงก่อน pilot)
- สแกนมัลแวร์ก่อนเปิดให้ดาวน์โหลด PDF ที่มี JavaScript หรือเข้ารหัสถูกปฏิเสธ
- เก็บใน object storage แบบ private เข้ารหัสขณะเก็บ เปิดดูผ่าน signed URL อายุสั้นที่ออกให้เจ้าของบัญชีเท่านั้น
- ใช้ `sha256` ต่อบัญชีเพื่อเตือนไฟล์ซ้ำ

## 4. รับอีเมล (C-29)

- ตรวจลายเซ็นและเวลาของ webhook จาก raw body ก่อนรับ payload ผูกผู้รับกับบัญชีจากที่อยู่รับ
- รับเฉพาะผู้ส่งที่เป็นอีเมลยืนยันแล้วของบัญชี และใช้ผลตรวจ SPF/DKIM/DMARC ที่ผู้ให้บริการส่งมา การเทียบ From อย่างเดียวไม่พอ
- `provider_event_id` unique ทำให้ event ซ้ำได้ผลเดิม บันทึก delivery และงานก่อนตอบรับ webhook
- แปลง HTML เป็นข้อความโดยไม่โหลด resource ภายนอก ไฟล์แนบที่รองรับกลายเป็น Document ผ่านกติกาเดียวกับข้อ 3
- ต้นฉบับอีเมลเก็บชั่วคราวและลบเมื่อประมวลผลเสร็จหรือเกินอายุสูงสุด (เสนอ 24 ชั่วโมง) มีงาน cleanup สำหรับไฟล์ที่ค้าง

## 5. LLM OCR (C-30)

- **ความยินยอม** worker ส่งเอกสารให้ผู้ให้บริการ LLM เฉพาะบัญชีที่ยินยอมแล้ว บันทึกเวลายินยอมและรุ่นข้อความที่แสดง
- **รูปแบบผลลัพธ์** บังคับ structured output ตาม JSON schema ที่มีทุกช่องในหัวข้อ 2 ทุกช่องมี `value` (หรือ null), `confidence` 0–1 และ `evidence` (ข้อความสั้นจากเอกสาร) ผลที่ไม่ผ่าน schema ถือว่าอ่านไม่สำเร็จ
- **การตรวจหลังอ่าน** ตรวจผลด้วยกฎของ `lib/` เดิม เช่น ยอดเป็นบวก สกุลเงินรองรับ วันที่มีอยู่จริง ถ้าไม่ผ่านให้ทำเครื่องหมายไม่แน่ใจ ช่องที่ความมั่นใจต่ำกว่าเกณฑ์ก็ทำเครื่องหมายเช่นกัน
- **ข้อความในเอกสาร** ถือเป็นข้อมูล ไม่ใช่คำสั่ง prompt ระบุชัด และผลทุกกรณีต้องผ่านการยืนยันของผู้ใช้
- **ผู้ให้บริการและโมเดล** ยังไม่เลือก ต้องรองรับภาษาไทย อ่านรูปและ PDF ได้ ให้ structured output มีข้อตกลงไม่นำข้อมูลไปฝึก และเลือกจากผล C-32 เก็บ `model_id` และ `prompt_version` ทุกงาน
- **ต้นทุนและอัตรา** จำกัดจำนวนเอกสารต่อบัญชีต่อวัน ตั้ง timeout และ retry แบบมีขอบเขต บันทึกจำนวน token หรือหน้าต่องานเพื่อติดตามต้นทุน

## 6. ตรวจและยืนยัน (C-31)

- `GET /candidates?state=awaiting_review` และ `GET /candidates/:id` คืนช่อง ความมั่นใจ ข้อความอ้างอิง ลิงก์เอกสาร และรายการเดิมที่อาจตรงกัน (ชื่อใกล้เคียง สกุลและรอบเดียวกัน)
- `POST /candidates/:id/decision` รับ `create` / `update` / `skip` พร้อม `version` ของ Candidate และของรายการที่จะอัปเดต และช่องที่ผู้ใช้แก้แล้ว
- การยืนยันล็อก Candidate ตรวจ version ของรายการ แล้วสร้างหรืออัปเดตรายการ เพิ่มประวัติการจ่ายเมื่อมีวันที่จ่าย ผูกเอกสาร และบันทึก decision ในธุรกรรมเดียว version ไม่ตรงตอบ conflict ให้โหลดใหม่
- งานเตือนของ Phase 2 คำนวณใหม่ตามรายการที่เปลี่ยน

## 7. วัดความแม่นยำ (C-32)

- ชุดเอกสารทดสอบ: ใบเสร็จ กรมธรรม์ และเอกสารภาษีรถ ทั้งไทยและอังกฤษ ใช้เอกสารสังเคราะห์หรือปกปิดข้อมูลแล้วเท่านั้น พร้อมคำตอบอ้างอิงต่อช่อง เก็บใน repo หรือที่เก็บทดสอบที่เข้าถึงได้เฉพาะทีม
- สคริปต์ประเมินรันกับโมเดลและ prompt ที่เลือก รายงานต่อช่อง: ถูก, ผิด, ว่างถูก (เอกสารไม่มีค่า), ว่างผิด (มีค่าแต่อ่านไม่ได้) แยกตามภาษาและประเภทเอกสาร
- `npm run eval:receipts -- --provider=fake` ใช้ข้อมูลสังเคราะห์สำหรับตรวจเกณฑ์และรายงานอัตราช่องที่ต้องแก้เทียบกับคำตอบอ้างอิง `--provider=gemini` ใช้ Chromium แสดงข้อความสังเคราะห์เป็น JPEG, PNG และ PDF ก่อนส่งให้โมเดล ต้องติดตั้ง `npx playwright install chromium` และตั้ง `GEMINI_API_KEY`
- ในการใช้งานจริง วัดสัดส่วนช่องที่ผู้ใช้แก้จาก `candidate_decisions`
- เปลี่ยนโมเดลหรือ prompt ต้องรันชุดนี้ก่อนและผลต้องไม่ต่ำกว่าเดิม

## 8. ความปลอดภัย การลบ และการเปิดใช้

- แยกสิทธิ์ API, worker และงานลบ worker เท่านั้นที่เรียกผู้ให้บริการ LLM ด้วย key ที่เก็บเป็น secret
- log ไม่มีเนื้อหาเอกสาร ยอด เลขอ้างอิง หรืออีเมล ใช้ correlation ID
- ลบเอกสารหรือบัญชี (C-19) ลบ object, Candidate ที่ยังรอตรวจ และงานค้าง รายการที่ยืนยันแล้วอยู่ต่อจนผู้ใช้ลบเอง
- ตัวชี้วัด: อายุงานในคิว สัดส่วนอ่านไม่สำเร็จ webhook ที่ถูกปฏิเสธ object ที่เกินอายุ ต้นทุนต่อเอกสาร
- หน้าเว็บแสดงฟีเจอร์ใบเสร็จตามปกติบน Render เมื่อการตั้งค่าของบริการใดยังไม่ครบ คำขอที่ต้องใช้บริการนั้นตอบ HTTP 503 พร้อมข้อความ ระบบแนบไฟล์ อ่านเอกสาร และรับอีเมลตรวจการตั้งค่าตามบริการที่แต่ละคำขอต้องใช้

## 9. การทดสอบ

| ชั้น | ครอบคลุม |
|---|---|
| Vitest | ตรวจ schema ผลลัพธ์ กฎทำเครื่องหมายไม่แน่ใจ การจับคู่รายการเดิม |
| Integration | แยกบัญชี ธุรกรรมยืนยัน version conflict webhook ซ้ำ การลบ |
| Evaluation | ชุด C-32 กับ LLM จริงหรือผลบันทึกไว้ ไม่รันใน CI ทุกครั้งเพื่อคุมต้นทุน |
| Playwright | อัปโหลด ตรวจ แก้ ยืนยัน บนจอ 320 px โดยใช้ LLM จำลอง |

## 10. Pluggable Adapters และการตั้งค่า (Environment Variables)

เพื่อแยกความรับผิดชอบและไม่เรียกบริการภายนอกใน dev/CI ระบบใช้ 3 adapter interfaces ใน `apps/api/src/receipts/`:

1. **Inbound Email (`inbound-adapter.ts`)**
   - **ผู้ให้บริการหลักที่เลือก**: **Cloudflare Email Routing + Email Worker** (`provider=cloudflare`, ค่าเริ่มต้น) เพราะเว็บ deploy บน Cloudflare Pages อยู่แล้ว ไม่ต้องเพิ่ม vendor ใหม่ Worker แปลง MIME และ `Authentication-Results` เป็น JSON แล้วเซ็น `X-WhatSubb-Signature: v1=<hmac-sha256(timestamp.rawBody)>` + `X-WhatSubb-Timestamp` (replay window ±300s) ส่งมาที่ `POST /api/v1/inbound/email`
   - มี `BrevoInboundAdapter` (`provider=brevo`) เป็น adapter สำรองผ่าน interface เดียวกัน
   - Env vars: `INBOUND_WEBHOOK_SECRET`, `INBOUND_EMAIL_DOMAIN` (ค่าเริ่มต้น `receipts.whatsubb.local` เฉพาะ dev/test) ตั้งค่าทั้งสองบน Render และ Cloudflare Email Worker พร้อม `WHATSUBB_INBOUND_URL` บน Worker ตาม [รายการตั้งค่า](../../README.md#receipt-deployment-checklist)

2. **LLM OCR (`ocr-adapter.ts`)**
   - ค่าเริ่มต้นใน local dev, test และ CI: `RECEIPT_OCR_PROVIDER=fake` (`DeterministicFakeOcrExtractor`) ไม่มีการเรียก API ภายนอก
   - ผู้ให้บริการจริงหลัง env flag: `RECEIPT_OCR_PROVIDER=gemini` (`GeminiVisionOcrExtractor`, ค่าเริ่มต้นโมเดล `gemini-2.5-flash`) รองรับ JPEG, PNG และ PDF โดยตรงพร้อม structured JSON `responseSchema` และภาษาไทย/อังกฤษ ต้นทุนประมาณ `$0.0004–$0.001` ต่อใบเสร็จ 1 หน้า (paid tier มีข้อตกลงไม่นำข้อมูลไปฝึกโมเดล) ระบบบล็อกการเรียกเมื่อ `NODE_ENV=test`
   - `RECEIPT_OCR_PROVIDER=openrouter` ใช้ `OPENROUTER_API_KEY` และโมเดลเริ่มต้น `google/gemini-3.5-flash-lite` ส่งรูปด้วย `image_url` และ PDF ด้วย `file` บังคับ JSON Schema และกำหนด `data_collection=deny`, `zdr=true` และ `require_parameters=true` โดย PDF ใช้ native file processing [OpenRouter PDF inputs](https://openrouter.ai/docs/guides/overview/multimodal/pdfs)
   - ตั้ง `RECEIPT_OCR_MODEL` และ `RECEIPT_OCR_TIMEOUT_MS` (ค่าเริ่มต้น `30000`) เพื่อเปลี่ยนโมเดลและเวลารอ ตัวเลือก `--provider=openrouter` ใน eval ใช้ชุดเอกสารสังเคราะห์ที่ Chromium สร้างขึ้นเช่นเดียวกับ Gemini

3. **File Storage (`storage.ts`)**
   - Local dev/tests: `RECEIPT_STORAGE_DRIVER=local` (`LocalDiskDocumentStorage` เขียนแบบ atomic + ป้องกัน path traversal ที่ `RECEIPT_STORAGE_DIR` ค่าเริ่มต้น `.data/receipts`) หรือ `memory`
   - Render/production ใช้ `RECEIPT_STORAGE_DRIVER=r2` หรือ `s3` กับ bucket ส่วนตัว ตั้ง `RECEIPT_S3_BUCKET`, `RECEIPT_S3_ENDPOINT`, `RECEIPT_S3_ACCESS_KEY_ID`, `RECEIPT_S3_SECRET_ACCESS_KEY` ระบบใช้ region `auto` และส่งไฟล์ให้เจ้าของผ่าน API [Cloudflare R2 S3 setup](https://developers.cloudflare.com/r2/get-started/s3/)

[กลับไปสารบัญเอกสาร WhatSubb](./whatsubb-phase-documents.md)
