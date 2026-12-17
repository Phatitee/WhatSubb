# WhatSubb

WhatSubb tracks subscriptions and recurring bills. The Schedule shows upcoming charges, monthly averages by currency, and a 12-month forecast. Bills is where you add, edit, and record payments. Calendar shows the full month, and Account holds reminder and data settings. The web app works on mobile and desktop.

## Run locally

Use Node.js 22 and a local PostgreSQL database. Run from the repository root.

```bash
npm ci
export DATABASE_URL=postgresql://127.0.0.1:5432/whatsubb
export WEB_ORIGIN=http://127.0.0.1:3001
export MAIL_FROM=noreply@whatsubb.local
export MAIL_OUTBOX_DIR=/tmp/whatsubb-outbox

npm run db:migrate
npm run build
SERVE_WEB=1 npm run api:start
```

Set `DATABASE_URL` to your development database. Open [the local sign-in page](http://127.0.0.1:3001/login/) to create an account. The six-digit verification code appears in the local outbox. After sign-in, the app opens at `/app/`. The legacy `/tracker/` URL redirects there.

Run `npm run dev` for the Next.js development server on port 3000. To use signed-in routes with hot reload, proxy `/api/v1/` to the API from the same origin and set `WEB_ORIGIN` to that origin. The API binds to `127.0.0.1:3001` by default. Use `API_HOST` and `API_PORT` to change the bind address. If a reverse proxy rewrites forwarding headers, set `TRUSTED_PROXY` to its IP address or CIDR.

### Email and sign-in

| Setting | Use |
|---|---|
| `MAIL_FROM` | Sender address |
| `MAIL_OUTBOX_DIR` | Local JSON outbox for verification, password resets, and reminders |
| `SMTP_URL` | SMTP connection, for example to a local Mailpit sandbox |
| `BREVO_API_KEY` | Brevo HTTP email delivery |
| `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` | Optional Google sign-in. Set the redirect URI to `<WEB_ORIGIN>/api/v1/auth/google/callback` |

### API routes

All routes below are under `/api/v1`. Requests that change data must send an `Origin` that matches `WEB_ORIGIN`.

- **Authentication and account (C-16, C-19)**. Email sign-up, verification, sign-in, and password reset use `/auth/`. `GET /me` returns the account profile and `PATCH /me` updates preferences. `DELETE /me/data` clears tracked data, and `DELETE /me` deletes the account.
- **Bills and categories (C-01–C-05)**. Use `GET/POST /subscriptions` and `GET/PATCH/DELETE /subscriptions/:id`. List requests accept a `category` filter. Edits and deletes use the latest `ETag` in `If-Match`. The API returns 428 for a missing header, 412 for a stale version, and 404 for a bill outside the account.
- **Payments (C-08)**. Use `GET/POST /subscriptions/:id/payments` to list or record payments. `POST /subscriptions/:id/payments/undo` or `DELETE /subscriptions/:id/payments/:paymentId` undoes the latest payment. Advancing a bill preserves its anchor day when a month is shorter.
- **Reminders (C-20, C-21)**. Use `GET/PUT /subscriptions/:id/reminders` to view or set `remindersEnabled` and `reminderOffsets`. The default reminder is three days before the charge at 09:00 in the account's time zone.
- **Bill logos**. Bills support `si:<slug>`, `domain:<host>`, or a default logo. The signed-in `GET /logos?domain=<host>` route fetches and caches approved image types over HTTPS.
- **Receipt attachments and review (C-28–C-32)**. Use `/documents` to upload, view, extract, or delete JPEG, PNG, and PDF files up to 10 MB. Use `/receipt-address` to manage the account's forwarding address and `/inbound/deliveries` to see delivery status. Review the extracted fields under `/candidates` and confirm a create, update, or skip decision. `/receipts/metrics` reports corrections made during review.

### Receipt forwarding and OCR

| Setting | Use |
|---|---|
| `RECEIPT_STORAGE_DRIVER` and `RECEIPT_STORAGE_DIR` | Files are stored on local disk by default under `.data/receipts`. The `memory` driver is available for testing. The storage interface supports adding an S3 or R2 adapter. |
| `INBOUND_WEBHOOK_SECRET` and `INBOUND_EMAIL_DOMAIN` | Set the signing secret and receiving domain for `POST /api/v1/inbound/email`. A Cloudflare Email Worker can send a signed payload, and `?provider=brevo` selects the Brevo payload mapping. |
| `RECEIPT_OCR_PROVIDER`, `GEMINI_API_KEY`, and `RECEIPT_OCR_MODEL` | The default `fake` provider runs locally and in CI. Set `RECEIPT_OCR_PROVIDER=gemini` and supply an API key to enable live extraction. The default Gemini model is `gemini-2.5-flash`. |

See the provider setup, webhook signing contract, and model costs in the [receipt OCR architecture](outputs/archive/whatsubb-phase-4-architecture.md).

A live eval uses installed Chromium to render the synthetic documents. With `GEMINI_API_KEY` configured, run `npm run eval:receipts -- --provider=gemini`. This sends synthetic documents to Gemini and incurs API charges.

### Run the reminder worker

- Run once with `npm run reminders:run`, for example from a cron job.
- Run continuously with `npm run reminders:worker`. The polling interval defaults to 60 seconds and can be changed with `REMINDER_POLL_MS`.
- Set `REMINDER_SCHEDULER_ENABLED=1` when starting the API to run the scheduler in the same process.

The worker uses the same database and mail settings as the API. Set `MAIL_OUTBOX_DIR` for local testing.

## Deploy to production

Deployments come from `main` after the Quality checks pass. The web build goes to Cloudflare Pages, the API runs on Render, and the Pages Function forwards `/api/*` to the API.

| Component | Configuration |
|---|---|
| Static web export | [Cloudflare Pages workflow](.github/workflows/deploy-web.yml) |
| Same-origin API proxy | [Pages Function](<functions/api/[[path]].js>) |
| API, database, and migrations | [Render Blueprint](render.yaml) |

1. Set `API_ORIGIN` in the Cloudflare Pages project to the deployed API origin.
2. Set the GitHub Actions secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, plus the variable `PRODUCTION_WEB_URL`. Set `CLOUDFLARE_PAGES_PROJECT` if the Pages project name differs from `whatsubb`.
3. Set `WEB_ORIGIN`, `MAIL_FROM`, and `BREVO_API_KEY` on Render. For Google sign-in, set the client credentials and register the callback URL for the production web origin.
4. To rerun a web deployment, use **Deploy web (production)** in GitHub Actions.

## Tests

Run `npx playwright install chromium` and `npm run build` before the browser suites. Start Docker before the PostgreSQL suites.

| Command | Coverage |
|---|---|
| `npm run test:unit` | Billing rules, money, dashboard calculations, and shared logic |
| `npm run test:bdd` | Executable tracker, authentication, and receipt OCR scenarios |
| `npm run eval:receipts -- --provider=fake` | Field accuracy, correct-empty rate, and simulated correction rate for synthetic Thai and English documents |
| `npm run test:types` | TypeScript checks |
| `npm run build` | Static production build |
| `npm run test:e2e` | Desktop and mobile Chromium flows against the static build |
| `npm run test:account` | Signed-in Chromium flows against NestJS and PostgreSQL |
| `npm run test:integration` | PostgreSQL migrations and API behavior in isolated containers |

`npm test` runs the unit and BDD suites.

## Project documentation

- [WhatSubb Feature List](https://docs.google.com/document/d/1539MLMcPieQia7dhxdEPGPSHD86GDEDA0mu23h5JjMU/edit)
- [WhatSubb Roadmap](outputs/whatsubb-roadmap.md)
- [Requirements and architecture index](outputs/whatsubb-phase-documents.md)
- [Quality and release plan](outputs/whatsubb-quality-testing-plan.md)
- [Repository workflow](AGENTS.md)

The web app lives in [`app/`](app), [`components/`](components), and [`lib/`](lib). The server, database migrations, and API integration tests live in [`apps/api/`](apps/api).
