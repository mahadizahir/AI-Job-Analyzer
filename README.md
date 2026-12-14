# CareerLens AI 2.0

CareerLens helps job seekers in Malaysia discover tech roles, compare openings with a PDF resume and track applications during a browser session. It also gives maintainers tools to import listings, check availability and review data quality.

**Job fetching is on demand.** Select **Automation Centre ? Run ingestion** or execute the optional n8n workflow. The repository has no active time scheduler. If FastAPI runs on your laptop, keep it awake until the run finishes. Neon stores the data. The backend does the fetching.

[Quick start](#quick-start) ? [Configuration](#configuration) ? [Automation](#automation) ? [API](#api) ? [Development](#development)

## Using CareerLens

| Workspace | What you can do |
| --- | --- |
| Overview | Review job counts and bookmark top recommendations. |
| Resume Analyzer | Upload a text-based PDF, review ranked matches and missing skills, and ask for a match explanation. |
| Job Explorer | Search listings, filter by role and location, inspect verification dates and follow application links. |
| Application Tracker | Change a saved job to Applied, Interview, Offer, Rejected or Withdrawn. Remove one entry or reset the list. |
| Automation Centre | Run an import, verify stored listings, inspect run history and open the Data Quality tab. |

**Bookmarks stay in the browser.** Select **Save** on a job card or recommendation. The tracker uses `sessionStorage`, so refreshing the same tab keeps the list. A fresh session starts empty. Resetting the tracker clears only that session's entries. It leaves the job catalog untouched.

**How matching works.** FastAPI extracts PDF text with pypdf and sends extracted text to Groq for skill extraction. The ranking pipeline compares a candidate profile with job embeddings using Sentence Transformers and cosine similarity. It caches embeddings locally and reports skill gaps. The Career Assistant supports general career questions and follow-ups about a match. Review your resume for sensitive information before uploading it.

## Quick start

### Windows with PowerShell

Run these commands from the repository root. The [launcher](start_project.ps1) expects Python 3.14 at the path below and Node.js with npm on your machine.

```powershell
$pythonPath = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python314\python.exe'
& $pythonPath -m pip install -r requirements.txt
npm.cmd --prefix frontend ci
if (!(Test-Path backend/.env)) { Copy-Item .env.example backend/.env }
```

Edit `backend/.env` using the [configuration table](#configuration), then start the app.

```powershell
powershell -ExecutionPolicy Bypass -File .\start_project.ps1
```

Open [CareerLens](http://127.0.0.1:5174) or the [FastAPI docs](http://127.0.0.1:8010/docs). The launcher starts or reuses FastAPI and Vite. Start with **Run ingestion** if the database is empty. Refresh Job Explorer after the first successful import.

### Manual startup

For a different Python installation, run the following in a Bash terminal from the repository root. This example uses a virtual environment on macOS or Linux.

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
test -f backend/.env || cp .env.example backend/.env
# Edit backend/.env before starting FastAPI.
CAREERLENS_LOCAL_UI=1 python -m uvicorn backend.main:app --host 127.0.0.1 --port 8010 --no-proxy-headers --reload
```

In a second terminal, start the frontend.

```bash
cd frontend
npm ci
npm run dev -- --host 127.0.0.1 --port 5174 --strictPort
```

The frontend on port 5174 uses API port 8010. The alternative Vite port 5173 defaults to API port 8000. Set `VITE_API_BASE` in the frontend environment to override the API address.

## Configuration

Use [.env.example](.env.example) as a template. The backend reads `backend/.env` and gives process environment variables priority. Keep secrets out of Git, frontend variables and workflow exports.

| Setting | Purpose |
| --- | --- |
| `HEADCOUNTLABS_API_KEY` | Fetch and verify listings through Headcount Labs. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Enable resume skill extraction, explanations and chat. The default model is `openai/gpt-oss-120b`. Get a key from the [Groq Console](https://console.groq.com/keys). |
| `CAREERLENS_DB` | Choose `sqlite` (default) or `neon`. |
| `DATABASE_URL` | Pooled PostgreSQL connection for Neon. The backend also checks the repository root's `.env.local`. |
| `CAREERLENS_LOCAL_UI` | The launcher sets this to `1` for local browser access to automation. Disable it behind tunnels or reverse proxies. |
| `AUTOMATION_API_KEY` | Authenticate automation clients such as n8n against the main API. |
| `N8N_INGEST_KEY` | Separate key for the optional ingestion-only gateway. |
| `JOB_STALE_DAYS` | Days before a listing needs verification. Defaults to 14. |
| `MAX_JOB_RECHECKS` | Maximum provider IDs checked per run. Defaults to 10. Set to 0 to skip rechecks. |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional destination for run summaries. |
| `TELEGRAM_BOT_TOKEN_2`, `TELEGRAM_CHAT_ID_2` | Optional second destination. |

### SQLite and Neon PostgreSQL

SQLite stores the catalog in `backend/jobs.db`. To use Neon, set `CAREERLENS_DB=neon` and supply `DATABASE_URL`. Restart FastAPI and any ingestion gateway after switching. Use the same database for both services. Switching providers does not copy or merge records.

For a **first migration to an empty Neon schema**, stop writers, back up SQLite, confirm the destination and supply `DATABASE_URL_UNPOOLED`. Run `python -m backend.migrate_to_neon`. The migration reads SQLite in read-only mode and verifies copied rows before committing. Legacy SQLite import utilities still target the local file.

## Automation

```mermaid
flowchart LR
    UI[React Automation Centre] --> API[FastAPI]
    N[Optional manual n8n trigger] --> API
    API --> H[Headcount Labs]
    H --> F[Filter and deduplicate]
    F --> DB[(SQLite or Neon PostgreSQL)]
    DB --> J[Job Explorer and recommendations]
    J --> B[Browser session bookmarks]
    DB --> R[Run history and quality audit]
    R --> T[Optional Telegram summaries]
```

### Import and verification

1. **Run ingestion** searches the provider, filters irrelevant or incomplete records and checks for duplicates. A duplicate may still supply a new posting or updated availability.
2. The backend commits one page at a time and saves search progress. A later failure leaves earlier committed pages available. A run can take several minutes.
3. The backend rechecks a rotating batch of older provider listings, records execution statistics and sends configured notifications. **Verify saved jobs** runs just the availability checks. It operates on database listings independently of personal bookmarks.
4. **Data Quality** reports invalid records, missing fields, duplicates, expired jobs and verification warnings. The audit reads stored data without visiting external links. A stale listing can remain visible with a warning.

Each keyword gets a fresh first page and up to one continuation per run. With 50 keywords and 25 results per page, discovery scans at most 2,500 records per run (100 search pages). Saved-job verification is separate. The backend creates `job_fetch_progress` at startup or before ingestion and saves each keyword's position after processing a page. A completed search starts over next time. A changed catalog snapshot or query resets the continuation to the current first page's cursor. A rejected cursor marks the page failed and saves the fresh first page's continuation for the next run. Temporary server errors preserve the pending page.

### Telegram notifications

Start a conversation with each configured bot. Set both the token and chat ID for each destination in the backend environment. Leave either value blank to disable that destination.

After a run, each destination can receive the status, counts, quality warnings and newly inserted eligible roles. Messages are limited to 4,000 characters and exclude resume content. Delivery is best effort. The bots send notifications only. Incoming messages and commands do not trigger fetching.

### Optional manual n8n workflow

1. Install Node.js and npm if needed. In a separate PowerShell terminal set `$env:CAREERLENS_URL = "http://127.0.0.1:8010"` and set `$env:AUTOMATION_API_KEY` to the same backend secret using your secret manager. Do not include a trailing slash in the URL.
2. On a dedicated trusted local instance, allow expression access with `$env:N8N_BLOCK_ENV_ACCESS_IN_NODE = "false"`. Only expose variables safe for trusted workflow editors. Start with `npx n8n` and open http://localhost:5678. For a separate container use a reachable backend address instead of loopback.
3. Import [the workflow](n8n/job_ingestion_workflow.json) and select **Execute workflow** to fetch jobs on demand. Each run uses a separate execution ID and consumes provider quota. If you activated an earlier scheduled copy, deactivate it in n8n. Editing this file does not change previously imported workflows.
4. HTTP or transport failures and unsuccessful execution summaries fail the n8n run. A concurrent run is skipped. Configure an n8n error workflow for outages where the backend cannot be reached. Allow enough request time at any reverse proxy. The workflow uses a two-hour HTTP timeout.

The direct local workflow uses the main API. For a separate ingestion-only endpoint, run `python -m uvicorn backend.ingestion_gateway:app --host 127.0.0.1 --port 8011`. Point the workflow at that gateway and use the gateway's `N8N_INGEST_KEY` value as the workflow's `AUTOMATION_API_KEY`. The gateway exposes only the ingestion route.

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

### Automation API

The local launcher allows requests from the supported loopback browser origins on a trusted machine. Other clients must supply `X-Automation-Key` matching the backend's `AUTOMATION_API_KEY`. Keep the main API private. The job and resume endpoints do not use this key.

| Method | Path under /automation | Result |
|---|---|---|
| POST | /ingest | Final execution, optionally supply an Idempotency-Key header |
| POST | /verify | Recheck stored listings without searching for new jobs |
| GET | /status | Latest execution or null |
| GET | /stats | Counts, last success and mean completed duration in seconds |
| GET | /executions?limit=25&offset=0 | Newest first, maximum 100 per page |
| GET | /executions/{id} | Stored counters, timings and diagnostic samples |
| GET | /quality | Live audit of all stored jobs, including hidden jobs |

A completed request can return HTTP 200 with FAILED or PARTIAL_SUCCESS. Inspect status. Overlap returns 409. Repeating a completed key returns its original result even after failure. Use a fresh key for an intentional retry. Each provider page commits together, so a partial run retains successful work. Failed requests count unsuccessful page fetches after retries and failed saved-job lookups. Processed counts returned records. Ingestion invalid counts rejected malformed or incomplete records. Duplicate hits can also enrich existing jobs. Updated counts distinct existing jobs with posting changes.

## Development

Run from the repository root with the backend Python environment active.

```bash
python -m pip install -r requirements-dev.txt
python -m pytest backend/tests -q
npm --prefix frontend run lint
npm --prefix frontend run build
```

The backend tests use SQLite. See the [implementation report](IMPLEMENTATION.md) for earlier verification notes.

### Deployment and recovery

Back up existing SQLite data before deployment. Startup creates missing tables only. For Neon deployment follow [SQLite and Neon PostgreSQL](#sqlite-and-neon-postgresql). Existing installations still need the original job and posting columns. Keep a persistent writable backend directory and use a single local SQLite deployment. Avoid restarting during ingestion. A hard crash can leave a RUNNING row holding the unique active slot. For SQLite, after stopping all ingestion processes and backing up the file, inspect the row and mark only that abandoned ID FAILED, set active to NULL and record completed UTC time and an error using a SQLite editor. Restart and run with a new key. Never delete jobs to clear an execution.

### Listing availability

Each ingestion includes a rotating batch of saved Headcount job IDs after discovery. For a check without discovery, use **Automation Centre → Verify saved jobs**, authenticated POST `/automation/verify` or `python -m backend.fetch_more_jobs --verify-only`. All share the ingestion lock. Review the execution details for attempted, confirmed, unconfirmed and retired counts.

Set `MAX_JOB_RECHECKS` in `backend/.env` (default 10 per run, range 0–500). Each provider ID costs one detail request in addition to search requests. Never-attempted IDs go first, then the oldest attempts. With 556 mapped IDs, 10 checks per run take about 56 runs per cycle. Rate limits halt the batch. Unmapped postings require a provider mapping from future ingestion. Failed checks never advance a confirmation timestamp.

Job Explorer and recommendations use the same visibility policy. A past deadline in Malaysia or all postings closed hides a job. Broken postings are suppressed without classifying them as expired. HTTP 410 retires only the associated provider postings. No rows are deleted. A listed detail response records a provider confirmation in posting_verifications. A dated available-link check can also establish freshness. The latest such timestamp across usable postings appears on the job card. This does not guarantee that every link works. A missing timestamp or an age of at least `JOB_STALE_DAYS` (default 14) prompts a warning while keeping the job visible. Open Data Quality → Expired jobs or Needs verification to inspect details. Visible tabs refresh listings every 15 minutes.
