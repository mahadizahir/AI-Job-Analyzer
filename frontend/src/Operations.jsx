import { request as sendRequest } from "./request";
import { useEffect, useEffectEvent, useState } from "react";
import "./Operations.css";

function Metrics({ values }) {
  return <div className="ops-metrics">{Object.entries(values).map(([label, value]) =>
    <div key={label}><span>{label}</span><strong>{value ?? "—"}</strong></div>
  )}</div>;
}

function Quality({ data }) {
  const [filter, setFilter] = useState("");
  const [scope, setScope] = useState("all");
  const records = data.records.filter(row =>
    (scope === "errors" ? row.errors.length > 0 : scope === "all" || row[scope]) &&
    [row.id, row.title, row.company, row.url, row.expiry_reason, ...row.errors, ...row.warnings]
      .join(" ").toLowerCase().includes(filter.toLowerCase()));
  if (!data.total) return <p>No jobs to evaluate yet.</p>;
  return <>
    <Metrics values={{ "Quality score": data.percentage + "%", Evaluated: data.total,
      Valid: data.valid, Invalid: data.invalid, Duplicates: data.duplicates,
      "Missing fields": data.missing, Expired: data.expired, "Needs verification": data.stale }} />
    <progress max="100" value={data.percentage} aria-label="Quality score" />
    <p>Valid jobs have no errors, are unique and have not expired. Warnings do not lower the score.</p>
    <h3>Errors and warnings</h3>
    {Object.keys(data.categories).length ? <Metrics values={data.categories} /> : <p>None found.</p>}
    <h3>Listing availability</h3>
    <div className="ops-tabs">
      {[["all", "All jobs", data.total],
        ["errors", "Validation errors", data.records.filter(row => row.errors.length).length],
        ["duplicate", "Duplicates", data.duplicates], ["expired", "Expired jobs", data.expired],
        ["stale", "Needs verification", data.stale]].map(([id, label, count]) =>
        <button key={id} type="button" aria-pressed={scope === id}
          onClick={() => { setScope(id); setFilter(""); }}>{label} ({count})</button>)}
    </div>
    {scope === "duplicate" && <p>Repeated company and job title after ignoring case and extra spaces. Review before merging any listings.</p>}
    {scope === "errors" && <p>Check missing fields, links and dates. This report does not change stored jobs.</p>}
    {scope === "expired" && <p>Hidden from Job Explorer and recommendations. Records are retained for review.</p>}
    {scope === "stale" && <p>These listings remain visible. Confirm availability with the employer before applying.</p>}
    <p>Checked {new Date(data.checked).toLocaleString()} · Newest jobs first</p>
    <input type="search" aria-label="Search results" placeholder="Search jobs or issues" value={filter}
      onChange={e => setFilter(e.target.value)} />
    {!records.length && <p>No matching records.</p>}
    {records.map(row => <details key={row.id}>
      <summary>#{row.id} {row.title || "Untitled"} · {row.company || "Unknown company"}
        <b>{[...row.errors, ...row.warnings, row.duplicate && "Duplicate", row.expiry_reason]
          .filter(Boolean).join(" · ") || "Valid"}</b></summary>
      <p>{row.deadline && "Deadline " + row.deadline + " / "}
        {row.last_verified_at ? "Last verified " + new Date(row.last_verified_at).toLocaleString() : "No active verification"}</p>
      <pre>{JSON.stringify(row, null, 2)}</pre>
    </details>)}
  </>;
}

function History({ data: [stats, rows] }) {
  const latest = rows[0];
  return <>
    <Metrics values={{ "Ingestion runs": stats.ingestions, "Jobs imported": stats.imported, Executions: stats.total, Successful: stats.successful, Failed: stats.failed,
      Partial: stats.partial, "Average duration": stats.average == null ? null : stats.average.toFixed(1) + " s",
      "Last success": stats.last && new Date(stats.last).toLocaleString() }} />
    {latest && <>
      <h3>Last execution &middot; #{latest.id} {latest.workflow}</h3>
      <p><b className={latest.status}>{latest.status}</b> &middot; Started {new Date(latest.started).toLocaleString()}</p>
      {latest.completed && <Metrics values={{
        Duration: latest.duration == null ? null : latest.duration.toFixed(1) + " s",
        [latest.workflow === "Job ingestion" ? "Retrieved" : "Checked"]: latest.processed,
        Inserted: latest.inserted, Duplicates: latest.duplicates, Invalid: latest.invalid
      }} />}
      {latest.error && <p role="alert">{latest.error}</p>}
      {latest.summary.cursor_persistence === false &&
        <p>Page progress is unavailable in this database. Each run starts at the first page.</p>}
    </>}
    <h3 id="history" tabIndex={-1}>Recent executions</h3>
    {!rows.length && <p>No executions yet. Run ingestion to start recording history.</p>}
    {rows.map(row => <details key={row.id}>
      <summary>#{row.id} {row.workflow} &middot; {new Date(row.started).toLocaleString()}
        <span>{row.processed} processed</span><b className={row.status}>{row.status}</b></summary>
      {row.summary.availability && <Metrics values={{
        "Rechecks": row.summary.availability.attempted,
        "Confirmed": row.summary.availability.confirmed,
        "Unconfirmed": row.summary.availability.unconfirmed,
        "Retired postings": row.summary.availability.retired_postings }} />}
      {row.error && <p role="alert">{row.error}</p>}
      {row.summary.deleted_old_jobs != null && <p>
        30-day cleanup &middot; {row.summary.deleted_old_jobs} deleted &middot; {row.summary.skipped_old_jobs} skipped during import
      </p>}
      <Metrics values={{ Inserted: row.inserted, Updated: row.updated, Invalid: row.invalid,
        Duplicates: row.duplicates, "Failed requests": row.failed_requests,
        Seconds: row.duration }} />
      <pre>{JSON.stringify(row.summary, null, 2)}</pre>
    </details>)}
  </>;
}

export function Tracker({ records, save, remove, reset }) {
  return <section className="ops">
    <h1 className="page-title">Application Tracker ({records.length})</h1>
    <p>Save jobs from Job Explorer or your recommendations. Your list lasts for this tab session.</p>
    {records.length > 0 && <button className="btn btn-secondary btn-sm"
      onClick={() => { if (window.confirm("Remove all tracked jobs and their stages from this tab?")) reset(); }}>
      Reset tracker
    </button>}
    {records.map(row => <div className="application-row" key={row.id}>
      <span>{row.title} &middot; {row.company} &middot; {new Date(row.updated).toLocaleDateString()}</span>
      <button className="btn btn-secondary btn-sm" aria-label={"Remove " + row.title}
        onClick={() => remove(row.id)}>Remove</button>
      <select aria-label={"Stage for " + row.title} value={row.stage}
        onChange={event => save(row.id, event.target.value)}>
        {["Saved", "Applied", "Interview", "Offer", "Rejected", "Withdrawn"].map(stage =>
          <option key={stage}>{stage}</option>)}
      </select>
    </div>)}
  </section>;
}

export default function Operations(props) {
  const [tab, setTab] = useState("automation");
  return <section className="ops">
    <h1 className="page-title">Automation Centre</h1>
    <p>On-demand updates</p>
    <div className="ops-tabs">
      <button aria-pressed={tab === "automation"} onClick={() => setTab("automation")}>Job updates</button>
      <button aria-pressed={tab === "quality"} onClick={() => setTab("quality")}>Data Quality</button>
    </div>
    <OperationsPanel key={tab} view={tab} {...props} />
  </section>;
}

function OperationsPanel({ base, view, onIngest }) {
  const [token, setToken] = useState("");
  const [needsKey, setNeedsKey] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState("");
  const active = view === "automation" && data?.[1]?.[0]?.status === "RUNNING";
  const refresh = useEffectEvent(() => load());
  useEffect(() => {
    refresh();
  }, []);
  useEffect(() => {
    if (!active || busy || error) return;
    const timer = setTimeout(() => refresh(), 5000);
    return () => clearTimeout(timer);
  }, [active, busy, error]);
  async function load(trigger = false) {
    setRunning(trigger);
    setBusy(true);
    setError("");
    async function request(path, method = "GET") {
      const response = await sendRequest(base + "/automation/" + path, {
        method, signal: method === "GET" ? AbortSignal.timeout(20000) : undefined, headers: token ? { "X-Automation-Key": token } : {}
      });
      if (response.status === 401) {
        setNeedsKey(true);
        setData(null);
        throw new Error(token ? "Check your automation key." : "This server requires an automation key.");
      }
      if (!response.ok) throw new Error(
        response.status === 409 ? "Another execution is active. Refresh to view its progress." : "Request failed (" + response.status + ")");
      return response.json();
    }
    try {
      if (trigger) {
        await request(trigger, "POST");
        onIngest();
      }
      const result = view === "automation" ? await Promise.all([request("stats"), request("executions")])
        : await request(view);
      setData(result);
      if (active && result[1][0]?.status !== "RUNNING") onIngest();
    } catch (err) {
      setError(err.name === "TimeoutError" ? "Loading took over 20 seconds. Select Refresh to retry." : err.message);
    } finally {
      setRunning("");
      setBusy(false);
    }
  }
  return <>
    <form onSubmit={e => { e.preventDefault(); load(); }}>
      {needsKey && <input type="password" required placeholder="Automation API key" aria-label="Automation API key"
        disabled={busy} value={token} onChange={e => { setToken(e.target.value); setData(null); }} />}
      <button className="btn btn-primary" disabled={busy}>{needsKey && !data ? "Connect" : "Refresh Data"}</button>
      {view === "automation" && data &&
        <button type="button" className="btn btn-primary" disabled={busy || data[1][0]?.status === "RUNNING"}
          onClick={() => load("ingest")}>Run Job Ingestion</button>}
      {view === "automation" && data &&
        <button type="button" className="btn btn-primary" disabled={busy || data[1][0]?.status === "RUNNING"}
          onClick={() => load("verify")}>Verify Saved Jobs</button>}
      {view === "automation" && data && <button className="btn btn-secondary" type="button"
        onClick={() => document.getElementById("history")?.focus()}>View Execution History</button>}
    </form>
    {view === "automation" && <>
      <h3>Job workflow</h3>
      <ol className={running || active ? "workflow running" : "workflow"}>
        {["Job sources", "Data collection", "AI job filtering", "Duplicate detection", "Database storage", "Job Explorer", "Telegram notifications"].map(step =>
          <li key={step}>{step}</li>)}
      </ol>
      <p>AI ranks jobs during resume analysis. Telegram alerts depend on server configuration.</p>
    </>}
    {(running || active) && <p role="status">
      {running === "verify" ? "Verifying saved jobs" : running ? "Fetching jobs" : data[1][0].workflow + " in progress"}.
      This can take several minutes. You can leave this page and return later.
    </p>}
    {busy && !running && !active && <p role="status">{view === "automation" ? "Loading run history..." : "Updating..."}</p>}
    {error && <p role="alert">{error}</p>}
    {data && (view === "automation" ? <History data={data} /> : <Quality data={data} />)}
  </>;
}
