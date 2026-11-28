# WhatSubb · สถาปัตยกรรม Phase 4
**ระบบอ่านใบเสร็จด้วย AI, Gmail Connector และระบบเทียบข้อเสนอ**

สถานะ แบบออกแบบที่เสนอ · อ้างอิง [ข้อกำหนดและบันทึก Phase 4](./whatsubb-phase-4-notes.md), [Architecture Phase 2](./whatsubb-phase-2-architecture.md) และ [Architecture Phase 3](./whatsubb-phase-3-architecture.md)

## 1. โครงระบบและทางเลือกในการส่งมอบ

เพิ่มโมดูลใน NestJS เดิม ใช้ Next.js สำหรับเชื่อม Gmail, ตรวจผลนำเข้า และดูข้อเสนอ PostgreSQL เดิมเก็บสถานะและงานเบื้องหลัง แยก queue types และ feature flags เพื่อเปิด 4A อ่านใบเสร็จ, 4B เทียบข้อเสนอ และ 4C เชื่อม Gmail ได้อิสระ ใช้ provider adapter สำหรับบริการที่ต้องเชื่อมจริง ได้แก่ Gmail, โมเดล AI และแหล่งราคา กติกาการยืนยันใบเสร็จใช้เส้นทางเดียวกับ Phase 2

```mermaid
flowchart TD
    U["WhatSubb · Settings and review"] --> G["Gmail Connector"]
    G --> M["Gmail API"]
    G --> E["Receipt processing"]
    F["Forwarded receipt · Phase 2"] --> E
    E --> A["Rules and AI extraction"]
    A --> R["Receipt candidate · user review"]
    U --> R
    R --> T["Confirmed evidence or subscription event"]
    U --> C["Offer comparison"]
    C --> P["Public price sources"]
    C --> N["Deterministic price calculation"]
```

| โมดูล | ความรับผิดชอบและสัญญา |
|---|---|
| Gmail Connector | จัด consent, OAuth credentials, คำขอค้น, sync progress และการตัดการเชื่อม คืน envelope และที่มาให้ Receipt processing |
| Receipt processing | ตรวจชนิดและที่มาของข้อมูล ใช้ parser ตามลำดับ ส่งผลแบบมีหลักฐานเข้าสู่ขั้นตอนตรวจผู้ใช้ |
| Offer comparison | รับบริการหรือรุ่นและตลาด เรียกแหล่งราคาที่ได้รับอนุญาต เก็บ snapshot จับคู่ความเทียบได้ และใช้สูตรจัดอันดับ |
| Tracker, Receipts, Reminders | เก็บรายการที่ผู้ใช้ยืนยัน ประวัติจ่ายจริง และการเตือน ตามสัญญาเดิม เหตุการณ์ประกาศราคาใช้ชนิดข้อมูลแยกจาก Receipt ชำระแล้ว |

## 2. ข้อมูลและ API

| Entity | ฟิลด์สำคัญและกฎ |
|---|---|
| GmailConnection, ConsentRecord | account ID, provider subject, scopes, สถานะ active / needs reauth / revoked, timestamp, disclosure version และ token reference ที่เข้ารหัส บันทึกการเปิดสิทธิ์อ่านและการส่งให้ผู้ประมวลผลเป็นคนละเหตุการณ์ |
| GmailSearchRun, ImportedMessage | connection, ช่วงวันที่, job status, ผลการประมวลผล และ provider message ID ใช้ unique ภายในบัญชีและ Gmail mailbox เดิมเมื่อเชื่อมใหม่ มีการบันทึก lineage ถึง Candidate และผลที่ยืนยัน |
| ExtractionAttempt | Candidate ID, parser/schema/model version, สถานะ, latency และ token count กรณีเรียก AI ข้อมูลดิบไม่อยู่ในบันทึกสถานะ |
| SubscriptionEvent | ประเภท renewal notice, price change หรือ trial ending เก็บค่าเดิมและค่าใหม่เท่าที่พบ วันที่มีผล หลักฐานและผลยืนยัน เชื่อม Subscription ผ่าน account ID |
| OfferSnapshot | provider/seller, source URL, fetchedAt, market, SKU หรือ plan, feature/quantity, สกุล, โครงราคา, term, eligibility, availability และ expiry/stale flag |
| ComparisonRun | account, baseline ที่ผู้ใช้เลือก, เงื่อนไขตลาดและ snapshot IDs เก็บผลตามอายุที่ตกลง ข้อมูลราคาเปิดเผยใช้ snapshot ร่วมได้เมื่อไม่มีข้อมูลบัญชีรวมอยู่ |

| เส้นทางที่เสนอ | การใช้งาน |
|---|---|
| `POST /integrations/gmail/connect`, `GET /integrations/gmail/callback` | เริ่มเชื่อมจาก session ที่มีอยู่ ตรวจ OAuth state, PKCE, redirect URI และเจ้าของการเชื่อมก่อนบันทึก |
| `GET /integrations/gmail`, `DELETE /integrations/gmail` | แสดงสถานะที่ผู้ใช้แก้ไขได้ ตัดการเชื่อมและเริ่มเพิกถอน โดยแยกคำสั่งลบข้อมูลที่นำเข้าให้ผู้ใช้เห็น |
| `POST /integrations/gmail/search-runs`, `GET /integrations/gmail/search-runs/:id` | รับช่วงเวลาที่ผู้ใช้เลือก คืน 202 กับ run ID และสถานะ queued, running, completed, partial หรือ failed กำหนดเพดานต่อบัญชีและกันคำขอซ้ำ |
| `POST /receipt-candidates/:id/decision` | ใช้ workflow Phase 2 พร้อมชนิดเอกสาร ยืนยันหลักฐานชำระเงินจริงหรือบันทึกเหตุการณ์พร้อมวันมีผล |
| `POST /comparisons`, `GET /comparisons/:id` | ค้นแบบงานเบื้องหลัง คืน snapshot พร้อมต้นทุน ค่าใช้จ่ายที่ไม่รู้ เงื่อนไข วันอ้างอิง และเหตุผลที่เทียบไม่ได้ |

## 3. Gmail และวงจรชีวิตข้อมูล

1. เปิดการเชื่อมหลังการแจ้งในแอป ระบุว่าดึงอีเมลเพื่อค้นใบเสร็จ แจ้งต่ออายุ และแจ้งเปลี่ยนราคา อธิบายผู้รับข้อมูลภายนอกและวิธีลบ แยกการเชื่อม Gmail จากการเข้าบัญชี WhatSubb
2. API เก็บ OAuth token แบบเข้ารหัสและผูกกับ account และ Gmail identity ใช้ `gmail.readonly` เป็น scope ที่เสนอสำหรับ prototype แบบค้นข้อความ โดย Tech Lead ต้องตรวจ scope ขั้นต่ำก่อนยื่น หลีกเลี่ยงสิทธิ์ส่งหรือแก้ข้อความ
3. Pilot เริ่มจากค้นตามคำสั่งและช่วงจำกัด ข้อเสนอเริ่มต้น 30 วันและไม่เกิน 100 Candidate message IDs ต่อรอบ พร้อมสถานะว่าค้นได้บางส่วน จำกัด sender หรือคำค้นตามฟีเจอร์ จากนั้นอ่าน body เฉพาะข้อความที่เข้าเงื่อนไข ใช้ message ID กันซ้ำในบัญชีเดียวและตรวจใบเสร็จซ้ำข้าม Forward กับ Gmail ตามตัวอ้างอิงที่เชื่อถือได้
4. ต้นฉบับและเนื้อหาชั่วคราวใช้กติกาอายุของ Phase 2 โดยเก็บเฉพาะเวลาที่จำเป็น หลังประมวลผลเหลือ Candidate และข้อความอ้างอิงที่จำเป็น จำกัดขนาด body และจำนวนหน้า อ่าน HTML แบบไม่มี active content หรือโหลด resource ภายนอก ไฟล์แนบเข้าขอบเขตเมื่อมี parser ที่แยกสภาพแวดล้อมและผ่านการตรวจ
5. Rate limit รวมและรายบัญชี Retry เฉพาะ error ชั่วคราวตาม backoff ของ provider และ checkpoint หลังบันทึกผลของหน้าแล้ว เมื่อ token หมดสิทธิ์หรือถูกถอน ให้หยุดและแสดงให้เชื่อมใหม่ การ sync อัตโนมัติเป็นทางเลือกหลัง pilot ถ้าเพิ่ม history cursor ให้รองรับ cursor หมดอายุด้วยการค้นใหม่ในช่วงจำกัดและกันซ้ำด้วย ID ตามเดิม [Gmail sync guide](https://developers.google.com/workspace/gmail/api/guides/sync)
6. Disconnect เปลี่ยนสถานะฝั่ง WhatSubb ทันทีและทำให้ job ที่มี connection version เก่าหยุดทั้งก่อนอ่านและก่อนบันทึกผล เพิกถอน token และลบ credential หลังผลชัดเจน ถ้า Google endpoint ชั่วคราวให้แยก credential ไว้เฉพาะงาน revoke ตามอายุที่กำหนด งานลบข้อมูลใช้ lineage เพื่อลบ Candidate, หลักฐาน และข้อมูลที่ต่อยอดจาก Gmail พร้อมจัดการข้อมูลที่ผู้ใช้กรอกเพิ่มตามนโยบายที่แจ้ง งดลบข้อมูลทั้งรายการจากการเดาชื่อซ้ำ

## 4. AI extraction และการตรวจคุณภาพ

- **ลำดับ** กฎคัดอีเมล → template parser → AI fallback เมื่อเอกสารมีโอกาสเกี่ยวข้องและกฎอ่านไม่ครบ → schema validation → Candidate ให้ผู้ใช้ตรวจ กรณีอ่านไม่ได้ยังใช้ฟอร์ม manual
- **ข้อมูลเข้า** ตัดลายเซ็น ส่วนข้อความตอบกลับ ตัวระบุที่ไม่จำเป็น เลขบัตร token หรือลิงก์ยืนยันออกเท่าที่ทำได้ ทำ redaction ก่อนเรียก AI และส่งเฉพาะฟิลด์หรือข้อความที่ฟีเจอร์ต้องใช้ ใช้ synthetic fixtures ทดสอบก่อนเปิดข้อมูลจริง
- **ผลลัพธ์** บังคับ enum ของประเภทเอกสาร จำนวนเงิน สกุล วันจ่าย วันต่ออายุ วันหมดทดลอง และวันราคาใหม่มีผล ผลแต่ละฟิลด์ต้องอ้างอิงหลักฐานที่ตรวจย้อนกลับได้ ฟิลด์ที่ไม่มีหลักฐานใช้ null แยกยอดเดิม ยอดใหม่ และยอดที่ชำระ
- **Prompt injection** ป้อนอีเมลและหน้าเสนอราคาเป็นข้อมูลที่ไม่น่าเชื่อถือ แยกคำสั่งจากเนื้อหา ทำ prompt-injection screening และ validation ของผล จำกัดโมเดลให้ตอบแบบ schema โดยไม่มีเครื่องมือเปิด URL อ่าน mailbox ส่งอีเมล หรือเขียนฐานข้อมูล ทดสอบข้อความที่พยายามสั่งให้เปิดลิงก์หรือเปลี่ยน output ก่อนเพิ่มกลุ่มใช้งาน [Google Workspace Developer Policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy#maintain-a-secure-operating-environment)
- **การยืนยัน** เฉพาะการกระทำของผู้ใช้สร้างหรือเชื่อม Receipt ใน transaction ถ้าเป็นประกาศราคาให้บันทึกเหตุการณ์และวันมีผล Pilot เสนอราคาใหม่ในวันมีผลให้ผู้ใช้เลือกนำไปใช้กับ Tracker เอง เพื่อให้ยอดปัจจุบันและ reminder ยังอ้างอิงสถานะที่ยืนยัน
- **การวัด** สร้าง fixture ไทย/อังกฤษหลายแม่แบบพร้อมคำตอบต่อฟิลด์ วัด precision และ coverage แยกกัน นับ false proposal, edit-free acceptance และต้นทุนต่อ Candidate ที่ผู้ใช้บันทึก ตรวจชุดทดสอบเดิมทุกครั้งที่เปลี่ยน parser, prompt หรือ model ทำ shadow evaluation ก่อนเปลี่ยนเวอร์ชันใน pilot ด้วยข้อมูลที่อนุญาต

## 5. การเทียบข้อเสนอและคำนวณยอดที่จ่ายจริง

เริ่มจากราคาแผนบริการในไทยที่ตรวจได้จากหน้าเว็บทางการ เลือกแหล่งจาก feed, API, หน้าสาธารณะที่อนุญาต หรือ catalog ที่ดูแลเอง เมื่อแหล่งราคาไม่ครอบคลุมให้คืนสถานะข้อมูลไม่พอ ผลค้นระบุว่ายืนยันกับแหล่งใดและเมื่อใด แผนร้านค้าและสินค้าซื้อซ้ำเป็นส่วนขยายที่ต้องเลือกประเภทและสิทธิ์เข้าถึงข้อมูลเพิ่ม

| ขั้นตอน | กฎการทำงาน |
|---|---|
| ระบุสิ่งที่ต้องการเทียบ | สินค้าใช้ SKU/รุ่น ขนาดและจำนวน แผนบริการใช้ตลาด ระยะเวลา ฟีเจอร์ จำนวนผู้ใช้และวิธีเรียกเก็บ ถ้าเป็นบริการทดแทนให้บอกฟีเจอร์ที่ต่างและแสดงเป็นตัวเลือกอีกกลุ่ม |
| รับและเก็บราคา | ใช้ allowlist และ adapter ตามสิทธิ์เข้าถึง ห้ามให้โมเดลเลือก URL ไป fetch เอง ตรวจ redirect ตามรายการโดเมนที่อนุญาตและจำกัดเวลา/ขนาด/อัตราเรียก เก็บเฉพาะ snapshot ของข้อเท็จจริงตามเงื่อนไขแหล่งราคา |
| Normalize | เก็บราคาในหน่วยย่อย สกุลเงิน ประเทศ ระยะโปร ค่าธรรมเนียมที่ทราบ และส่วนลดที่ตรวจสิทธิ์ได้ จัดวันตรวจและ expiry ต่อแหล่ง เสนอ refresh เมื่อผู้ใช้กดดูผลเก่าที่หมดอายุ |
| คำนวณ | ต้นทุน 12 เดือนรวมยอดที่ครบกำหนดในช่วง ค่าบังคับ ภาษีและค่าส่งตามกรณี หักเฉพาะส่วนลดที่ใช้ได้จริง แสดงยอดจ่ายล่วงหน้าและระยะผูกมัด ส่วนต่างใช้ baseline ลบต้นทุนข้อเสนอในตลาดและสกุลเดียวกัน |
| จัดอันดับ | ใช้ราคาและกฎในโค้ด แสดงข้อเสนอมีเงื่อนไขหรือข้อมูลไม่ครบพร้อมเหตุผล ราคาต่างสกุลหรือฟีเจอร์สำคัญต่างกันให้แสดงคู่โดยไม่จัดเป็นผู้ชนะ AI ช่วยจับคู่ชื่อแผนและสรุปเงื่อนไขโดยยึด snapshot |
| แสดงผล | แสดงราคา ณ เวลาตรวจ ลิงก์ต้นทาง ระยะผูกมัด สิทธิ์ลูกค้า และค่าใช้จ่ายที่ยังไม่ทราบ ใช้คำว่า “ถูกที่สุดในแหล่งที่ตรวจ” เฉพาะชุดข้อเสนอที่เปรียบเทียบได้ครบ |

ตัวอย่าง baseline รายเดือน 150 บาทคิดเป็น 1,800 บาทใน 12 เดือน แผนรายปีที่รวมค่าบังคับแล้ว 1,200 บาทและผู้ใช้มีสิทธิ์ แสดงส่วนต่าง 600 บาทใน 12 เดือนและยอดล่วงหน้า 1,200 บาท ถ้าราคานี้ใช้ได้เฉพาะเดือนแรกแต่ไม่มีราคาหลังโปร ระบบแสดงข้อมูลที่ทราบและเว้นส่วนต่าง

**การจำกัดข้อมูลของ price lookup** ใช้คำค้นที่ผู้ใช้ระบุหรือรหัสสินค้า/แผนสาธารณะภายใต้สัญญาที่ตรวจแล้ว คำนวณส่วนต่างกับ baseline ใน WhatSubb ฝั่ง server เก็บยอดของผู้ใช้ อีเมล และ token ไว้ในระบบภายใน การใช้ฟิลด์ที่มี lineage จาก Gmail กับฟีเจอร์นี้ต้องผ่านการทบทวนวัตถุประสงค์และ Limited Use ก่อนเปิดใช้ [Google Workspace Developer Policy](https://developers.google.com/workspace/workspace-api-user-data-developer-policy#limited-use-of-user-data)

## 6. ความปลอดภัย การกำกับ และการเปิดใช้

| เรื่อง | เกณฑ์ก่อนเปิดในกลุ่มที่เกี่ยวข้อง |
|---|---|
| Gmail OAuth | แยก Cloud project ทดสอบและ production ยืนยันโดเมน เอกสาร privacy และหน้าก่อน consent เตรียมวิดีโออธิบาย use case และ scope จำกัดข้อยกเว้นไว้กับเงื่อนไขที่ Google ระบุ เปิด public Gmail หลังการตรวจและการประเมินความปลอดภัยตามขอบเขตจริง [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification) |
| ผู้ประมวลผลและ PDPA | จัดทำ data flow, บันทึกวัตถุประสงค์และฐานกฎหมาย ตรวจการนำข้อมูลไปฝึกโมเดล อายุ log ผู้ประมวลผลช่วงต่อ ที่ตั้งการประมวลผล การโอนข้ามประเทศ และวิธีลบจากผู้ให้บริการ [ตัวบท PDPA](https://mdes.go.th/law/detail/3541pdf) · [ประกาศ ม.28](https://ratchakitcha.soc.go.th/documents/14915.pdf) · [ประกาศ ม.29](https://ratchakitcha.soc.go.th/documents/14913.pdf) |
| งานลบและสิทธิ์ | ตรวจข้ามบัญชี lifecycle token revoke และงานที่ค้างหลัง disconnect รวมถึง Candidate, หลักฐาน, object, logs และระบบผู้ประมวลผลตามอายุและวิธีลบที่แจ้ง |
| ราคาและแหล่งข้อมูล | ตรวจสิทธิ์เข้าถึง ความสด และความครบของต้นทุนบนชุดอ้างอิงก่อนเปิดตลาดหรือหมวดใหม่ ห้ามให้ผลลัพธ์ที่หมดอายุแสดงเป็นราคาปัจจุบัน |
| ความคุ้มค่า | กำหนดงบ AI/วัน เพดานงานและขนาด input ต่อบัญชี วัดอัตรา parse ล้มเหลว งาน Gmail ค้าง ต้นทุนต่อ Candidate ที่ใช้จริง stale offer และราคาไม่ตรงต้นทาง ตกลงค่าเป้าหมายหลังวัด baseline |

**Runbook** เมื่อโมเดลผิดปกติ ให้ปิด AI fallback และใช้ rules กับ manual ได้ เมื่อ Gmail ถูกจำกัดสิทธิ์หรือเสียหาย ให้หยุดคิว Gmail ขณะรักษา Forward ถ้าราคาเก่าหรือแหล่งปิด ให้หยุดแหล่งนั้นและแสดงเวลาตรวจล่าสุดหรือปิดผลเทียบที่ได้รับผลกระทบ ระบุเจ้าของ alert และคิว retry ใน staging ก่อน production และบันทึกผลทดสอบกู้คืน

**เจ้าของการตัดสินใจ** Product ยืนยันตลาด ขอบเขตสินค้า และเกณฑ์คุณภาพ Tech Lead ดูแล integration contracts การแยกข้อมูล และการเปลี่ยนโมเดล ผู้รับผิดชอบข้อมูลดูนโยบาย Google/PDPA และสัญญาผู้ประมวลผล QA ถือชุดใบเสร็จและราคาอ้างอิง ผู้ดูแลระบบถือ kill switches, cost budget และ incident response

[กลับไปสารบัญเอกสาร WhatSubb](./whatsubb-phase-documents.md)
