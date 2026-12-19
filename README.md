# WhatSubb

WhatSubb tracks subscriptions and recurring bills. The Schedule shows upcoming charges, monthly averages by currency, and a 12-month forecast. Bills is where you add, edit, and record payments. Calendar shows the full month, and Account holds reminder and data settings. The web app works on mobile and desktop.

## Run locally

You need these on your computer:

- **Node.js 22 or newer.** Install it from [nodejs.org](https://nodejs.org/) or with a version manager such as nvm or fnm. `node -v` should print v22 or higher.
- **Docker Desktop** on macOS or Windows, or Docker Engine with the Compose plugin on Linux. It runs PostgreSQL 16 for you. You can use your own PostgreSQL 16 instead, as described below.
- **Git**, to clone the repository.

From the repository root, in Terminal on macOS and Linux or PowerShell on Windows, run:

```bash
npm ci
npm run local
```

`npm run local` takes these steps:

1. It copies `.env.example` to `.env` when `.env` does not exist yet. Change local settings in `.env`; Git ignores it.
2. It starts PostgreSQL 16 from [`compose.yaml`](compose.yaml) when nothing answers at `DATABASE_URL`. The first run downloads the image.
3. It applies the database migrations.
4. It builds the web app into `out/` the first time.
5. It starts the API on `127.0.0.1:3001`, which also serves the web app.

Open [http://127.0.0.1:3001/login/](http://127.0.0.1:3001/login/) and create an account. Use `127.0.0.1`, not `localhost`, because the API accepts requests only from `WEB_ORIGIN`. The account browser tests use Chromium at this kind of address, so Chrome and Edge are known to keep the sign-in cookie there.

No real email is sent. Sign-up codes, password reset codes and reminders are saved in `.data/outbox/`. Run `npm run local:mail` in a second terminal to see the newest emails with their six-digit codes. After sign-in, the app opens at `/app/`. The legacy `/tracker/` URL redirects there. Press Ctrl+C to stop the app.

| Command | What it does |
|---|---|
| `npm run local` | Sets up and starts everything as described above |
| `npm run local -- --rebuild` | Rebuilds the web app before starting. Use it after changing `app/`, `components/` or `lib/` |
| `npm run local:db` | Starts only the PostgreSQL container |
| `npm run local:mail` | Shows the five newest emails. `npm run local:mail -- 20` shows twenty |
| `docker compose stop` | Stops the database and keeps its data |
| `docker compose down -v` | Deletes the local database and all of its data |

### Use your own PostgreSQL

Create a user and a database, then set `DATABASE_URL` in `.env`, for example `postgresql://USER:PASSWORD@127.0.0.1:5432/whatsubb`. When that database answers, `npm run local` uses it and does not start Docker.

### Common problems

- **Docker is not available.** Open Docker Desktop and wait until it shows that the engine is running, then run `npm run local` again.
- **Port 5432 is already used by another PostgreSQL.** Set `WHATSUBB_DB_PORT=5433` in `.env`, change the port in `DATABASE_URL` to `5433`, and run `npm run local` again.
- **Port 3001 is already used.** Set `API_PORT` in `.env` and change the port in `WEB_ORIGIN` to match.
- **Windows.** Run the commands in PowerShell or Windows Terminal from the repository folder. WSL 2 works too.

### Run the steps yourself

The helper runs the same commands you can run by hand. Set these values in your shell first. Leave `NODE_ENV` unset while you run `npm run build`, because the build fails when it is `development`.

```bash
export DATABASE_URL=postgresql://whatsubb:whatsubb@127.0.0.1:5432/whatsubb
export WEB_ORIGIN=http://127.0.0.1:3001
export MAIL_FROM=noreply@whatsubb.local
export MAIL_OUTBOX_DIR=.data/outbox

npm run db:migrate
npm run build
SERVE_WEB=1 npm run api:start
```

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
| `RECEIPT_STORAGE_DRIVER` and `RECEIPT_STORAGE_DIR` | Local development stores files under `.data/receipts` by default. Tests can use `memory`. Render and production require `r2` or `s3` for file operations. |
| `RECEIPT_S3_BUCKET`, `RECEIPT_S3_ENDPOINT`, `RECEIPT_S3_ACCESS_KEY_ID`, `RECEIPT_S3_SECRET_ACCESS_KEY` | Private bucket, HTTPS S3 API endpoint, and bucket-scoped read/write credentials. The driver signs requests with region `auto`. |
| `INBOUND_WEBHOOK_SECRET` and `INBOUND_EMAIL_DOMAIN` | Set the signing secret and receiving domain for `POST /api/v1/inbound/email`. A Cloudflare Email Worker can send a signed payload, and `?provider=brevo` selects the Brevo payload mapping. |
| `RECEIPT_OCR_PROVIDER`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY` | Use `openrouter` with `OPENROUTER_API_KEY` or `gemini` with `GEMINI_API_KEY`. The `fake` default is for local development and tests. Live extraction is disabled in tests and CI. |
| `RECEIPT_OCR_MODEL` and `RECEIPT_OCR_TIMEOUT_MS` | Optional model override and timeout. OpenRouter defaults to `google/gemini-3.5-flash-lite`, Gemini defaults to `gemini-2.5-flash`, and both use a 30-second timeout. |

Receipt controls remain visible on Render. Actions with missing storage, OCR, or forwarding settings return HTTP 503 with a setup message. An attachment can be uploaded to a configured bucket while OCR and email forwarding are still being set up. See [.env.example](.env.example) and the [receipt OCR architecture](outputs/archive/whatsubb-phase-4-architecture.md).

A live eval uses installed Chromium to render synthetic documents. Configure the matching key and run `npm run eval:receipts -- --provider=openrouter` or `npm run eval:receipts -- --provider=gemini`. These runs incur API charges. OpenRouter requests require zero-data-retention routing, deny provider data collection, and use native PDF processing with a model that supports file input and structured outputs. [OpenRouter model pricing](https://openrouter.ai/google/gemini-3.5-flash-lite)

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

### Receipt deployment checklist

1. **Render API service**. Confirm `DATABASE_URL` is wired to PostgreSQL, `WEB_ORIGIN` points to the deployed web app, and `MAIL_FROM` and `BREVO_API_KEY` are set for transactional email. The Blueprint sets `NODE_VERSION`, `API_HOST`, and `API_PORT`. `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are needed only for Google sign-in. [Render Blueprint](render.yaml)
2. **Render OCR**. Set `RECEIPT_OCR_PROVIDER=openrouter` and store `OPENROUTER_API_KEY` as a secret. For direct Gemini, set `RECEIPT_OCR_PROVIDER=gemini` and `GEMINI_API_KEY` instead. Set `RECEIPT_OCR_MODEL` or `RECEIPT_OCR_TIMEOUT_MS` only to override the defaults above. [OpenRouter provider routing](https://openrouter.ai/docs/guides/routing/provider-selection)
3. **Render storage**. Create a private R2 bucket and a token scoped to object read/write on that bucket. Set `RECEIPT_STORAGE_DRIVER=r2`, `RECEIPT_S3_BUCKET`, `RECEIPT_S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, `RECEIPT_S3_ACCESS_KEY_ID`, and `RECEIPT_S3_SECRET_ACCESS_KEY`. Keep public access disabled. [Cloudflare R2 S3 setup](https://developers.cloudflare.com/r2/get-started/s3/)
4. **Render inbound email**. Set `INBOUND_EMAIL_DOMAIN` to the receiving domain and generate `INBOUND_WEBHOOK_SECRET` as a strong random secret shared with the Worker.
5. **Cloudflare Email Worker**. Route the receiving domain's catch-all to the Worker. In the Worker implementation, bind `INBOUND_EMAIL_DOMAIN` to the same domain, `WHATSUBB_INBOUND_URL` to the Render API's HTTPS `/api/v1/inbound/email` URL, and `INBOUND_WEBHOOK_SECRET` to the same secret. The Worker parses MIME and sends the signed JSON with the envelope recipient, verified sender/authentication results, message ID, and base64 attachments. Use the exact JSON bytes for both the HMAC and POST body. Treat API 503 responses as transient so the sending server can retry. [Email Worker handler](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/) · [Webhook contract](outputs/archive/whatsubb-phase-4-architecture.md)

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
