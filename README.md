# WhatSubb

WhatSubb ช่วยรวมรายการสมัครสมาชิก ดูค่าใช้จ่ายเฉลี่ยต่อเดือนแยกตามสกุลเงิน และเห็นบิลที่ใกล้ถึงกำหนด เวอร์ชันปัจจุบันเป็น Next.js static web ที่รองรับมือถือและเดสก์ท็อป WhatSubb เป็นเว็บอย่างเดียว ไม่มีแอปมือถือแยก ขอบเขตงานทั้งหมดอยู่ใน [WhatSubb Feature List](https://docs.google.com/document/d/1539MLMcPieQia7dhxdEPGPSHD86GDEDA0mu23h5JjMU/edit)

## เริ่มใช้งาน

ใช้ Node.js 22 ตาม [GitHub Actions](.github/workflows/quality.yml) แล้วรันจากราก repository

```bash
npm ci
npm run dev
```

เปิด `http://localhost:3000` สำหรับหน้าแรก (`/`) หรือ `http://localhost:3000/login/` สำหรับสมัครสมาชิกและเข้าสู่ระบบ เมื่อเข้าสู่ระบบแล้วจะไปที่ `/app/` ส่วน `/tracker/` จะส่งต่อไปที่ `/app/` อัตโนมัติ มีหน้าร่าง `/terms/` และ `/privacy/` สำหรับดู static build ใช้ `npm run build` แล้ว `npm start`

## รัน API บัญชีและ Tracker

ใช้ PostgreSQL และ SMTP (ในเครื่องใช้ SMTP sandbox เช่น Mailpit) ตั้ง `DATABASE_URL`, `SMTP_URL` (หรือ `BREVO_API_KEY` ซึ่ง API จะเลือกใช้ก่อน), `MAIL_FROM` และ `WEB_ORIGIN` ให้ตรงกับ origin ของเว็บ และหากต้องการเปิดเข้าสู่ระบบด้วย Google ให้ตั้ง `GOOGLE_CLIENT_ID` และ `GOOGLE_CLIENT_SECRET` (Redirect URI ใช้ `<WEB_ORIGIN>/api/v1/auth/google/callback`) จากนั้นรัน `npm run db:migrate` และ `npm run api:start` โดยปริยาย API ฟังที่ `127.0.0.1:3001/api/v1` เปลี่ยนได้ด้วย `API_HOST` และ `API_PORT` เมื่อวางหลัง reverse proxy ให้ส่ง `/api/v1/` จาก origin เดียวกันผ่าน HTTPS หากต้องจำกัดคำขอตาม IP ของผู้ใช้ ให้ตั้ง `TRUSTED_PROXY` เป็น IP/CIDR ของ proxy ที่เขียน forwarded headers ใหม่

สำหรับทดลองในเครื่อง ให้รัน `npm run build` แล้วใช้ `SERVE_WEB=1 WEB_ORIGIN=http://127.0.0.1:3001 npm run api:start` หลังตั้งค่า PostgreSQL และ SMTP ข้างต้น เปิด `http://127.0.0.1:3001/` เพื่อดูหน้าแรก หรือ `http://127.0.0.1:3001/login/` เพื่อสมัครสมาชิก ยืนยันรหัส 6 หลักจากอีเมล และเข้าสู่ระบบไปที่ `/app/`

API ยืนยันตัวตนประกอบด้วย `POST /auth/signup`, `POST /auth/verify-email`, `POST /auth/resend-verification`, `POST /auth/login`, `POST /auth/forgot-password`, `POST /auth/verify-reset-code`, `POST /auth/reset-password`, `GET /auth/google`, `GET /auth/google/callback` และ `POST /auth/logout` ทุกคำขอที่เปลี่ยนข้อมูลต้องมี header `Origin` ตรงกับ `WEB_ORIGIN` รหัส 6 หลักมีอายุ 10 นาที รหัสผ่านเข้ารหัสด้วย scrypt การเข้าสู่ระบบผิดพลาดถูกจำกัดที่ 5 ครั้งต่ออีเมลใน 15 นาที เมื่อเข้าสู่ระบบสำเร็จ API ส่ง session cookie `__Host-whatsubb` อายุ 30 วัน ใช้กับ `GET/PATCH /me` และ `/subscriptions`

ใช้ `GET/POST /subscriptions` และ `GET/PATCH/DELETE /subscriptions/:id` เช่นสร้างด้วย `{"name":"Music","amountInMinorUnits":13900,"currency":"THB","cycle":"monthly"}` การแก้และลบต้องส่งค่า `ETag` ล่าสุดใน `If-Match` หากขาด header ได้ 428 หากรุ่นเก่าได้ 412 ให้อ่านรายการใหม่ รายการที่ไม่มีในบัญชีตอบ 404

## Deploy production (branch `main`)

`main` คือ production ส่วน `develop` ไม่ deploy เมื่อ push ขึ้น `main` แล้ว Quality ผ่าน ระบบจะ deploy สองส่วนดังนี้

| ส่วน | ที่ deploy | ไฟล์ที่ควบคุม |
|---|---|---|
| เว็บ (static export) | Cloudflare Pages | `.github/workflows/deploy-web.yml` |
| `/api/*` บนโดเมนเว็บ | Pages Function ส่งต่อไปที่ API เพื่อให้เว็บกับ API อยู่ origin เดียวกัน | `functions/api/[[path]].js` |
| API และ PostgreSQL | Render (deploy อัตโนมัติจาก `main` หลัง GitHub checks ผ่าน ก่อนเริ่ม API จะรัน migration) | `render.yaml` |

ตั้งค่าครั้งแรก

1. Cloudflare: สร้างโปรเจกต์ Pages ชื่อ `whatsubb` แบบ Direct Upload ใน dashboard ไปที่ Settings → Variables ตั้ง `API_ORIGIN` เช่น `https://whatsubb-api.onrender.com`
2. GitHub: ใน Settings → Secrets and variables → Actions ใส่ secret `CLOUDFLARE_API_TOKEN` (ใช้สิทธิ์ Cloudflare Pages: Edit) และ `CLOUDFLARE_ACCOUNT_ID` ใส่ variable `PRODUCTION_WEB_URL` และใส่ `CLOUDFLARE_PAGES_PROJECT` เฉพาะเมื่อโปรเจกต์ไม่ได้ชื่อ `whatsubb`
3. Render: ใช้ New → Blueprint แล้วเลือก repo นี้ ใส่ `WEB_ORIGIN` เป็น URL ของเว็บ production ใส่ `MAIL_FROM`, `BREVO_API_KEY` (แพ็กเกจฟรีของ Render บล็อกพอร์ต SMTP ขาออก production จึงส่งอีเมลผ่าน Brevo HTTP API), `GOOGLE_CLIENT_ID` และ `GOOGLE_CLIENT_SECRET` โดยตั้ง Authorized redirect URI ใน Google Cloud เป็น `<WEB_ORIGIN>/api/v1/auth/google/callback`
4. รัน workflow "Deploy web (production)" ด้วยมือได้จากแท็บ Actions เมื่อต้องการ deploy ซ้ำ

ข้อจำกัดของแพ็กเกจฟรีของ Render

- API หลับเมื่อไม่มีคนใช้ คำขอแรกหลังหลับจะช้า
- PostgreSQL ฟรีหมดอายุภายใน 30 วัน ก่อนเก็บข้อมูลจริงต้องเปลี่ยน `plan` ใน `render.yaml` เป็นแพ็กเกจเสียเงิน

## สถานะของระบบ

| Phase | สถานะและขอบเขต |
|---|---|
| 1 · Manual Tracker | มีเว็บใช้งานได้ เพิ่มรายการเองหลังเข้าสู่ระบบ รองรับ THB/USD และรอบรายเดือนหรือรายปี |
| 2 · บัญชีและอีเมล | มี NestJS API สำหรับยืนยันอีเมล จัดการ session และ CRUD รายการตามบัญชีบน PostgreSQL มีหน้าแรก สมัครและเข้าสู่ระบบด้วยรหัสผ่านหรือ Google หน้า Tracker (`/app/`) ใช้ได้เฉพาะเมื่อเข้าสู่ระบบ |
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
| `npm run test:bdd` | Cucumber ที่รันได้ปัจจุบันอยู่ใน [`tests/bdd/tracker.feature`](tests/bdd/tracker.feature) และ [`tests/bdd/auth.feature`](tests/bdd/auth.feature) |
| `npm run test:types` | ตรวจ TypeScript ใช้หลัง build เมื่อต้องตรวจชนิดข้อมูลที่ Next.js สร้าง |
| `npm run test:e2e` | Playwright ทดสอบ static build ทั้งเดสก์ท็อปและมือถือจำลอง เตรียมด้วย `npx playwright install chromium` และ `npm run build` |
| `npm run test:account` | ตรวจ Tracker สอง session ด้วย Chromium, NestJS และ PostgreSQL จริง ต้องมี Docker, Chromium และ static build |
| `npm run test:integration` | เทสต์ PostgreSQL 16 แบบแยกฐานข้อมูลผ่าน Testcontainers ต้องเปิด Docker ไม่ต้องตั้ง `DATABASE_URL` สำหรับคำสั่งนี้ |

สำหรับ apply migrations กับฐานข้อมูลพัฒนาที่สร้างไว้แล้ว ให้ตั้ง `DATABASE_URL` ของฐานนั้นแล้วรัน `npm run db:migrate` ดูแบบจำลองและข้อบังคับใน [Architecture Phase 2](outputs/whatsubb-phase-2-architecture.md) ส่วน coverage ที่วางไว้สำหรับ Cucumber Phase 2–4 ดูใน [แผนทดสอบ](outputs/whatsubb-quality-testing-plan.md)
