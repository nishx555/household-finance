# Deploying to a Synology NAS (DSM 7)

A step-by-step runbook for moving this app from the dev Mac (arm64) to the
Synology NAS (x86_64 / `linux/amd64`, 18 GB RAM) with Container Manager,
reachable privately over Tailscale only.

Target layout on the NAS (DSM shared folder `finance-app-data`):

```
/volume1/finance-app-data/
  postgres/              # Postgres data (bind mount)
  statements/            # PDF store
  statements/inbox/      # the watcher picks up PDFs dropped here
```

Legend: ✅ verified on this Mac · ⚠️ NOT verifiable here (needs the NAS) —
the commands are given but must be run/confirmed on the device.

---

## 1. Build `linux/amd64` images on the arm64 Mac ✅

The NAS is x86_64; the Mac is arm64. Build with buildx + QEMU emulation.

```bash
# One-time: register QEMU for cross-arch and create a builder.
docker run --privileged --rm tonistiigi/binfmt --install amd64
docker buildx create --name finbuilder --use
docker buildx inspect --bootstrap          # must list linux/amd64

# Build all three images for amd64 (from the repo root).
docker buildx build --platform linux/amd64 -f worker/Dockerfile \
  -t finance-worker:amd64 worker
docker buildx build --platform linux/amd64 -f packages/api/Dockerfile \
  -t finance-api:amd64 .
docker buildx build --platform linux/amd64 \
  --build-arg API_PROXY_TARGET=http://api:3001 \
  -f packages/web/Dockerfile -t finance-web:amd64 .
```

Proven on this Mac: the builder reports `linux/amd64` and the images build under
emulation (see §9 for the recorded result). Native amd64 artifacts all resolve —
PyMuPDF/psycopg[binary]/pdfplumber/watchdog ship `manylinux2014_x86_64` wheels
and `@node-rs/argon2` ships `@node-rs/argon2-linux-x64-gnu`.

> `postgres:16` is pulled directly on the NAS (official multi-arch image); you do
> not need to build or transfer it.

## 2. Export the images and load them on the NAS ⚠️ (transfer/load run on the NAS)

buildx images land in the builder cache; load them into the local Docker image
store with `--load` (one arch at a time), then `docker save` to a tar:

```bash
# Re-run each build with --load so `docker save` can see them, then save:
docker buildx build --platform linux/amd64 --load -f worker/Dockerfile -t finance-worker:amd64 worker
docker buildx build --platform linux/amd64 --load -f packages/api/Dockerfile -t finance-api:amd64 .
docker buildx build --platform linux/amd64 --load --build-arg API_PROXY_TARGET=http://api:3001 -f packages/web/Dockerfile -t finance-web:amd64 .

docker save finance-worker:amd64 finance-api:amd64 finance-web:amd64 | gzip > finance-images-amd64.tar.gz
```

Copy `finance-images-amd64.tar.gz` to the NAS (File Station, `scp`, or a synced
folder), then on the NAS (SSH):

```bash
sudo docker load < /volume1/finance-app-data/finance-images-amd64.tar.gz   # ⚠️ run on the NAS
```

Alternative (⚠️ not verified here): push the images to a registry
(`docker buildx build --platform linux/amd64 --push -t <registry>/finance-...`)
and pull on the NAS. For a 2-person self-host, save/load is simpler.

## 3. Prepare the shared folder and permissions ⚠️ (run on the NAS)

In DSM create the shared folder `finance-app-data`, then over SSH:

```bash
sudo mkdir -p /volume1/finance-app-data/postgres \
             /volume1/finance-app-data/statements/inbox
# The postgres:16 image runs as uid/gid 999; give it the data dir.
sudo chown -R 999:999 /volume1/finance-app-data/postgres
sudo chmod 700 /volume1/finance-app-data/postgres
```

If you prefer not to chown, set matching `PUID`/`PGID` in `.env` instead.

## 4. The NAS `.env` (fresh secrets, never committed) ⚠️ (secrets generated on the NAS)

Copy `.env.example` to `.env` next to `docker-compose.yml` and set **freshly
generated** secrets. Never reuse the dev values and never commit `.env`
(`.gitignore` already excludes it).

```bash
cp .env.example .env
# Generate strong values:
echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
echo "SESSION_SECRET=$(openssl rand -hex 32)"
```

Edit `.env` to the NAS values (keep the NAS bind-mount defaults):

```
POSTGRES_USER=finance
POSTGRES_PASSWORD=<generated>
POSTGRES_DB=finance
DATABASE_URL=postgres://finance:<generated>@postgres:5432/finance
SESSION_SECRET=<generated>
TOTP_ISSUER=FinanceApp
COOKIE_SECURE=true
WEB_ORIGIN=https://<your-nas-name>.<tailnet>.ts.net
PG_DATA_PATH=/volume1/finance-app-data/postgres
PDF_STORE_PATH=/volume1/finance-app-data/statements
WATCH_DIR=/volume1/finance-app-data/statements/inbox
PUID=999
PGID=999
```

Do **not** use `docker-compose.override.yml` on the NAS (it is Mac-dev only,
remapping the bind mounts to `./data/*` and exposing Postgres on localhost).

## 5. Start the stack ⚠️ (run on the NAS)

Container Manager → Project → Create, point it at the folder with
`docker-compose.yml` and `.env`, images = the ones loaded in §2. Or over SSH:

```bash
cd /volume1/finance-app-data/app      # wherever you put docker-compose.yml + .env
sudo docker compose up -d
```

Then initialise the database (one-off, from a machine with the repo and
`DATABASE_URL` pointing at the NAS Postgres, or via `docker compose exec`):

```bash
sudo docker compose exec -T postgres psql -U finance -d finance -c '\dt'   # sanity
# The API image has packages/ + node_modules/ but NO root package.json, so run
# the db package's binaries directly with npx (never `npm run ...`, which fails
# with ENOENT /app/package.json):
sudo docker compose exec -T -w /app/packages/db api npx --no-install drizzle-kit migrate  # tables + reporting views
sudo docker compose exec -T -w /app/packages/db api npx --no-install tsx src/seed.ts      # categories, starter rules (syncs any missing), default fx rate
npm run create-user -w packages/db -- you@example.com     # user #1 (prompts for password)
npm run create-user -w packages/db -- partner@example.com # user #2
```

> Migrate/seed run inside the `api` container as shown (it has Node + the db
> package). `create-user` needs the repo: run it from the Mac with `DATABASE_URL`
> pointed at the NAS. The web app (`:3000`) and API (`:3001`) should answer once
> up. The seed runs safely on every deploy and syncs any missing starter rules.

## 6. Two users and TOTP ⚠️

`create-user` (§5) provisions each login (argon2id password; no public signup).
To require a 6-digit authenticator code, set a TOTP secret for the user and flip
`totp_enabled` (generate a base32 secret, add it to your authenticator app, then
`UPDATE users SET totp_secret='<base32>', totp_enabled=true WHERE email=...`).
The login form then requires the code. Leaving `totp_enabled=false` keeps
password-only login.

## 7. Import the existing statements ⚠️ (run on the NAS)

Copy the PDFs into the store/inbox and bulk-import once:

```bash
# Copy PDFs onto the NAS (File Station or rsync) into:
#   /volume1/finance-app-data/statements/inbox
# Then run the bulk import inside the worker container:
sudo docker compose exec worker finance-ingest ingest-folder /data/inbox \
  --store /data/statements --report /data/statements/import-report.md
```

Transfer matching and the category rules are applied automatically after the
import (and after every parsed document), so there is no manual re-apply step.
New PDFs dropped into `.../statements/inbox` afterwards are picked up
automatically by the running `worker` service (the job loop / inbox watcher),
and get the same automatic processing.

## 8. Private access with Tailscale ⚠️ (run on the NAS)

Install Tailscale from DSM Package Center and sign in. Publish only the web port
to your tailnet (no inbound router ports):

```bash
tailscale serve --bg 3000
tailscale serve status        # shows the https://<nas>.<tailnet>.ts.net URL
```

Set `WEB_ORIGIN` in `.env` (§4) to that HTTPS URL and `COOKIE_SECURE=true`.
Open the URL on each enrolled Android/iPhone and "Add to Home Screen" to install
the PWA. Only devices in your tailnet can reach it.

## 9. Backups — Hyper Backup ⚠️

Back up both halves to encrypted off-site storage and verify restores:

- `/volume1/finance-app-data/postgres` — the database (stop the stack or use a
  DB dump for a consistent snapshot: `docker compose exec postgres pg_dump -U
finance finance | gzip > backup.sql.gz`).
- `/volume1/finance-app-data/statements` — the source PDFs.

Schedule a Hyper Backup task over both paths; test a restore periodically.

## 10. Update and rollback ⚠️

Update:

```bash
# On the Mac: rebuild amd64 images, save, copy to the NAS, load (steps 1-2).
# On the NAS:
sudo docker compose pull            # only if using a registry
sudo docker compose up -d           # recreates changed containers
# Apply any new migrations (forward-only). Run in the api container with npx,
# not `npm run` (the image has no root package.json):
sudo docker compose exec -T -w /app/packages/db api npx --no-install drizzle-kit migrate
```

Rollback:

```bash
# Re-load the previous image tar and point the compose file at the old tag,
# then: sudo docker compose up -d
# Migrations are forward-only; if a release added a migration, restore the
# Postgres bind mount (or the pg_dump) from the pre-update Hyper Backup first.
```

Keep the previous `finance-images-amd64.tar.gz` until the update is confirmed
healthy so rollback is a reload + `up -d`.

---

## Recorded build result (this Mac)

Verified on the dev Mac (arm64, Docker via Colima) with QEMU amd64 emulation and
a buildx `docker-container` builder (`Platforms: linux/arm64, linux/amd64, ...`):

- `finance-worker:amd64` — **built OK** (pip installed the x86_64 wheels:
  pymupdf, psycopg-binary, pdfplumber, watchdog, …).
- `finance-api:amd64` — **built OK**.
- `finance-web:amd64` — **built OK** (Next build compiled + typechecked).

What was NOT runtime-tested here: the amd64 images were built in the buildx cache
but not run on this arm64 Mac (running amd64 containers would be slow emulation
and is unnecessary — the native arm64 compose stack is what was exercised in
dev). Everything from §2 onward (save/load on the NAS, Container Manager, folder
ownership, `tailscale serve`, Hyper Backup, update/rollback) must be performed
and confirmed on the NAS itself.
