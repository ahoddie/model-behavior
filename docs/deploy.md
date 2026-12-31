# Putting Model Behavior in the cloud

Nothing here has been done yet. These are the steps to take when you're ready. Everything below is free:

| Piece | Where | Free limit that matters |
|---|---|---|
| Site | Vercel, Hobby plan | Non-commercial use only |
| Database | Neon, free plan (through the Vercel Marketplace or neon.tech) | 100 compute hours and 5 GB of transfer a month per project. Past either, the database stops until the next month |
| Collection | GitHub Actions: `nightly.yml`, `reader.yml`, and `watch.yml` in `.github/workflows` | Unlimited minutes on a **public** repository; 2,000 minutes a month on a private one. 6 hours per job |
| Search | Postgres full-text search, in the same database | None |
| Statement labeling | Ollama (qwen2.5:7b-instruct) on the Actions runner | None, but slow: a few dozen statements per run |

The local setup keeps working as before. `daily.sh` still runs on the Mac, against the local database, unless you
point `DATABASE_URL` in `web/.env.local` at Neon. Don't run both against Neon on the same night.

## Before you start

- **Keep the repository public, or change the schedule.** The three workflows together run most of the day. On a
  private repository that uses up the 2,000 free minutes in two or three days. If it has to stay private, turn off `reader.yml`
  and `watch.yml`, and change the cron line in `nightly.yml` to run twice a week.
- **Check the history for secrets** before the repository goes public. `.env.local` was never committed, but run
  `git log -p | grep -iE "api[_-]?key|secret|token|password"` and read what comes back.
- **GitHub Models is no longer an option.** GitHub retired it on July 30, 2026, so the nightly job runs the same Ollama
  model as the Mac on the runner's CPU. `web/scripts/lib/llm.ts` also accepts any hosted OpenAI-compatible endpoint
  (`LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`), but that needs an account and a key, so it isn't set up.

## 1. Create the GitHub repository

```bash
cd ~/model-behavior
gh repo create model-behavior --public --source . --remote origin
git push -u origin master
```

The nightly workflow is on from the first push, but it does nothing until `DATABASE_URL` is set (it logs a notice and
stops).

## 2. Create the Neon database

The simplest route is through Vercel (step 4): on the Vercel project, open **Storage**, choose **Neon**, and create a
database in **US East (Ohio)**, `us-east-2`. `web/vercel.json` runs the site in `cle1` (Cleveland), which is that same
region; if the database is ever anywhere else, change `regions` to match, since every query crosses that gap. Choose **Postgres 16** if it
asks, to match the local one. Vercel then adds `DATABASE_URL` (pooled) and `DATABASE_URL_UNPOOLED` (direct) to the
project for you.

Or sign up at neon.tech directly and create a project there. Either way, copy two connection strings from the Neon
dashboard (**Connect**):

- the **pooled** one (its host contains `-pooler`), for the site;
- the **direct** one (no `-pooler`), for loading the data and for the nightly job.

Both end in `?sslmode=require`.

## 3. Load the local database into Neon

On the Mac, with Colima running. `pg_dump` and `pg_restore` run inside Docker, so nothing needs installing. Put the
direct connection string in a shell variable first (it isn't saved anywhere):

```bash
read -s "NEON?Direct Neon connection string: " && export NEON
```

```bash
docker exec model-behavior-db-1 pg_dump -U mb -d model_behavior -Fc --no-owner --no-privileges > ~/model_behavior.dump
```

```bash
docker run --rm -i postgres:16-alpine pg_restore --no-owner --no-privileges -d "$NEON" < ~/model_behavior.dump
```

A few "must be owner of extension" or "role does not exist" messages are normal and harmless. Then turn off JIT on Neon.
It slows this database's queries down, and the pooled connection can't turn it off per session:

```bash
docker run --rm postgres:16-alpine psql "$NEON" -c "ALTER DATABASE neondb SET jit = off" -c "SELECT count(*) FROM search_docs"
```

(Use your database's name if it isn't `neondb`.) The count should be about 8,000.

Later schema changes are new files in `db/migrations/`. Apply each to Neon once, from the repository folder:

```bash
docker run --rm -v "$PWD:/repo" -w /repo postgres:16-alpine psql "$NEON" -f db/migrations/<file>.sql
```

## 4. Import the project in Vercel

1. vercel.com → **Add New… → Project** → import the `model-behavior` repository.
2. **Root Directory**: `web`. Framework: Next.js (detected). Leave the build and install commands alone;
   `web/vercel.json` sets them, including the pnpm version.
3. **Environment variables** (Production and Preview):
   - `DATABASE_URL`: the **pooled** Neon string (already there if you added Neon through Vercel).
   - `PG_POOL_MAX`: `3` (each serverless instance keeps a small pool; Neon's pooler handles the rest).
   - `REVALIDATE_SECRET`: a long random string. Make one with `openssl rand -hex 32` and keep it for step 5.
4. **Deploy.** The build reads from Neon, so the database must be loaded first (step 3).

The review screen (`/review`) never opens on the hosted site; reviewing stays on the Mac at http://localhost:3010/review,
against whichever database `web/.env.local` points at.

## 5. Set the GitHub secrets

```bash
gh secret set DATABASE_URL        # paste the DIRECT Neon string (no -pooler)
gh secret set REVALIDATE_SECRET   # the same value as on Vercel
gh variable set SITE_URL --body "https://<your-project>.vercel.app"
```

Optional; each importer skips or falls back without one: `DATA_GOV_KEY` (FEC and Regulations.gov, else DEMO_KEY),
`CONGRESS_API_KEY`, `OPENSTATES_API_KEY`.

## 6. Run it once by hand

```bash
gh workflow run nightly && gh run watch
```

Each step logs and carries on if it fails. Near the end the job tells the site its cached pages are stale; each page is
then rebuilt from Neon on its next visit. The last step (`scripts/run-report.ts`) writes a table of what each importer did
to the run's summary page, and fails the run if any of them failed or was cut off.

## What runs when, and its caps

| Workflow | When | What |
|---|---|---|
| `nightly.yml` | Once a day, 11:15 UTC | Lobbying, 990s (weekly), rulemaking comments, bills in every state, state lobbying, the source check, the search table. Then a second job: PAC spending from the FEC's bulk files, and the bills named in lobbying reports |
| `reader.yml` | Every 6 hours, for up to 5 hours 45 minutes | Bluesky, blogs, and news, read by the model on the runner; then labels for newly approved quotes |
| `watch.yml` | Every 3 hours, a few minutes | New and changed AI bills in Congress and California |

GitHub starts scheduled runs late when it is busy, sometimes by hours.

**New quotes don't publish themselves.** The reader stores them as pending. Approve or reject them on the review screen.

**Health.** `/health` shows a window per source per day for the last 30 days, the last good run of each, and the state of the
three jobs. About links to it. Search engines are told to stay out, but anyone with the link can open it.

**Asking only for what changed.**

| Source | How |
|---|---|
| Lobbying | One search for everything filed since the last good run, matched here. Goes name by name only for new groups, after a gap of 30 days, or when a quarterly deadline makes the one search longer. `--full` forces it, `--dry-run` writes nothing |
| Congress | File list first, then only files with a newer date |
| Other states (NCSL) | Each bill carries a fingerprint; a bill that matches is not saved again. NCSL turns some visits away with a security check (HTTP 403), mostly ones from GitHub's servers. The run stops at the first one and asks again the next night; don't retry it or work around it |
| Other states (Open States) | A public copy of its database, new on the first of each month: 11 GB, of which only the bill tables are read, about 1.3 GB (`scripts/lib/pgdump.ts`). Other nights it only checks for a new copy. It takes over a bill's history when it has newer actions than NCSL |
| FEC bulk files, New York lobbying | The date the file changed is checked first |
| California lobbying | Once a week, and only the one table needed: 53 MB out of a 1.6 GB archive |
| News feeds, blogs | ETag and Last-Modified (`scripts/lib/if-changed.ts`, kept in `data/cache/http-seen.json`) |
| Regulations.gov | One search for new comments on AI; who sent each comes from [Mirrulations](https://registry.opendata.aws/mirrulations/), a public copy with no daily limit. Comments already read are remembered (`data/cache/regulations-read.json`) |
| Blogs, Bluesky | Posts already read are remembered (`blogs-read.json`, `social-read.json`) |
| 990s | Once a week |

What limits each one is the source or the database, not GitHub's minutes:

- **Neon's 100 compute hours.** The database sleeps after 5 idle minutes. The reader spends nearly all its time in the
  model, so the database sleeps through most of it. A job that queried around the clock would use up the month in about
  17 days at the smallest size, and the site would go down with it. Check usage in the Neon console after changing a schedule.
- **DEMO_KEY** (Regulations.gov) allows about 10 calls a day **per IP**, and runner IPs are shared, so the allowance may
  already be gone when the job starts. A night needs one or two for the comments on AI; the rest go to searching for
  groups by name, in rotation. The run is marked failed only when not even the first search got through. The FEC's own API
  shares the limit, so `importers/fec.ts` is run by hand only; the FEC's bulk files need no key.
- **News.** `NEWS_BUDGET_MIN: 180` per run. It reads the publishers' feeds in `config/feeds.json` ("news") first, checking
  each article against everyone on the site, then GDELT's [quotation files](https://blog.gdeltproject.org/announcing-the-global-quotation-graph/)
  from where it stopped (`data/cache/news-gdelt.json`), at most 3 days back. Those are plain downloads with no request
  limit, unlike GDELT's search. To add an outlet, add its feed. Leave out ones that answer 403: they don't want to be read this way.
- **The model.** The runner's CPU reads about 13 tokens a second, so it is given the passages around quotations and policy
  terms and not whole pages, and `LLM_TIMEOUT_S: 900` lets the long first prompt finish.
- **Bluesky.** `scripts/group-accounts.ts --apply` looks for accounts that groups' own websites prove are theirs. Run it by
  hand after adding groups.
- `ANALYZE_BUDGET_MIN: 45` per run. A statement takes a minute or two on the runner's CPU.
- `REGULATIONS_BUDGET_MIN: 20`, resuming where it stopped.
- Every step has its own timeout, and every job stops before GitHub's 6 hours.
- GitHub's terms ask that Actions be used for the project in the repository and not put an outsized load on its servers.
  Collecting this site's data fits that. Running it harder than the sources can supply would not.

Resume state (`data/cache`) is carried between runs with the Actions cache, one copy for the nightly job and one for the
reader. If it's ever lost, the importers start over from the top, which only costs time.

Not run in the cloud: podcast and YouTube transcripts, which need yt-dlp and Whisper. They still run on the Mac if you ask
for them.
