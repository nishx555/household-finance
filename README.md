# Finance

A self-hosted personal finance app for a two-person household. It parses bank,
credit-card and utility PDF statements into Postgres and presents balances,
spending, income and net worth as an installable web PWA for Android, iPhone and
desktop. It runs as a Docker Compose stack on a Synology NAS and is reachable
privately over Tailscale, with no open inbound ports. Real statements and real
names never enter the repository.

## What it is

- **Ingestion worker** (Python 3.12, PyMuPDF + pdfplumber) reads statement PDFs,
  extracts transactions, balances, holdings and statement metadata, and writes
  them to Postgres. It can bulk-import a folder, run as a job loop, or watch an
  inbox directory for new files.
- **API** (Hono + Zod on Node 22) serves a typed HTTP contract: auth, accounts,
  transactions, overview, net worth, bills, rules, reports and settings.
- **Web PWA** (Next.js 15 app-router, React 19) is a desktop-first dashboard that
  also installs to a phone home screen. The client calls the API same-origin
  through a `/api` reverse proxy so the session cookie stays httpOnly.
- **Postgres 16** stores everything as integer cents plus a currency code.

## Features

- Parse bank, credit-card, investment, mortgage/LOC and utility statements into a
  single, normalised transaction history.
- Overview dashboard with income, spending and savings, plus a class breakdown
  that excludes own-account transfers and card payments so nothing is double
  counted.
- Per-account views, balances over time, and net worth across currencies
  (amounts converted to CAD cents at the nearest FX rate).
- Bills hub, transactions with search and filters, and a spending breakdown by
  category and merchant.
- Editable category rules, applied and re-applied on demand; manual
  recategorisations are never overwritten.
- Account aliases that group reissued cards into one continuous history, and
  one-to-one account naming.
- Drag-and-drop upload or inbox drop; content-derived dedupe keys make
  re-importing a file a no-op, with an explicit delete-and-re-import path when a
  corrected parser must replace a document's rows.
- Installable PWA with a layout tuned for phone widths.

## Screenshots

All screenshots use synthetic demo data.

|              |                                                          |
| ------------ | -------------------------------------------------------- |
| Overview     | ![Overview dashboard](docs/screenshots/overview.png)     |
| Bills        | ![Bills hub](docs/screenshots/bills.png)                 |
| Accounts     | ![Accounts and balances](docs/screenshots/accounts.png)  |
| Transactions | ![Transactions list](docs/screenshots/transactions.png)  |
| Rules        | ![Category rules](docs/screenshots/rules.png)            |
| Mobile       | ![Installed PWA on a phone](docs/screenshots/mobile.png) |

## Architecture

```mermaid
flowchart LR
  subgraph devices["Your devices"]
    A["Android / iPhone PWA"]
    B["Desktop browser"]
  end
  subgraph tailnet["Tailscale tailnet (no inbound ports)"]
    subgraph nas["Synology NAS — Docker Compose"]
      W["web: Next.js PWA :3000"]
      API["api: Hono + Zod :3001"]
      WK["worker: Python ingestion"]
      PG[("Postgres 16")]
      INBOX[/"statements/inbox"/]
    end
  end
  A -->|"HTTPS (tailscale serve)"| W
  B -->|HTTPS| W
  W -->|"/api reverse proxy"| API
  API --> PG
  WK -->|"parse + write"| PG
  INBOX -->|watched| WK
```

The web client always calls `/api/*`; Next rewrites that to the API
(`API_PROXY_TARGET`, `http://api:3001` in the compose stack). The worker shares
the PDF store and Postgres with the API but exposes no port of its own.

## Tech stack

| Layer     | Choice                                                                                          |
| --------- | ----------------------------------------------------------------------------------------------- |
| Web       | Next.js 15 (app-router), React 19, Tailwind CSS, installable PWA                                |
| API       | Hono + Zod on Node 22, argon2id password hashing, optional TOTP                                 |
| Database  | Postgres 16, Drizzle ORM, SQL migrations and reporting views                                    |
| Worker    | Python 3.12, PyMuPDF, pdfplumber, watchdog, psycopg                                             |
| Packaging | npm workspaces (`@finance/web`, `@finance/api`, `@finance/db`), `finance-ingest` Python package |
| Runtime   | Docker Compose (Synology Container Manager), Tailscale for private access                       |
| Tests     | Vitest, Playwright, pytest                                                                      |

## Data model

Money is always integer cents plus a 3-letter currency code. The worker captures
as much as each statement provides, so new views can be built later without
re-parsing. Every parsed field without a dedicated column lands in an `extra`
`jsonb` bag so no data is dropped.

- **documents** — one row per imported PDF; `file_hash` (sha256) is unique, so
  re-importing the same file is a no-op.
- **statements** — per-statement metadata (dates, fees, interest; credit-card,
  investment, mortgage/LOC and utility fields; `summary` and `extra` jsonb).
- **transactions** — normalised lines with amount cents, direction, dates,
  merchant, type, optional foreign-currency fields, and a content-derived
  `dedupe_key` inserted with `ON CONFLICT DO NOTHING`.
- **holdings** — one row per security per investment statement.
- **accounts / trips** — accounts carry a generic owner slot; trips tag travel
  transactions.
- **Reporting views** roll transactions up by month, year, category, account,
  merchant and payer. Own-account transfers and card payments are excluded from
  income and spending so they are never double counted.

See [docs/data-model.md](docs/data-model.md) for the full schema, the `extra`
columns, the dedupe keys and every reporting view.

## Privacy by design

- **Self-hosted.** Your data lives on your own NAS and your own Postgres. There
  is no third party and no cloud account.
- **No inbound ports.** Access is only over your Tailscale tailnet; nothing is
  published to the public internet and no router ports are opened.
- **Masked identifiers.** Account numbers are shown as the last 4 digits in every
  report and log, and owner labels come from settings, not from parsed names.
- **No real data in the repo.** Real statements, names, hostnames and secrets
  stay out of version control (`.env` is git-ignored); test fixtures and demo
  data are synthetic.
- **Private auth.** Passwords are hashed with argon2id, there is no public
  signup, sessions use httpOnly secure cookies, and a per-user TOTP second factor
  is available.
- **You own your backups.** Back up the Postgres data and the PDF store to
  encrypted off-site storage and verify restores (see below).

## Run locally with Docker (demo mode)

Demo mode serves the synthetic data in `packages/web/lib/mock.ts`
(`NEXT_PUBLIC_USE_MOCK=1`), so the whole UI runs with no database, no API and no
secrets. Nothing real is involved.

```bash
docker run --rm -it -p 3000:3000 \
  -e NEXT_PUBLIC_USE_MOCK=1 \
  -v "$PWD":/app -v /app/node_modules \
  -w /app node:22-slim \
  sh -c "npm ci && npm run dev -w packages/web"
```

The anonymous `-v /app/node_modules` volume keeps the install inside the
container, so it never touches the host's `node_modules`. Open
<http://localhost:3000> and sign in with any email and password — in demo mode
the login is not checked.

Prefer not to use Docker? The same demo runs directly:

```bash
npm install
NEXT_PUBLIC_USE_MOCK=1 npm run dev -w packages/web   # http://localhost:3000
```

## Local development (full stack, Mac)

Prerequisites: Node 22+, Python 3.12, and Docker (Docker Desktop or Colima).

```bash
cp .env.example .env            # then edit secrets
npm install                     # installs all three JS workspaces
npm run typecheck && npm run lint

# Python worker
cd worker
python3.12 -m venv .venv && source .venv/bin/activate
pip install -e '.[dev]'
pytest
cd ..

# Full stack (docker-compose.override.yml remaps the bind mounts to ./data/*)
docker compose up -d
npm run db:migrate            # applies packages/db/migrations (tables + views)
npm run db:seed               # categories, starter category rules, default fx rate
npm run create-user -w packages/db -- you@example.com   # prompts for a password
```

The web app is on <http://localhost:3000> and the API on
<http://localhost:3001>.

> If a local Postgres or another dev server already owns port 5432 or 3000, stop
> it first or it will shadow the compose containers on `localhost`.

### Importing statements

```bash
# Bulk-import a folder of PDFs (read-only source; writes a masked report).
cd worker
DATABASE_URL=postgres://finance:finance@localhost:5432/finance \
  finance-ingest ingest-folder "/path/to/statements" \
  --store ../data/statements --report ../docs/import-report.md
```

Uploaded files (web drag-and-drop or `POST /upload`) land as `pending`
documents; the worker (`finance-ingest run-worker`, the compose `worker` service)
parses them and also watches `WATCH_DIR` (`/data/inbox`) for dropped PDFs. After
every parsed document — upload, `run-worker`, `ingest-folder` or an inbox drop —
the worker automatically runs transfer matching and the category rules for the
whole table, so you no longer have to re-apply rules by hand. To force a re-run
(e.g. after editing rules), use `finance-ingest apply-rules` or `POST
/rules/apply`; both produce identical results and never overwrite manual rows.

To replace one document's data after a parser fix (dedupe keys are
content-derived, so a corrected parser will not overwrite old rows):

```bash
finance-ingest reimport <documentId>      # delete + re-parse (keeps the stored PDF)
finance-ingest delete-data <documentId>   # just delete its rows
```

## Self-hosting on a Synology NAS over Tailscale

The app is designed to live on a Synology NAS (DSM 7) and be reachable only over
your Tailscale tailnet. There are two ways to deploy:

- **One command from the Mac:** [`scripts/deploy-nas.sh`](scripts/deploy-nas.sh)
  copies the code to the NAS, creates the data folders, writes a NAS-only `.env`
  with fresh secrets, builds and starts the containers, runs the migrations and
  seed, optionally creates users and imports PDFs, then publishes the web app
  privately with `tailscale serve`. It re-runs safely.

  ```bash
  # On the Mac, from anywhere:
  NAS=<dsm-user>@<nas-tailscale-name> ./scripts/deploy-nas.sh \
    --user you@example.com --user partner@example.com --pdfs "/path/to/statements"
  ```

- **Step-by-step runbook:** [docs/deploy-synology.md](docs/deploy-synology.md)
  covers building `linux/amd64` images on an arm64 Mac, transferring and loading
  them on the NAS, folder permissions, the NAS `.env`, starting the stack with
  Container Manager, TOTP, importing statements, `tailscale serve`, Hyper Backup
  and update/rollback.

Once published, open the NAS's Tailscale HTTPS URL on any enrolled device and
"Add to Home Screen" to install the PWA. Only devices in your tailnet can reach
it.

### Backups

Back up both halves with Hyper Backup to encrypted off-site storage and verify
restores periodically:

- **Postgres data** `/volume1/finance-app-data/postgres` (the database).
- **PDF store** `/volume1/finance-app-data/statements` (your source statements).

## Testing

```bash
npm run typecheck        # all JS workspaces
npm run lint             # eslint from the repo root
npm run test             # vitest (api + db unit tests)

npm run test:e2e -w packages/web   # Playwright, including the phone-width spec

cd worker && pytest      # worker parser tests
```

E2E and phone-width checks run in demo mode (mock data), so they need no database
or real statements.

## Roadmap

- Income-by-payer insights surfaced in the UI (the `v_income_by_source` view
  already exists).
- Travel and shopping dashboards on top of the existing `v_travel_monthly` and
  `v_shopping_monthly` views.
- Monthly budget targets per category.
- Additional import formats (CSV / OFX) alongside PDF.
- More institution-specific statement parsers.

## License

[MIT](LICENSE) © Nishesh.
