# CareerLens AI 2.0

CareerLens helps job seekers in Malaysia discover tech roles, compare openings with a PDF resume and track applications during a browser session. It also gives maintainers tools to import listings, check availability and review data quality.

**Local by default.** The Windows launcher runs the UI and API on loopback and selects SQLite. The optional scheduled command runs without the web servers. AI extraction, chat and provider refreshes still require network access and their respective credentials.

[Quick start](#quick-start) | [Architecture](#architecture) | [Automation](#automation) | [Windows Task Scheduler](#windows-task-scheduler) | [Tests](#development)

![CareerLens job discovery overview](docs/screenshots/overview.png)

## Architecture

```mermaid
flowchart TD
    UI[React + Vite] --> API[FastAPI + Uvicorn]
    API --> PDF[pypdf text extraction]
    PDF --> Groq[Groq skill extraction]
    Groq --> ML[PyTorch + Sentence Transformers]
    API --> ML
    ML -->|Read eligible jobs and postings| DB[(SQLAlchemy / SQLite or Neon)]
    API -->|History and quality| DB
    API -->|Chat and explanations| Groq
```

The [ranking code](backend/recommender.py) encodes the candidate profile and listing text with **all-MiniLM-L6-v2**. A dot product of unit vectors gives cosine similarity. When both sides have identifiable skills the score is **0.75 × semantic similarity + 0.25 × skill overlap**. Otherwise the semantic score stands alone. An experience shortfall can reduce the score before ranking. A catalogue fingerprint controls reuse of the local job embedding cache.

**Database structure.** A job can have many postings. Each posting can have a verification record. Provider mappings connect external IDs to jobs, and recheck records track past lookups. Automation executions store run status, counts, duration and diagnostics. New catalogues include a per-keyword fetch progress table. See [SQLAlchemy models](backend/models.py) for columns and relationships.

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

Use Python 3.14 and a current Node.js LTS with npm. Run from the repository root. If `python` points to another installation, substitute the full interpreter path in the first command.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
npm.cmd --prefix frontend ci
if (!(Test-Path backend/.env)) { Copy-Item .env.example backend/.env }
```

Edit `backend/.env` using the [configuration table](#configuration). Keep secrets out of screenshots. Start both servers with the [launcher](start_project.ps1).

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\start_project.ps1
```

Open [CareerLens](http://localhost:5173), [API root](http://localhost:8000) or [interactive API docs](http://localhost:8000/docs). The launcher checks existing services and prefers `.venv`, then the per-user Python 3.14 installation, then Python on PATH. Stop each server with Ctrl+C in its window. Restart an already running API before changing databases. Add `-Database neon` only when intentionally using the remote database.

### Manual startup

Use two PowerShell windows from the repository root. These environment settings take priority over a saved Neon selection.

```powershell
$env:CAREERLENS_DB = 'sqlite'
$env:CAREERLENS_LOCAL_UI = '1'
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers
```

```powershell
npm.cmd --prefix frontend run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

The frontend defaults to `http://127.0.0.1:8000` on port 5173. Remove a stale `VITE_API_BASE` override if requests reach another backend. An empty database starts with no jobs. Run ingestion only when ready to call Headcount Labs and save results.

### Five-minute demo

1. Open Overview, filter Job Explorer by a skill and save a role. Change its stage in the tracker.
2. With Groq configured, upload a synthetic text PDF. Inspect skill overlap and ask the Career Assistant about a match. Allow extra time for the first model download and indexing.
3. Open Automation Centre and expand a recent execution. Inspect retrieved, inserted, duplicate and invalid counts. Use Data Quality to find missing fields and expired jobs without triggering any provider requests.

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
    UI[Manual controls or n8n] --> API[Automation API]
    API --> Run[Claim execution slot]
    Task[Task Scheduler or Python CLI] --> Run
    Run --> Provider[Headcount Labs API]
    Provider --> Ingest[Page ingestion and retries]
    Ingest --> Validate[Data validation]
    Validate --> Dedupe[Duplicate detection]
    Dedupe --> DB[(Page transaction)]
    DB --> Log[Execution logging]
    Log --> Centre[Automation Centre]
    Log --> Telegram[Optional Telegram notification]
```

![Execution history and latest run](docs/screenshots/automation.png)

![Read-only catalogue audit](docs/screenshots/quality.png)

These screenshots show a local snapshot. The quality score counts unique, unexpired jobs without validation errors. Missing company, title, description or link, malformed URLs and invalid dates are errors. A repeated normalized company and title flags a possible duplicate. Warnings such as stale verification do not reduce the score. Categories can overlap. No records are deleted by the audit.

### Import and verification

1. **Run ingestion** searches the provider, filters irrelevant or incomplete records and checks for duplicates. A duplicate may still supply a new posting or updated availability.
2. The backend commits one page at a time and saves search progress when the cursor table is present. A later failure leaves earlier committed pages available. A run can take several minutes.
3. The backend rechecks a rotating batch of older provider listings, records execution statistics and sends configured notifications. **Verify saved jobs** runs just the availability checks. It operates on database listings independently of personal bookmarks.
4. **Data Quality** reports invalid records, missing fields, duplicates, expired jobs and verification warnings. The audit reads stored data without visiting external links. A stale listing can remain visible with a warning.

Each keyword gets a fresh first page and up to one continuation per run. With 50 keywords and 25 results per page, discovery scans at most 2,500 records per run (100 search pages). Saved-job verification is separate. A fresh database saves each keyword's position after processing a page. Existing databases without `job_fetch_progress` continue paging within a run but restart each keyword from page one on the next run. The latest execution shows this limitation. A completed search starts over next time. A changed catalog snapshot or query resets the continuation to the current first page's cursor. A rejected cursor marks the page failed and saves the fresh first page's continuation for the next run. Temporary server errors preserve the pending page.

### Windows Task Scheduler

Scheduling is optional. The computer must be **on and awake** at the scheduled time, with network access and the same Windows user environment, interpreter, repository and credentials available. The task calls the existing Python ingestion command directly. FastAPI, Vite and n8n can be closed.

1. Open Task Scheduler → Create Task. Use your ordinary user account. Choose **Run only when user is logged on** for a simple local demo.
2. Add a trigger, for example daily at 09:00. Edit the trigger to change the time or frequency. Avoid running another schedule for the same catalogue.
3. Add **Start a program**. Program is `powershell.exe`. Arguments are `-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "C:\path\to\AI-Job-Analyzer\run_ingestion.ps1"`. Replace the path with your own. Set **Start in** to the repository directory without quotes. Never put keys in arguments.
4. In Settings select **Do not start a new instance**. Optionally enable running after a missed start. Avoid forced termination during ingestion. The database also enforces one active ingestion or verification at a time across callers.
5. To test a **real** run, choose Run or use the command below. It consumes provider quota, can insert or enrich records, and sends notifications when configured. Use the offline tests below instead if you only need to validate the code.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\run_ingestion.ps1
$LASTEXITCODE
Get-Content (Get-ChildItem .\logs\automation-*.jsonl | Sort-Object Name | Select-Object -Last 1).FullName -Tail 3
```

The [wrapper](run_ingestion.ps1) resolves the repository from its own path and defaults to SQLite. Add `-VerifyOnly` to recheck saved jobs or `-Database neon` for an intentional remote run. Keep all callers on the same database. The underlying command is `python -m backend.fetch_more_jobs --summary-only`. Direct Python commands honor `backend/.env`, so set `CAREERLENS_DB` explicitly if necessary.

Monthly JSON Lines logs under `logs/` record outcomes. Exit code 0 means success, 1 means partial success or failure and 2 means an active run blocked this attempt. Check the log and Task Scheduler history for startup failures. Once the database slot is claimed, execution details also appear in Automation Centre. A rejected overlap does not create a second execution.

### Telegram notifications

Start a conversation with each configured bot. Set both the token and chat ID for each destination in the backend environment. Leave either value blank to disable that destination.

After a run, each destination can receive the status, counts, quality warnings and newly inserted eligible roles. Messages are limited to 4,000 characters and exclude resume content. Delivery is best effort. The bots send notifications only. Incoming messages and commands do not trigger fetching.

### Optional manual n8n workflow

1. Install Node.js and npm if needed. In a separate PowerShell terminal set `$env:CAREERLENS_URL = "http://127.0.0.1:8000"` and set `$env:AUTOMATION_API_KEY` to the same backend secret using your secret manager. Do not include a trailing slash in the URL.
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

The default pytest suite uses temporary SQLite files, generated PDF data and mocked external API responses. To check the real model too, first cache it once with network access, then run the offline suite.

```powershell
.\.venv\Scripts\python.exe -c "from backend.recommender import get_model; get_model()"
$env:CAREERLENS_TEST_MODEL = '1'
.\.venv\Scripts\python.exe -m pytest backend/tests -q
Remove-Item Env:CAREERLENS_TEST_MODEL
```

The optional test checks the 384-dimensional embedding, normalized job vectors, weighted scores, ordering and cache reuse. For a browser smoke test follow the demo above and verify the list, filters, chat reply and execution details. The browser flows are separate from pytest.

### Known limitations

Scanned image PDFs need OCR before upload. Groq receives extracted text or excerpts. Headcount Labs and Groq have provider-specific usage limits. Local model downloads and initial indexing can take time. Browser tracking lasts for one tab session. A powered-off PC cannot process a scheduled run.

See the [implementation report](IMPLEMENTATION.md) for earlier verification notes.

### Deployment and recovery

Back up existing SQLite data before deployment. Startup only bootstraps an empty database. Existing databases are never migrated on launch. For Neon deployment follow [SQLite and Neon PostgreSQL](#sqlite-and-neon-postgresql). Existing installations still need the original job and posting columns. Keep a persistent writable backend directory and use a single local SQLite deployment. Avoid restarting during ingestion. A hard crash can leave a RUNNING row holding the unique active slot. For SQLite, after stopping all ingestion processes and backing up the file, inspect the row and mark only that abandoned ID FAILED, set active to NULL and record completed UTC time and an error using a SQLite editor. Restart and run with a new key. Never delete jobs to clear an execution.

### Listing availability

Each ingestion includes a rotating batch of saved Headcount job IDs after discovery. For a check without discovery, use **Automation Centre → Verify saved jobs**, authenticated POST `/automation/verify` or `python -m backend.fetch_more_jobs --verify-only`. All share the ingestion lock. Review the execution details for attempted, confirmed, unconfirmed and retired counts.

Set `MAX_JOB_RECHECKS` in `backend/.env` (default 10 per run, range 0–500). Each provider ID costs one detail request in addition to search requests. Never-attempted IDs go first, then the oldest attempts. With 556 mapped IDs, 10 checks per run take about 56 runs per cycle. Rate limits halt the batch. Unmapped postings require a provider mapping from future ingestion. Failed checks never advance a confirmation timestamp.

Job Explorer and recommendations use the same visibility policy. A past deadline in Malaysia or all postings closed hides a job. Broken postings are suppressed without classifying them as expired. HTTP 410 retires only the associated provider postings. Verification alone does not delete jobs. A listed detail response records a provider confirmation in posting_verifications. A dated available-link check can also establish freshness. The latest such timestamp across usable postings appears on the job card. This does not guarantee that every link works. A missing timestamp or an age of at least `JOB_STALE_DAYS` (default 14) appears in Data Quality while keeping the job visible. Open Data Quality → Expired jobs or Needs verification to inspect details. Visible tabs refresh listings every 15 minutes.

### Automatic 30-day retention

Each non-dry ingestion that reaches the cleanup step deletes jobs when every posting is at least 30 calendar days old in Malaysia. The date comes from source_posted_at, falling back to first_seen_at. Jobs without postings, jobs with undated or recent postings, and jobs referenced by the legacy job_applications table are kept. The importer skips wholly old listings. Verification-only runs and startup do not perform cleanup.

Before the first deletion, file-based SQLite creates a one-time snapshot next to the database (jobs.before-retention.db). Keep this file private. To restore it, stop the app and ingestion, preserve the current database, then copy the snapshot back as jobs.db. The snapshot predates cleanup and may include a running automation record. Check that record before restarting ingestion. PostgreSQL uses the same retention policy without the local SQLite snapshot. Execution history reports deleted_old_jobs and skipped_old_jobs.
