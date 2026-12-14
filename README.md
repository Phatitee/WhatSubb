# WhatSubb

WhatSubb ช่วยรวมรายการสมัครสมาชิก ดูค่าใช้จ่ายเฉลี่ยต่อเดือนแยกตามสกุลเงิน และเห็นบิลที่ใกล้ถึงกำหนด เวอร์ชันปัจจุบันเป็น Next.js static web ที่รองรับมือถือและเดสก์ท็อป WhatSubb เป็นเว็บอย่างเดียว ไม่มีแอปมือถือแยก ขอบเขตงานทั้งหมดอยู่ใน [WhatSubb Feature List](https://docs.google.com/document/d/1539MLMcPieQia7dhxdEPGPSHD86GDEDA0mu23h5JjMU/edit)

## เริ่มใช้งาน

ใช้ Node.js 22 ตาม [GitHub Actions](.github/workflows/quality.yml) แล้วรันจากราก repository

```bash
npm ci
npm run dev
```

เปิด `http://localhost:3000` สำหรับหน้าแรก หรือ `http://localhost:3000/tracker/` สำหรับเพิ่ม แก้ และลบรายการ Phase 1 เก็บข้อมูลในเบราว์เซอร์ที่ใช้กรอก โดยแยกตาม origin สำหรับดู static build ใช้ `npm run build` แล้ว `npm start`

## สถานะของระบบ

| Phase | สถานะและขอบเขต |
|---|---|
| 1 · Manual Tracker | มีเว็บใช้งานได้ เพิ่มรายการเองในเบราว์เซอร์ รองรับ THB/USD และรอบรายเดือนหรือรายปี |
| 2 · บัญชีและอีเมล | มี PostgreSQL migrations และเทสต์ฐานข้อมูล งานถัดไปคือ API บัญชีและ Tracker จากนั้นใช้บัญชีเดียวกันบนเว็บได้ทุกเครื่อง รับใบเสร็จที่ส่งต่อ และส่งอีเมลเตือน |
| 3 · Dashboard | อยู่ในแผนสำหรับเว็บ ครอบคลุมบิลใกล้ถึงกำหนด การทบทวน ประวัติยอดจ่าย และผลจำลองถ้าไม่ต่อ |
| 4 · AI, Gmail และราคา | ข้อเสนอสำหรับอ่านอีเมล ให้ผู้ใช้ตรวจข้อมูลก่อนบันทึก และเทียบข้อเสนอราคา การเชื่อม Gmail สาธารณะขึ้นกับการตรวจตามสิทธิ์ที่ใช้จริง |

## เอกสารและทางเริ่มงาน

| เมื่อจะทำอะไร | เปิดเอกสาร |
|---|---|
| ดูขอบเขตฟีเจอร์ (C-xx, O-xx) และสูตรคำนวณ | [WhatSubb Feature List](https://docs.google.com/document/d/1539MLMcPieQia7dhxdEPGPSHD86GDEDA0mu23h5JjMU/edit) |
| เข้าใจข้อกำหนดหรือทบทวนสถาปัตยกรรม | [สารบัญ BRD และ Architecture Phase 1–4](outputs/whatsubb-phase-documents.md) |
| เลือกงานตามลำดับ ดูสิ่งที่ต้องส่งมอบ | [Task Breakdown Phase 1–3](outputs/whatsubb-task-breakdown-phase-1-3.md) |
| ดูเทสต์ที่รันได้ ผลล่าสุด และงานค้างก่อนเปิด pilot | [แผนทดสอบและส่งมอบ](outputs/whatsubb-quality-testing-plan.md) |
| ให้ coding agent เริ่มหรือกลับมาทำต่อ | [AGENTS.md](AGENTS.md) และสกิลใน [`.claude/skills/`](.claude/skills) |

โค้ดเว็บอยู่ใน [`app/`](app), [`components/`](components) และ [`lib/`](lib) ส่วน [`apps/api/`](apps/api) มี migrations และ integration tests สำหรับฐานข้อมูล Phase 2

## รันเทสต์

| คำสั่ง | ขอบเขต |
|---|---|
| `npm test` | Vitest และ Cucumber |
| `npm run test:bdd` | Cucumber ที่รันได้ปัจจุบันมีฉาก Phase 1 ใน [`tests/bdd/tracker.feature`](tests/bdd/tracker.feature) |
| `npm run test:types` | ตรวจ TypeScript ใช้หลัง build เมื่อต้องตรวจชนิดข้อมูลที่ Next.js สร้าง |
| `npm run test:e2e` | Playwright ทดสอบ static build ทั้งเดสก์ท็อปและมือถือจำลอง เตรียมด้วย `npx playwright install chromium` และ `npm run build` |
| `npm run test:integration` | เทสต์ PostgreSQL 16 แบบแยกฐานข้อมูลผ่าน Testcontainers ต้องเปิด Docker ไม่ต้องตั้ง `DATABASE_URL` สำหรับคำสั่งนี้ |

สำหรับ apply migrations กับฐานข้อมูลพัฒนาที่สร้างไว้แล้ว ให้ตั้ง `DATABASE_URL` ของฐานนั้นแล้วรัน `npm run db:migrate` ดูแบบจำลองและข้อบังคับใน [Architecture Phase 2](outputs/whatsubb-phase-2-architecture.md) ส่วน coverage ที่วางไว้สำหรับ Cucumber Phase 2–4 ดูใน [แผนทดสอบ](outputs/whatsubb-quality-testing-plan.md)
