# CareerLens AI 2.0

Intelligent job discovery, data quality and workflow automation for Malaysian tech roles. See the [implementation report](IMPLEMENTATION.md) for verification and limitations.


Upload a resume (PDF) and get back ranked job matches with skill-gap analysis and LLM-generated explanations. FastAPI backend, React frontend.

## What it does

- **Resume parsing** — extracts text from an uploaded PDF with `pypdf`.
- **Skill extraction** — sends the resume to an LLM to pull out a structured list of technical skills, then builds a candidate profile from the resume's work and project sections.
- **Semantic ranking** — embeds job postings with `sentence-transformers` and scores them against the candidate profile using cosine similarity. Embeddings are cached to a `.npz` file keyed by a hash of the job set, so repeat runs don't re-embed.
- **Skill-gap analysis** — compares the candidate's skills to each posting's required skills and returns what's missing.
- **Signals beyond similarity** — experience-level detection from the resume, job-type classification (internship / entry / mid-senior), application-deadline parsing, and filtering of expired or unusable postings.
- **Explanations and chat** — LLM-generated "why this job matches you" text, plus two conversational endpoints: one for career questions, one for follow-ups about a specific match.
- **Data ingestion** — scripts to sync postings from the Headcount Labs API and import job metadata from CSV.

## Architecture

```
React (Vite)  ──HTTP──▶  FastAPI  ──▶  SQLAlchemy / SQLite
                            │
                            ├──▶ sentence-transformers (embedding + cosine ranking)
                            ├──▶ LLM API (skill extraction, explanations, chat)
                            └──▶ pypdf (resume text extraction)
```

## API

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/` | Health check |
| GET | `/jobs` | List indexed, visible jobs |
| POST | `/upload-resume` | Parse resume, extract skills, return ranked matches |
| POST | `/explain-match` | Generate an explanation for a match |
| POST | `/jobs/{job_id}/explanation` | Explanation for a stored job |
| POST | `/career-chat` | Career assistant chat |
| POST | `/match-chat` | Follow-up questions about a match |

## Data model

`Job` (role) → `Posting` (one role can appear on several job boards), plus `HeadcountPostingJob` / `HeadcountJobRecheck` for API-synced postings.

## Groq setup

Create a key in the [Groq Console](https://console.groq.com/keys). Set `GROQ_API_KEY` in `backend/.env` or the server environment and restart FastAPI. Keep credentials out of the frontend. Existing environment files can be edited in place. The OpenAI Python SDK sends requests to Groq. Run batch summaries with `python -m backend.generate_work_descriptions`. Resume analysis sends extracted text to Groq. Review provider data controls before uploading personal information.

## Running locally

On Windows, `powershell -ExecutionPolicy Bypass -File .\start_project.ps1` launches this checkout on http://127.0.0.1:5174 with the API on http://127.0.0.1:8010. Use that API address for n8n with the launcher. Ports 5173 and 8000 may serve a previous checkout. The manual commands below use those default ports. Set `VITE_API_BASE` to override the API URL.

**Backend**

```bash
python -m venv .venv
source .venv/Scripts/activate      # Windows: .venv\Scripts\activate
pip install -r requirements.txt

cp -n .env.example backend/.env       # then fill in your keys
uvicorn backend.main:app --reload
```

**Frontend**

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173
```

CORS is restricted to `localhost:5173`, so run the frontend on that port.

## Environment variables

| Variable | Used for |
|---|---|
| `GROQ_API_KEY` | Skill extraction, match explanations, chat and work descriptions |
| `GROQ_MODEL` | Defaults to `openai/gpt-oss-120b` |
| `HEADCOUNTLABS_API_KEY` | Job posting ingestion from the Headcount Labs API |

Keys are never committed — `backend/.env` is git-ignored. Use `.env.example` as the template.

## Tech stack

Python · FastAPI · SQLAlchemy · SQLite · sentence-transformers · pypdf · React 19 · Vite

## Notes

- The SQLite database and the embedding cache are generated at runtime and are not tracked.
- Start Headcount ingestion with **Automation Centre > Run ingestion**. Keep the backend computer awake until the run finishes. The optional n8n workflow is manual too. The other import and generation utilities remain standalone.

## Automation setup

Use the backend and frontend setup above. Keep existing environment files. Set `HEADCOUNTLABS_API_KEY` in `backend/.env` for ingestion. For n8n or servers started without the local launcher, generate a unique key with `python -c "import secrets; print(secrets.token_urlsafe(32))"` and set `AUTOMATION_API_KEY`. Never put either secret in Vite variables. Groq is only needed for the existing AI features.

For local use, start both services with `start_project.ps1` and open http://127.0.0.1:5174. Automation Centre, Data Quality and Application Tracker load without an automation key. Restart any previously running backend first. The launcher enables `CAREERLENS_LOCAL_UI=1` for its loopback server only. Use this on a trusted machine since local processes can imitate browser headers. Keep this mode disabled behind proxies and tunnels.

Other servers prompt for the automation key. Each view keeps the key in memory until you navigate away. This is a shared administrator workspace. Application Tracker uses browser session storage. Bookmarks and stages survive reloads in the same tab. Remove clears one entry and Reset tracker clears the list. Use Refresh to check run history. Manual execution waits for the provider and can take several minutes.

From the repository root, run `python -m backend.fetch_more_jobs` for CLI ingestion. This contacts Headcount and writes to the database selected by `CAREERLENS_DB`. For offline testing use `python -m pip install -r requirements-dev.txt` and `python -m pytest backend/tests -q`. From frontend run `npm ci`, `npm run lint` and `npm run build`.

Each keyword gets a fresh first page and up to one continuation per run. With 50 keywords and 25 results per page, discovery scans at most 2,500 records per run (100 search pages). Saved-job verification is separate. The backend creates `job_fetch_progress` at startup or before ingestion and saves each keyword's position after processing a page. A completed search starts over next time. A changed catalog snapshot or query resets the continuation to the current first page's cursor. A rejected cursor marks the page failed and saves the fresh first page's continuation for the next run. Temporary server errors preserve the pending page.

Check `resumed_pages`, `cursor_resets` and `completed_searches` in the execution summary. [Headcount pagination](https://headcountlabs.com/docs/openapi-reference/) depends on the catalog snapshot. If the catalog changes between every run, searches may repeatedly cover only the first two pages.

```mermaid
flowchart LR
  React -->|admin key| Router[FastAPI automation router]
  n8n -->|execution ID and admin key| Router
  Router --> Service[Execution service]
  CLI --> Service
  Service --> Collector[Headcount collector]
  Collector --> Headcount
  Collector --> DB[(Neon PostgreSQL or SQLite)]
  Service --> DB
  Service -->|optional| Telegram
  Router --> Audit[Quality audit]
  Audit --> DB
  Router -->|history| DB
  React --> Matching[Existing jobs and resume routes]
  Matching --> DB
```

### Automation API

Send the header `X-Automation-Key` to every route under `/automation`. An absent server key disables access. Keep the API local or use HTTPS with restricted network access. The original resume and job routes retain their existing access model.

| Method | Path under /automation | Result |
|---|---|---|
| POST | /ingest | Final execution, optionally supply an Idempotency-Key header |
| GET | /status | Latest execution or null |
| GET | /stats | Counts, last success and mean completed duration in seconds |
| GET | /executions?limit=25&offset=0 | Newest first, maximum 100 per page |
| GET | /executions/{id} | Stored counters, timings and diagnostic samples |
| GET | /quality | Live audit of all stored jobs, including hidden jobs |

A completed request can return HTTP 200 with FAILED or PARTIAL_SUCCESS. Inspect status. Overlap returns 409. Repeating a completed key returns its original result even after failure. Use a fresh key for an intentional retry. Each job and its postings commit together, so a partial run retains successful work. Failed requests count unsuccessful page fetches after retries and failed saved-job lookups. Processed counts returned records. Ingestion invalid counts rejected malformed or incomplete records. Duplicate hits can also enrich existing jobs. Updated counts distinct existing jobs with posting changes.

### Optional manual n8n workflow

1. Install Node.js and npm if needed. In a separate PowerShell terminal set `$env:CAREERLENS_URL = "http://127.0.0.1:8010"` and set `$env:AUTOMATION_API_KEY` to the same backend secret using your secret manager. Do not include a trailing slash in the URL.
2. On a dedicated trusted local instance, allow expression access with `$env:N8N_BLOCK_ENV_ACCESS_IN_NODE = "false"`. Only expose variables safe for trusted workflow editors. Start with `npx n8n` and open http://localhost:5678. For a separate container use a reachable backend address instead of loopback.
3. Import [the workflow](n8n/job_ingestion_workflow.json) and select **Execute workflow** to fetch jobs on demand. Each run uses a separate execution ID and consumes provider quota. If you activated an earlier scheduled copy, deactivate it in n8n. Editing this file does not change previously imported workflows.
4. HTTP or transport failures and unsuccessful execution summaries fail the n8n run. A concurrent run is skipped. Configure an n8n error workflow for outages where the backend cannot be reached. Allow enough request time at any reverse proxy. The workflow uses a two-hour HTTP timeout.

### Telegram and quality

Set both `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in the backend environment and restart. For a second destination, set TELEGRAM_BOT_TOKEN_2 and TELEGRAM_CHAT_ID_2. Start a chat with each bot first. Leave either field of a pair blank to disable that destination. After committing a run the backend sends one best-effort message with status, counts, quality warnings and newly inserted eligible roles. Replays bypass delivery. Messages are limited to 4,000 characters. No resume content is sent.

Quality is 100 × valid jobs / all stored jobs, rounded to one decimal. An empty database has no score. Errors include missing company, title, description or link, invalid HTTP(S) URLs, and malformed or future supplied dates. A posting URL can supply the application link. The oldest ID for a normalized company/title pair is canonical. Later copies, jobs with errors and expired jobs are invalid, counted once overall. Categories can overlap. A past parsed application deadline or all postings marked closed, expired or delisted indicates expiry. Broken links reported by the provider and conflicting status signals raise warnings. The audit reads stored data without visiting URLs or changing jobs.

### Deployment and recovery

Back up existing SQLite data before deployment. Startup creates missing tables only. For Neon deployment follow the PostgreSQL section below. Existing installations still need the original job and posting columns. Keep a persistent writable backend directory and use a single local SQLite deployment. Avoid restarting during ingestion. A hard crash can leave a RUNNING row holding the unique active slot. After stopping all ingestion processes and backing up the file, inspect the row and mark only that abandoned ID FAILED, set active to NULL and record completed UTC time and an error using a SQLite editor. Restart and run with a new key. Never delete jobs to clear an execution.

### Saved job availability

Each ingestion includes a rotating batch of saved Headcount job IDs after discovery. For a check without discovery, use **Automation Centre → Verify saved jobs**, authenticated POST `/automation/verify` or `python -m backend.fetch_more_jobs --verify-only`. All share the ingestion lock. Review the execution details for attempted, confirmed, unconfirmed and retired counts.

Set `MAX_JOB_RECHECKS` in backend/.env (default 10 per run, range 0–500). Each provider ID costs one detail request in addition to search requests. Never-attempted IDs go first, then the oldest attempts. With 556 mapped IDs, 10 checks per run take about 56 runs per cycle. Rate limits halt the batch. Unmapped postings require a provider mapping from future ingestion. Failed checks never advance a confirmation timestamp.

Job Explorer and recommendations use the same visibility policy. A past deadline in Malaysia or all postings closed hides a job. Broken postings are suppressed without classifying them as expired. HTTP 410 retires only the associated provider postings. No rows are deleted. A listed detail response records a provider confirmation in posting_verifications. A dated available-link check can also establish freshness. The latest such timestamp across usable postings appears on the job card. This does not guarantee that every link works. A missing timestamp or an age of at least `JOB_STALE_DAYS` (default 14) prompts a warning while keeping the job visible. Open Data Quality → Expired jobs or Needs verification to inspect details. Visible tabs refresh listings every 15 minutes.

## Neon PostgreSQL

The API, ranking service and ingestion gateway select their database at startup. Use `CAREERLENS_DB=neon` in `backend/.env` to use the pooled connection generated by Neon CLI in the repository root `.env.local`. A deployed worker can instead supply `DATABASE_URL` and `CAREERLENS_DB=neon` as server secrets. Install the Python requirements before starting. Keep all database credentials out of Git, browser bundles and workflow exports.

The linked checkout uses the Neon production branch. Both services must use the same database setting. Restart both after changing providers. The original `backend/jobs.db` remains a point-in-time copy. Selecting `sqlite` switches back to that older data without merging later changes. Legacy sqlite3 import and migration utilities still operate only on the local file.

For a first migration only, stop all writers, confirm the Neon destination and run `python -m backend.migrate_to_neon`. This uses `DATABASE_URL_UNPOOLED`, refuses an occupied public schema, reads SQLite in read-only mode, copies tables in dependency order and verifies each row before commit. Do not rerun against an already populated database. Local tests use temporary SQLite. The local gateway and tunnel still need to run for the current n8n workflow.
