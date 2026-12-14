import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import "./App.css";
import Operations, { Tracker } from "./Operations";

const API_BASE = import.meta.env.VITE_API_BASE || (window.location.port === "5174" ? "http://127.0.0.1:8010" : "http://127.0.0.1:8000");

/* ==========================================
   DATA NORMALIZATION & CLASSIFICATION HELPERS
   ========================================== */

function normalizeLocation(location) {
  if (!location) {
    return "";
  }

  const expanded = location.trim().replace(/,\s*MY$/i, ", Malaysia");
  const parts = expanded
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  const uniqueParts = [];
  for (const part of parts) {
    if (
      uniqueParts.length === 0 ||
      uniqueParts[uniqueParts.length - 1].toLowerCase() !== part.toLowerCase()
    ) {
      uniqueParts.push(part);
    }
  }

  return uniqueParts.join(", ");
}

const MALAYSIAN_REGIONS = {
  Johor: ["johor bahru", "kulai", "senai"],
  Kedah: ["kulim", "lunas"],
  Kelantan: [],
  Melaka: ["malacca"],
  "Negeri Sembilan": ["seremban"],
  Pahang: [],
  "Pulau Pinang": ["penang", "pulau pinang (penang)", "batu kawan", "bayan lepas", "george town", "perai", "simpang ampat"],
  Perak: ["ipoh"],
  Perlis: [],
  Sabah: [],
  Sarawak: ["kuching"],
  Selangor: [
    "selangor darul ehsan", "selangor darul ehsa", "ara damansara", "bandar sunway",
    "cyberjaya", "damansara utama", "klang", "petaling jaya", "puchong", "rawang",
    "shah alam", "subang", "subang jaya", "tanjung karang", "telok panglima garang"
  ],
  Terengganu: [],
  "Kuala Lumpur": [
    "bandar kuala lumpur", "federal territory of kuala lumpur",
    "wilayah persekutuan kuala lumpur", "kl gateway", "kerinchi", "menara affin",
    "menara maxis", "trx"
  ],
  Labuan: ["federal territory of labuan", "wilayah persekutuan labuan"],
  Putrajaya: ["federal territory of putrajaya", "wilayah persekutuan putrajaya"]
};

const REGION_BY_LOCATION = new Map(
  Object.entries(MALAYSIAN_REGIONS).flatMap(([region, aliases]) =>
    [region.toLowerCase(), ...aliases].map((alias) => [alias, region])
  )
);

function getMalaysianRegion(location) {
  const parts = location.toLowerCase().split(",").map((part) =>
    part.trim().replace(/^mys\s*-\s*|\s*-$/g, "")
  );
  return parts.map((part) => REGION_BY_LOCATION.get(part)).find(Boolean);
}

function normalizeUrl(url) {
  if (!url) {
    return "";
  }

  return url.trim().replace(/\/+$/, "").toLowerCase();
}

function getPostingSourceLabel(posting, targetUrl, index) {
  if (posting.posting_source) {
    return posting.posting_source;
  }

  if (targetUrl) {
    try {
      const hostname = new URL(targetUrl).hostname.replace(/^www\./, "");
      if (hostname) {
        return hostname;
      }
    } catch {
      // Fallback below
    }
  }

  return `Source #${index + 1}`;
}

function classifyRoleType(jobTitle) {
  const title = (jobTitle || "").toLowerCase();

  if (/\b(internship|intern|industrial training)\b/.test(title)) {
    return "internship";
  }

  if (/\b(senior|sr\.?|lead|principal|staff|manager|head|director)\b/.test(title)) {
    return "experienced";
  }

  if (/\b(junior|jr\.?|entry[\s-]?level|fresh[\s-]?graduate|freshers?|graduate|trainee)\b/.test(title)) {
    return "entry";
  }

  return "general";
}

function getRoleTypeBadge(type) {
  if (type === "internship") {
    return { label: "Internship", className: "badge badge-blue" };
  }
  if (type === "entry") {
    return { label: "Entry-Level / Grad", className: "badge badge-green" };
  }
  if (type === "experienced") {
    return { label: "Mid / Senior", className: "badge" };
  }
  return { label: "Standard Role", className: "badge" };
}

function getDeduplicatedPostings(job) {
  const rawPostings = (job.postings || []).filter(
    (posting) => posting.application_url || posting.posting_url
  );

  const uniqueMap = new Map();

  for (const posting of rawPostings) {
    const targetUrl = posting.application_url || posting.posting_url;
    const key = normalizeUrl(targetUrl);

    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, posting);
    } else {
      const existing = uniqueMap.get(key);
      if (!existing.api_posting_id && posting.api_posting_id) {
        uniqueMap.set(key, posting);
      }
    }
  }

  if (uniqueMap.size > 0) {
    return Array.from(uniqueMap.values());
  }

  if (job.application_url) {
    return [
      {
        id: `legacy-${job.id}`,
        application_url: job.application_url,
        location: job.location,
        latest_checked_at: job.date_verified
      }
    ];
  }

  return [];
}

function getUniqueLocations(job, postings) {
  return Array.from(
    new Set(
      [
        ...postings.map((p) => normalizeLocation(p.location)),
        normalizeLocation(job.location)
      ].filter(Boolean)
    )
  );
}

function getPostingDate(job) {
  const candidates = [];

  for (const posting of job.postings || []) {
    if (posting.source_posted_at) {
      candidates.push({ label: "Posted", date: posting.source_posted_at.slice(0, 10) });
    } else if (posting.first_seen_at) {
      candidates.push({ label: "First seen", date: posting.first_seen_at.slice(0, 10) });
    } else if (posting.latest_checked_at) {
      candidates.push({ label: "Last checked", date: posting.latest_checked_at.slice(0, 10) });
    }
  }

  if (job.date_verified) {
    candidates.push({ label: "Last checked", date: job.date_verified.slice(0, 10) });
  }

  return candidates.sort((a, b) => b.date.localeCompare(a.date))[0];
}

function getAvailableLinkCheckDate(postings) {
  return (postings || [])
    .filter((posting) =>
      posting.latest_check_result?.trim().toLowerCase() === "available" &&
      (posting.application_url || posting.posting_url) &&
      posting.latest_checked_at
    )
    .map((posting) => posting.latest_checked_at.slice(0, 10))
    .sort()
    .at(-1);
}

function toPercent(score) {
  if (typeof score !== "number" || Number.isNaN(score)) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round(score * 100)));
}

function getMatchTier(job) {
  if (job.match_tier) return job.match_tier;
  if (job.similarity_score >= 0.65) return "strong";
  if (job.similarity_score >= 0.50) return "good";
  return "related";
}

const MATCH_BADGES = {
  strong: { label: "Strong Match", className: "badge badge-green" },
  good: { label: "Good Match", className: "badge badge-blue" },
  related: { label: "Related Role", className: "badge" }
};

/* ==========================================
   MINIMALIST SVG ICONS (1.75px STROKE)
   ========================================== */

function Icon({ name, size = 16 }) {
  const props = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: "1.75",
    strokeLinecap: "round",
    strokeLinejoin: "round"
  };

  switch (name) {
    case "logo":
      return (
        <svg {...props}>
          <path d="M12 2L2 7l10 5 10-5-10-5z" />
          <path d="M2 17l10 5 10-5" />
          <path d="M2 12l10 5 10-5" />
        </svg>
      );
    case "dashboard":
      return (
        <svg {...props}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
        </svg>
      );
    case "file":
      return (
        <svg {...props}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="16" y1="13" x2="8" y2="13" />
          <line x1="16" y1="17" x2="8" y2="17" />
        </svg>
      );
    case "sparkles":
      return (
        <svg {...props}>
          <path d="M12 3l1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3z" />
        </svg>
      );
    case "briefcase":
      return (
        <svg {...props}>
          <rect x="2" y="7" width="20" height="14" rx="2" />
          <path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16" />
        </svg>
      );
    case "upload":
      return (
        <svg {...props}>
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
          <polyline points="17 8 12 3 7 8" />
          <line x1="12" y1="3" x2="12" y2="15" />
        </svg>
      );
    case "search":
      return (
        <svg {...props}>
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
      );
    case "menu":
      return (
        <svg {...props}>
          <line x1="3" y1="6" x2="21" y2="6" />
          <line x1="3" y1="12" x2="21" y2="12" />
          <line x1="3" y1="18" x2="21" y2="18" />
        </svg>
      );
    case "external":
      return (
        <svg {...props}>
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
          <polyline points="15 3 21 3 21 9" />
          <line x1="10" y1="14" x2="21" y2="3" />
        </svg>
      );
    case "check":
      return (
        <svg {...props}>
          <polyline points="20 6 9 17 4 12" />
        </svg>
      );
    default:
      return null;
  }
}

/* ==========================================
   REFINED JOB RECOMMENDATION CARD COMPONENT
   ========================================== */

function JobCard({
  bookmark,
  job,
  rank = null,
  onGenerateExplanation = null,
  isGeneratingExplanation = false
}) {
  const postings = useMemo(() => getDeduplicatedPostings(job), [job]);
  const locations = useMemo(
    () => getUniqueLocations(job, postings),
    [job, postings]
  );
  const postingDate = getPostingDate(job);
  const availableLinkCheckDate = getAvailableLinkCheckDate(job.postings);
  const showPostingDate = postingDate && (
    postingDate.label !== "Last checked" || postingDate.date !== availableLinkCheckDate
  );

  const inferredType =
    job.job_type && job.job_type !== "unclassified"
      ? job.job_type
      : classifyRoleType(job.job_title);
  const roleBadge = getRoleTypeBadge(inferredType);

  const workItems = (job.work_description || "")
    .split("\n")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

  const hasScore = typeof job.similarity_score === "number";
  const matchPercent = hasScore ? toPercent(job.similarity_score) : null;
  const tierBadge = hasScore ? MATCH_BADGES[getMatchTier(job)] : null;

  const companyInitials = (job.company_name || "").trim().split(/\s+/)
    .slice(0, 2).map((word) => word[0] || "").join("").toUpperCase();
  const hasSkillData = Array.isArray(job.matched_skills) || Array.isArray(job.missing_skills);
  const hasMissingSkills = Boolean(job.missing_skills?.length);

  return (
    <article className="job-card">
      <header className="job-card-header">
        <div className="job-card-identity">
          <div className="job-company-mark" aria-hidden="true">
            {companyInitials || <Icon name="briefcase" size={19} />}
          </div>
          <div className="job-card-heading">
            <div className="job-title-row">
              {rank !== null && <span className="job-rank-tag">#{rank}</span>}
              <h3 className="job-title">{job.job_title}</h3>
              {bookmark}
            </div>

            <div className="job-meta-row">
              <span className="job-company">{job.company_name}</span>
              {locations.length > 0 && (
                <>
                  <span className="meta-divider" aria-hidden="true">{"\u00b7"}</span>
                  <span className="job-meta-item">{locations.join(", ")}</span>
                </>
              )}
              {showPostingDate && (
                <>
                  <span className="meta-divider" aria-hidden="true">{"\u00b7"}</span>
                  <span className="job-meta-muted">{postingDate.label} {postingDate.date}</span>
                </>
              )}
              {availableLinkCheckDate && (
                <>
                  <span className="meta-divider" aria-hidden="true">{"\u00b7"}</span>
                  <span className="job-meta-muted">Application link checked {availableLinkCheckDate}</span>
                </>
              )}
            </div>

            <div className="job-card-badges">
              <span className={roleBadge.className}>{roleBadge.label}</span>
              {job.last_verified_at && <span className="job-meta-muted">
                Last verified {new Date(job.last_verified_at).toLocaleString()}
              </span>}
              {job.stale && <span className="availability-warning">
                {job.last_verified_at ? "Verification overdue" : "Availability unverified"}
              </span>}
              {tierBadge && <span className={tierBadge.className}>{tierBadge.label}</span>}
            </div>
          </div>
        </div>

        {hasScore && (
          <aside className="score-box" aria-label="Resume alignment ranking score">
            <div className="score-box-top">
              <span className="score-box-label">Ranking score</span>
              <span className="score-box-value">{matchPercent}/100</span>
            </div>
            <div className="score-progress-track">
              <div
                className="score-progress-fill"
                style={{ width: `${matchPercent}%` }}
              />
            </div>
          </aside>
        )}
      </header>

      {hasSkillData && (
        <div className={hasMissingSkills ? "job-skills-grid has-skill-gaps" : "job-skills-grid"}>
          <div>
            <h4 className="job-section-label">Matched skills</h4>
            {job.matched_skills?.length > 0 ? (
              <div className="skills-wrap">
                {job.matched_skills.map((skill) => (
                  <span className="skill-chip matched" key={skill}>
                    <Icon name="check" size={12} />
                    <span>{skill}</span>
                  </span>
                ))}
              </div>
            ) : (
              <span className="job-empty-hint">No exact skill matches found</span>
            )}
          </div>
          {hasMissingSkills && (
            <div>
              <h4 className="job-section-label">Skills to highlight or build</h4>
              <div className="skills-wrap">
                {job.missing_skills.map((skill) => (
                  <span className="skill-chip missing" key={skill}>
                    <span className="skill-plus" aria-hidden="true">+</span>
                    <span>{skill}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 4. Why this role appeared */}
      {job.explanation ? (
        <div className="ai-rationale">
          <div className="ai-rationale-header">
            <Icon name="sparkles" size={13} />
            <span>Why this role appeared</span>
          </div>
          <p className="ai-rationale-body">{job.explanation}</p>
          {job.whatToCheck && (
            <p className="ai-rationale-body ai-rationale-check">
              <strong>What to check</strong>
              {job.whatToCheck}
            </p>
          )}
        </div>
      ) : (
        hasScore &&
        onGenerateExplanation && (
          <div className="ai-rationale-action">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isGeneratingExplanation}
              onClick={() => onGenerateExplanation(job)}
            >
              <Icon name="sparkles" size={13} />
              {isGeneratingExplanation
                ? "Checking your résumé and the listing..."
                : "Why this role appeared"}
            </button>
            {job.explanationError && <p role="alert">{job.explanationError}</p>}
          </div>
        )
      )}

      {/* Structured Responsibilities & 5. Job Description Accordion */}
      {(workItems.length > 0 || job.description) && (
        <div className="job-details-group">
          {workItems.length > 0 && (
            <div className="job-responsibilities">
              <h4 className="job-section-label job-section-heading">
                <Icon name="briefcase" size={15} />
                Key responsibilities
              </h4>
              <ul className="work-list">
                {workItems.map((item, idx) => (
                  <li key={idx}>{item.replace(/^[-•*]\s*/, "")}</li>
                ))}
              </ul>
            </div>
          )}

          {job.description && (
            <details className="job-accordion">
              <summary className="job-accordion-trigger">
                <span className="job-section-heading">
                  <Icon name="file" size={15} />
                  Full job description
                </span>
                <span className="job-accordion-chevron" aria-hidden="true">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </span>
              </summary>
              <div className="job-accordion-panel">{job.description}</div>
            </details>
          )}
        </div>
      )}

      {/* 6. Compact Application Section */}
      <div className="job-apply-section">
        <h4 className="job-section-label job-section-heading">
          <Icon name="external" size={15} />
          {postings.length > 1 ? `Application links (${postings.length})` : "How to apply"}
        </h4>

        {postings.length > 0 ? (
          <div className="posting-list">
            {postings.map((posting, idx) => {
              const targetUrl =
                posting.application_url || posting.posting_url;
              const sourceLabel = getPostingSourceLabel(
                posting,
                targetUrl,
                idx
              );
              const cleanLoc = normalizeLocation(posting.location);
              const checkedDate = posting.latest_checked_at
                ? posting.latest_checked_at.slice(0, 10)
                : "";
              const isUnavailable =
                posting.latest_check_result === "closed" ||
                posting.latest_check_result === "broken";

              return (
                <div
                  className="posting-row"
                  key={posting.id ?? `${job.id}-posting-${idx}`}
                >
                  <div className="posting-meta">
                    <div className="posting-source-line">
                      <span className="posting-source">{sourceLabel}</span>
                      {locations.length > 1 && cleanLoc && (
                        <span className="posting-location">· {cleanLoc}</span>
                      )}
                    </div>

                    {(posting.latest_check_result || checkedDate) && (
                      <div
                        className={`posting-status ${
                          isUnavailable ? "unavailable" : ""
                        }`}
                      >
                        {posting.latest_check_result === "available" &&
                          "Previously available"}
                        {isUnavailable &&
                          `Status: ${posting.latest_check_result}`}
                        {checkedDate &&
                          `${
                            posting.latest_check_result ? " · " : ""
                          }Checked ${checkedDate}`}
                      </div>
                    )}
                  </div>

                  <a
                    href={targetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`btn btn-sm job-apply-btn ${
                      isUnavailable ? "btn-secondary" : "btn-primary"
                    }`}
                  >
                    <span>Apply Now</span>
                    <Icon name="external" size={13} />
                  </a>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="posting-unverified">
            This listing has no application link.
          </div>
        )}
      </div>
    </article>
  );
}

/* ==========================================
   MAIN APPLICATION
   ========================================== */

function CareerChat({ jobs, resumeFile, isOpen }) {
  const hasMatches = Boolean(resumeFile && jobs.length);
  const [selectedIds, setSelectedIds] = useState(() => jobs.slice(0, 5).map((job) => job.id));
  const [messages, setMessages] = useState([]);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const threadRef = useRef(null);
  const questionRef = useRef(null);
  const suggestedQuestions = hasMatches
    ? [
        selectedIds.length > 1 ? "Which role fits my experience best?" : "How well does this role fit my experience?",
        selectedIds.length > 1 ? "Compare the top two roles" : "What should I check before applying?"
      ]
    : ["What skills do I need for data analytics?", "How can I improve my résumé?"];

  useEffect(() => {
    const thread = threadRef.current;
    if (isOpen && thread) thread.scrollTop = thread.scrollHeight;
  }, [isOpen, messages]);

  function toggleJob(jobId) {
    setSelectedIds((ids) => ids.includes(jobId)
      ? ids.filter((id) => id !== jobId)
      : [...ids, jobId]);
    setMessages([]);
    setError("");
  }

  async function ask(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text || (hasMatches && !selectedIds.length) || pending) return;

    const history = messages.slice(-6).map(({ role, text: messageText }) => ({
      role, text: messageText.slice(0, 1500)
    }));

    setPending(true);
    setError("");
    try {
      let response;
      if (hasMatches) {
        const formData = new FormData();
        formData.append("file", resumeFile);
        formData.append("question", text);
        formData.append("history", JSON.stringify(history));
        selectedIds.forEach((id) => formData.append("job_ids", id));
        response = await fetch(`${API_BASE}/match-chat`, { method: "POST", body: formData });
      } else {
        response = await fetch(`${API_BASE}/career-chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: text, history })
        });
      }
      const data = await response.json();
      if (!response.ok || !data.answer) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Could not answer your question.");
      }

      setMessages((previous) => [
        ...previous,
        { role: "user", text },
        { role: "assistant", text: data.answer, jobIds: data.job_ids || [] }
      ]);
      setQuestion("");
    } catch (err) {
      setError(err.message || "Could not answer your question.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="match-chat-content">
      {hasMatches && (
        <details className="match-chat-scope">
          <summary>{selectedIds.length} of {jobs.length} roles selected</summary>
          <p>Select up to five roles. Changing the selection starts a new conversation.</p>
          <fieldset disabled={pending} aria-label="Roles to include">
            {jobs.map((job) => {
              const checked = selectedIds.includes(job.id);
              return (
                <label key={job.id}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && selectedIds.length === 5}
                    onChange={() => toggleJob(job.id)}
                  />
                  <span>{job.job_title} <small>{job.company_name}</small></span>
                </label>
              );
            })}
          </fieldset>
        </details>
      )}

      {messages.length > 0 ? (
        <div className="match-chat-thread" ref={threadRef} role="log" aria-label="Conversation">
          {messages.map((message, index) => (
            <div className={`match-chat-message ${message.role}`} key={index}>
              <strong>{message.role === "user" ? "You" : "Career Assistant"}</strong>
              <p>{message.text}</p>
              {message.jobIds?.length > 0 && (
                <ul className="match-chat-sources" aria-label="Listings referenced">
                  {message.jobIds.map((id) => {
                    const job = jobs.find((item) => item.id === id);
                    return job && <li key={id}>{job.job_title} ({job.company_name})</li>;
                  })}
                </ul>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="chat-welcome">
          <span className="chat-avatar" aria-hidden="true"><Icon name="sparkles" size={21} /></span>
          <h3>{hasMatches ? "Compare your matches" : "How can I help?"}</h3>
          <p>{hasMatches ? "Compare responsibilities, skills, and experience." : "Ask about tech roles, skills, or your job search."}</p>
          <div className="chat-suggestions">
            {suggestedQuestions.map((prompt) => (
              <button key={prompt} type="button" disabled={pending} onClick={() => {
                setQuestion(prompt);
                questionRef.current?.focus();
              }}>
                {prompt}
              </button>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={ask} className="match-chat-form">
        <label htmlFor="match-chat-question">Your question</label>
        {hasMatches && (
          <span className="match-chat-status">Groq uses excerpts from your résumé and the selected listings.</span>
        )}
        <textarea
          id="match-chat-question"
          ref={questionRef}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={600}
          rows={2}
          disabled={pending}
          placeholder={hasMatches ? "Which role fits my experience best?" : "What skills should I learn for data analytics?"}
        />
        {error && <p className="alert-error" role="alert">{error}</p>}
        {pending && <span className="match-chat-status" role="status">Preparing your answer...</span>}
        <button className="btn btn-primary btn-sm" disabled={pending || !question.trim() || (hasMatches && !selectedIds.length)}>
          Send question
        </button>
      </form>
    </div>
  );
}

function App() {
  const [activeNav, setActiveNav] = useState("overview");
  const [records, setRecords] = useState(() => {
    try {
      const rows = JSON.parse(sessionStorage.getItem("careerlens.tracker") || "[]");
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      if (records.length) sessionStorage.setItem("careerlens.tracker", JSON.stringify(records));
      else sessionStorage.removeItem("careerlens.tracker");
    } catch {
      // Keep using in-memory bookmarks when browser storage is disabled.
    }
  }, [records]);

  function removeJob(id) {
    setRecords(rows => rows.filter(row => row.id !== id));
  }

  function saveJob(job, updated) {
    const entry = { id: job.id, title: job.job_title, company: job.company_name,
      stage: "Saved", updated };
    setRecords(rows => rows.some(row => row.id === job.id) ? rows : [entry, ...rows]);
  }

  function changeStage(id, stage) {
    const updated = Date.now();
    setRecords(rows => rows.map(row => row.id === id ? { ...row, stage, updated } : row));
  }

  function bookmarkFor(job) {
    const id = job.id;
    const stage = records.find(row => row.id === id)?.stage;
    const tracked = stage && stage !== "Saved";
    const action = tracked ? "View in Application Tracker" : stage ? "Remove bookmark" : "Save job";
    return <span className="bookmark-wrap">
      <button type="button" className="btn btn-secondary btn-sm bookmark-button"
        title={action} aria-label={action + " - " + job.job_title}
        aria-pressed={tracked ? undefined : Boolean(stage)}
        onClick={() => tracked ? navigateTo("applications") : stage ? removeJob(id) : saveJob(job, Date.now())}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"
          fill={stage ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
          <path d="M5 4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17l-7-5-7 5Z" />
        </svg>
        {stage || "Save"}
      </button>
    </span>;
  }

  const [chatMode, setChatMode] = useState("general");
  const [chatOpen, setChatOpen] = useState(false);
  const chatLauncherRef = useRef(null);
  const chatCloseRef = useRef(null);
  const chatOpenerRef = useRef(null);

  useEffect(() => {
    if (chatOpen) chatCloseRef.current?.focus({ preventScroll: true });
  }, [chatOpen]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [revision, setRevision] = useState(0);
  const [jobs, setJobs] = useState([]);
  const [loadingJobs, setLoadingJobs] = useState(true);
  const [jobsError, setJobsError] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [locationFilter, setLocationFilter] = useState("all");
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [sortBy, setSortBy] = useState("newest");
  const [visibleCount, setVisibleCount] = useState(12);

  const fileInputRef = useRef(null);
  const analysisSequence = useRef(0);
  const [isDragging, setIsDragging] = useState(false);
  const [resumeFile, setResumeFile] = useState(null);
  const [jobTypePref, setJobTypePref] = useState("all");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [analysisResult, setAnalysisResult] = useState(null);
  const [tierFilter, setTierFilter] = useState("all");
  const [explainingJobId, setExplainingJobId] = useState(null);

  useEffect(() => {
    let active = true;

    async function loadJobs() {
      try {
        const res = await fetch(`${API_BASE}/jobs`);
        if (!res.ok) {
          throw new Error("Unable to load job listings from backend.");
        }
        const data = await res.json();
        if (active) {
          setJobsError("");
          if (!Array.isArray(data)) throw new Error("Invalid job listing response.");
          setJobs(data);
          const current = new Map(data.map(job => [job.id, job]));
          setAnalysisResult(previous => previous && ({
            ...previous,
            recommendedJobs: previous.recommendedJobs
              .filter(job => current.has(job.id))
              .map(job => ({ ...job, ...current.get(job.id) }))
          }));
        }
      } catch (err) {
        if (active) {
          setJobsError(err.message);
        }
      } finally {
        if (active) {
          setLoadingJobs(false);
        }
      }
    }

    loadJobs();
    const timer = window.setInterval(() => {
      if (!document.hidden) loadJobs();
    }, 15 * 60 * 1000);
    return () => {
      window.clearInterval(timer);
      active = false;
    };
  }, [revision]);

  const stats = useMemo(() => {
    let totalLinks = 0;
    let internshipCount = 0;
    let entryCount = 0;
    const locations = new Set();
    const regionCounts = new Map(Object.keys(MALAYSIAN_REGIONS).map((region) => [region, 0]));

    for (const job of jobs) {
      const postings = getDeduplicatedPostings(job);
      totalLinks += postings.length;

      const roleType = classifyRoleType(job.job_title);
      if (roleType === "internship") internshipCount += 1;
      if (roleType === "entry") entryCount += 1;

      const jobLocations = getUniqueLocations(job, postings);
      jobLocations.forEach((location) => locations.add(location.split(",")[0].trim()));

      const regions = new Set(jobLocations.map(getMalaysianRegion).filter(Boolean));
      for (const region of regions) {
        regionCounts.set(region, regionCounts.get(region) + 1);
      }
    }

    const hiringRegions = Array.from(regionCounts.entries())
      .sort(([regionA, countA], [regionB, countB]) => countB - countA || regionA.localeCompare(regionB));
    const allLocations = Array.from(locations).sort();

    return {
      totalJobs: jobs.length,
      totalLinks,
      internshipCount,
      entryCount,
      hiringRegions,
      allLocations
    };
  }, [jobs]);

  const matchedSkillSet = useMemo(() => {
    const set = new Set();
    if (!analysisResult?.recommendedJobs) return set;

    for (const job of analysisResult.recommendedJobs) {
      for (const skill of job.matched_skills || []) {
        set.add(skill.toLowerCase());
      }
    }
    return set;
  }, [analysisResult]);

  const recommendationTiers = useMemo(() => {
    const list = analysisResult?.recommendedJobs || [];
    const strong = list.filter((job) => getMatchTier(job) === "strong");
    const good = list.filter((job) => getMatchTier(job) === "good");
    const related = list.filter((job) => getMatchTier(job) === "related");
    const matches = [...strong, ...good];
    const visible = tierFilter === "all" ? matches
      : tierFilter === "strong" ? strong : good;

    return {
      allCount: matches.length,
      strongCount: strong.length,
      goodCount: good.length,
      visible,
      related
    };
  }, [analysisResult, tierFilter]);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const list = jobs.filter((job) => {
      const postings = getDeduplicatedPostings(job);

      if (verifiedOnly && postings.length === 0) {
        return false;
      }

      if (roleFilter !== "all") {
        if (classifyRoleType(job.job_title) !== roleFilter) {
          return false;
        }
      }

      if (locationFilter !== "all") {
        const locs = getUniqueLocations(job, postings).join(" ").toLowerCase();
        if (!locs.includes(locationFilter.toLowerCase())) {
          return false;
        }
      }

      if (q) {
        const haystack = [
          job.job_title,
          job.company_name,
          ...getUniqueLocations(job, postings)
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();

        if (!haystack.includes(q)) {
          return false;
        }
      }

      return true;
    });

    if (sortBy === "company") {
      return [...list].sort((a, b) =>
        (a.company_name || "").localeCompare(b.company_name || "")
      );
    }

    if (sortBy === "links") {
      return [...list].sort(
        (a, b) =>
          getDeduplicatedPostings(b).length - getDeduplicatedPostings(a).length
      );
    }

    return [...list].sort((a, b) => (b.id || 0) - (a.id || 0));
  }, [jobs, searchQuery, roleFilter, locationFilter, verifiedOnly, sortBy]);

  function handleFileSelection(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setUploadError("Only PDF resumes (.pdf) are supported.");
      return;
    }
    setResumeFile(file);
    setUploadError("");
  }

  async function handleAnalyzeResume() {
    if (!resumeFile) {
      setUploadError("Please select a PDF resume first.");
      return;
    }

    setUploading(true);
    setUploadError("");
    setTierFilter("all");

    const formData = new FormData();
    formData.append("file", resumeFile);
    formData.append("job_type", jobTypePref);

    try {
      const res = await fetch(`${API_BASE}/upload-resume`, {
        method: "POST",
        body: formData
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.detail || "Resume analysis failed.");
      }

      analysisSequence.current += 1;
      setAnalysisResult({
        id: analysisSequence.current,
        resumeFile,
        filename: data.filename || resumeFile.name,
        totalPages: data.total_pages || 1,
        selectedJobType: data.selected_job_type || jobTypePref,
        detectedSkills: data.detected_skills || [],
        recommendedJobs: data.recommended_jobs || []
      });
    } catch (err) {
      setUploadError(err.message);
    } finally {
      setUploading(false);
    }
  }

  async function handleGenerateExplanation(targetJob) {
    if (!analysisResult || explainingJobId !== null) return;

    setExplainingJobId(targetJob.id);

    function updateExplanation(fields) {
      setAnalysisResult((previous) => {
        if (previous !== analysisResult) return previous;

        return {
          ...previous,
          recommendedJobs: previous.recommendedJobs.map((job) =>
            job.id === targetJob.id ? { ...job, ...fields } : job
          )
        };
      });
    }

    try {
      const formData = new FormData();
      formData.append("file", analysisResult.resumeFile);
      for (const skill of analysisResult.detectedSkills) {
        formData.append("detected_skills", skill);
      }

      const res = await fetch(`${API_BASE}/jobs/${targetJob.id}/explanation`, {
        method: "POST",
        body: formData
      });
      const data = await res.json();

      if (!res.ok || !data.explanation) {
        throw new Error(typeof data.detail === "string" ? data.detail : "Could not generate an explanation.");
      }

      updateExplanation({
        explanation: data.explanation,
        whatToCheck: data.what_to_check,
        explanationError: ""
      });
    } catch (error) {
      updateExplanation({ explanationError: error.message });
    } finally {
      setExplainingJobId(null);
    }
  }

  function openChat(opener, mode = chatMode) {
    if (!chatOpen) chatOpenerRef.current = opener;
    setChatMode(mode);
    setChatOpen(true);
  }

  function closeChat() {
    setChatOpen(false);
    const opener = chatOpenerRef.current;
    (opener?.isConnected ? opener : chatLauncherRef.current)?.focus({ preventScroll: true });
  }

  function navigateTo(view) {
    setActiveNav(view);
    setMobileMenuOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const navItems = [
    { id: "overview", label: "Overview", icon: "dashboard" },
    {
      id: "analyzer",
      label: "Resume Analyzer",
      icon: "file",
      badge: analysisResult ? analysisResult.recommendedJobs.length : null
    },
    {
      id: "jobs",
      label: "Job Explorer",
      icon: "briefcase",
      badge: stats.totalJobs > 0 ? stats.totalJobs : null
    },
    { id: "automation", label: "Automation Centre", icon: "dashboard" },
    { id: "applications", label: "Application Tracker", icon: "briefcase" }
  ];

  const hasJobMatches = Boolean(analysisResult?.recommendedJobs.length);
  const matchChatAnalysis = chatMode === "matches" && hasJobMatches ? analysisResult : null;

  const currentNavTitle =
    navItems.find((item) => item.id === activeNav)?.label || "Overview";

  return (
    <div className="app-shell">
      {mobileMenuOpen && (
        <div
          className="sidebar-backdrop"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      <aside className={`sidebar ${mobileMenuOpen ? "open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">
            <Icon name="logo" size={16} />
          </div>
          <div className="brand-text">
            <span className="brand-title">CareerLens AI</span>
            <span className="brand-subtitle">Malaysian Tech Discovery</span>
          </div>
        </div>

        <div className="sidebar-section">
          <div className="sidebar-section-label">Workspace</div>
          <nav className="nav-list" aria-label="Main navigation">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`nav-item ${activeNav === item.id ? "active" : ""}`}
                aria-current={activeNav === item.id ? "page" : undefined}
                onClick={() => navigateTo(item.id)}
              >
                <span className="nav-item-left">
                  <Icon name={item.icon} size={16} />
                  <span>{item.label}</span>
                </span>
                {item.badge !== null && item.badge !== undefined && (
                  <span className="nav-badge">{item.badge}</span>
                )}
              </button>
            ))}
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="resume-mini-card">
            <div className="resume-mini-label">Active Resume</div>
            {analysisResult ? (
              <>
                <div
                  className="resume-mini-value"
                  title={analysisResult.filename}
                >
                  {analysisResult.filename}
                </div>
                <div className="resume-mini-meta">
                  {analysisResult.detectedSkills.length} skills extracted ·{" "}
                  {analysisResult.totalPages}p
                </div>
              </>
            ) : (
              <>
                <div className="resume-mini-value">No resume analyzed</div>
                <div className="resume-mini-meta">
                  Upload a PDF to find matching jobs
                </div>
              </>
            )}
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="mobile-menu-btn"
              aria-label="Open navigation"
              onClick={() => setMobileMenuOpen(true)}
            >
              <Icon name="menu" size={17} />
            </button>

            <div className="topbar-breadcrumb">
              <span className="breadcrumb-root">CareerLens</span>
              <span className="breadcrumb-sep">/</span>
              <span className="breadcrumb-current">{currentNavTitle}</span>
            </div>
          </div>

          <div className="topbar-right">
            <span className="status-pill">
              <span
                className={`status-dot ${analysisResult ? "ready" : ""}`}
              />
              {analysisResult
                ? `${analysisResult.detectedSkills.length} skills found`
                : "No résumé yet"}
            </span>

            {activeNav !== "analyzer" && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => navigateTo("analyzer")}
              >
                <Icon name="upload" size={14} />
                {analysisResult ? "Analyze again" : "Upload PDF"}
              </button>
            )}
          </div>
        </header>

        <main className="page-content">
          {jobsError && (
            <div className="alert-error" style={{ marginBottom: "20px" }}>
              Backend connection error: {jobsError}
            </div>
          )}

          {activeNav === "applications" && <Tracker records={records} save={changeStage}
            remove={removeJob} reset={() => setRecords([])} />}
          {activeNav === "automation" && <Operations base={API_BASE} onIngest={() => setRevision(n => n + 1)} />}
          {activeNav === "overview" && (
            <div>
              <section className="overview-hero" aria-labelledby="overview-title">
                <div className="overview-hero-content">
                  <h1 id="overview-title">Find your next tech role.</h1>
                  <p>Explore Malaysian tech jobs or upload your résumé to see which roles fit your skills and experience.</p>
                  <div className="overview-actions">
                    <button type="button" className="btn btn-primary" onClick={() => navigateTo("analyzer")}>
                      <Icon name="upload" size={16} />
                      Analyze résumé
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={() => navigateTo("jobs")}>
                      Browse jobs
                    </button>
                  </div>
                </div>
              </section>

              <div className="kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-top">
                    <span>Indexed IT Roles</span>
                    <Icon name="briefcase" size={15} />
                  </div>
                  <div className="kpi-value">
                    {loadingJobs ? "—" : stats.totalJobs}
                  </div>
                  <div className="kpi-footnote">
                    Curated Malaysian tech positions
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span>Application Channels</span>
                    <Icon name="external" size={15} />
                  </div>
                  <div className="kpi-value">
                    {loadingJobs ? "—" : stats.totalLinks}
                  </div>
                  <div className="kpi-footnote">
                    Direct career portals & job boards
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span>Internship & Grad Roles</span>
                    <Icon name="sparkles" size={15} />
                  </div>
                  <div className="kpi-value">
                    {loadingJobs
                      ? "—"
                      : stats.internshipCount + stats.entryCount}
                  </div>
                  <div className="kpi-footnote">
                    {stats.internshipCount} internships · {stats.entryCount}{" "}
                    entry-level
                  </div>
                </div>

                <div className="kpi-card">
                  <div className="kpi-top">
                    <span>Extracted Resume Skills</span>
                    <Icon name="file" size={15} />
                  </div>
                  <div className="kpi-value">
                    {analysisResult
                      ? analysisResult.detectedSkills.length
                      : 0}
                  </div>
                  <div className="kpi-footnote">
                    {analysisResult
                      ? `From ${analysisResult.filename}`
                      : "Upload PDF to extract skills"}
                  </div>
                </div>
              </div>

              <div className={analysisResult ? "dashboard-grid" : "dashboard-grid dashboard-grid-empty"}>
                {analysisResult && (
                  <div className="card">
                    <div className="card-header">
                      <div>
                        <h2 className="card-title">Résumé recommendations</h2>
                        <p className="card-subtitle">
                          {analysisResult.recommendedJobs.length} results
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => navigateTo("analyzer")}
                      >
                        View results
                      </button>
                    </div>
                    <div className="job-stack">
                      {analysisResult.recommendedJobs
                        .slice(0, 3)
                        .map((job, idx) => (
                          <div
                            key={job.id ?? idx}
                            className="posting-row"
                            style={{ backgroundColor: "var(--bg-surface)" }}
                          >
                            <div className="posting-meta">
                              <div className="posting-source">
                                #{idx + 1} · {job.job_title}
                              </div>
                              <div className="posting-status">
                                {job.company_name} ·{" "}
                                {toPercent(job.similarity_score)}/100 ranking score ·{" "}
                                {job.matched_skills?.length || 0} matched skills
                              </div>
                            </div>
                            {bookmarkFor(job)}
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() => navigateTo("analyzer")}
                            >
                              Inspect
                            </button>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "20px"
                  }}
                >
                  <div className="card">
                    <div className="card-header">
                      <div>
                        <h2 className="card-title">Resume Profile Status</h2>
                        <p className="card-subtitle">
                          AI skill extraction + role matching
                        </p>
                      </div>
                    </div>

                    {analysisResult ? (
                      <div>
                        <p
                          style={{
                            margin: "0 0 12px",
                            fontSize: "13px",
                            color: "var(--text-secondary)"
                          }}
                        >
                          Analyzed <strong>{analysisResult.filename}</strong> (
                          {analysisResult.totalPages} pages) and detected{" "}
                          <strong>
                            {analysisResult.detectedSkills.length} technical
                            skills
                          </strong>
                          .
                        </p>
                        <div
                          className="skills-wrap"
                          style={{ marginBottom: "14px" }}
                        >
                          {analysisResult.detectedSkills
                            .slice(0, 10)
                            .map((skill) => (
                              <span
                                key={skill}
                                className={`skill-chip ${
                                  matchedSkillSet.has(skill.toLowerCase())
                                    ? "matched"
                                    : ""
                                }`}
                              >
                                {skill}
                              </span>
                            ))}
                          {analysisResult.detectedSkills.length > 10 && (
                            <span className="skill-chip">
                              +{analysisResult.detectedSkills.length - 10} more
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => navigateTo("analyzer")}
                        >
                          View All {analysisResult.recommendedJobs.length}{" "}
                          Results
                        </button>
                      </div>
                    ) : (
                      <div>
                        <p
                          style={{
                            margin: "0 0 14px",
                            fontSize: "13px",
                            color: "var(--text-secondary)"
                          }}
                        >
                          Upload your PDF resume to extract your programming
                          languages, frameworks, and tools, then rank the best
                          matching roles.
                        </p>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => navigateTo("analyzer")}
                        >
                          <Icon name="upload" size={14} />
                          Upload PDF Resume
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="card">
                    <div className="card-header">
                      <div>
                        <h2 className="card-title">Top Hiring Locations</h2>
                        <p className="card-subtitle">
                          Roles by Malaysian state and federal territory
                        </p>
                      </div>
                    </div>

                    {stats.totalJobs > 0 ? (
                      <div className="hub-list">
                        {stats.hiringRegions.map(([region, count]) => {
                          const pct =
                            stats.totalJobs > 0
                              ? Math.round((count / stats.totalJobs) * 100)
                              : 0;
                          return (
                            <div className="hub-row" key={region}>
                              <div className="hub-row-header">
                                <span className="hub-name">{region}</span>
                                <span className="hub-count">{count} roles</span>
                              </div>
                              <div className="progress-track">
                                <div
                                  className="progress-fill"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p
                        style={{
                          margin: 0,
                          fontSize: "13px",
                          color: "var(--text-muted)"
                        }}
                      >
                        Location metadata will appear once jobs finish loading.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeNav === "analyzer" && (
            <div>
              <div className="page-header">
                <div>
                  <h1 className="page-title">Résumé Analyzer</h1>
                  <p className="page-description">
                    Upload your PDF to see the skills we find and the jobs that best fit your experience.
                  </p>
                </div>
              </div>

              <div className="analyzer-grid">
                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Upload your résumé</h2>
                      <p className="card-subtitle">
                        Choose a PDF with selectable text.
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={uploading}
                    className={`dropzone ${isDragging ? "dragging" : ""}`}
                    onClick={() => fileInputRef.current?.click()}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragging(false);
                      if (!uploading) handleFileSelection(e.dataTransfer.files?.[0]);
                    }}
                  >
                    <span className="dropzone-icon">
                      <Icon name="upload" size={18} />
                    </span>
                    <span className="dropzone-title">
                      Choose a PDF
                    </span>
                    <span className="dropzone-hint">Or drag and drop it here</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pdf,application/pdf"
                    style={{ display: "none" }}
                    disabled={uploading}
                    onChange={(e) => handleFileSelection(e.target.files?.[0])}
                  />

                  {resumeFile && (
                    <div className="selected-file-bar">
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontWeight: 600,
                            fontSize: "13px",
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis"
                          }}
                        >
                          {resumeFile.name}
                        </div>
                        <div
                          style={{
                            fontSize: "12px",
                            color: "var(--text-muted)"
                          }}
                        >
                          {(resumeFile.size / 1024).toFixed(1)} KB · Ready for
                          analysis
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={uploading}
                        onClick={() => {
                          setResumeFile(null);
                          if (fileInputRef.current) {
                            fileInputRef.current.value = "";
                          }
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  )}

                  <div style={{ marginTop: "16px" }}>
                    <label
                      htmlFor="role-pref-select"
                      style={{
                        display: "block",
                        fontSize: "13px",
                        fontWeight: 600,
                        marginBottom: "6px"
                      }}
                    >
                      Target Role Preference
                    </label>
                    <select
                      id="role-pref-select"
                      className="select"
                      value={jobTypePref}
                      disabled={uploading}
                      onChange={(e) => setJobTypePref(e.target.value)}
                    >
                      <option value="all">All Roles</option>
                      <option value="internship">
                        Internship / Industrial Training
                      </option>
                      <option value="entry">
                        Entry-Level / Fresh Graduate
                      </option>
                    </select>
                  </div>

                  <div style={{ marginTop: "16px" }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ width: "100%", height: "40px" }}
                      disabled={!resumeFile || uploading}
                      onClick={handleAnalyzeResume}
                    >
                      {uploading
                        ? "Extracting Skills & Matching Roles..."
                        : "Find matching jobs"}
                    </button>
                  </div>

                  {uploadError && (
                    <div className="alert-error">{uploadError}</div>
                  )}
                </div>

                <div className="card">
                  <div className="card-header">
                    <div>
                      <h2 className="card-title">Extracted Technical Profile</h2>
                      <p className="card-subtitle">
                        {analysisResult
                          ? `${analysisResult.detectedSkills.length} skills identified from ${analysisResult.filename}`
                          : "Skills detected by AI will appear here"}
                      </p>
                    </div>
                    {analysisResult && (
                      <span className="badge badge-green">
                        {analysisResult.totalPages}{" "}
                        {analysisResult.totalPages === 1 ? "Page" : "Pages"}
                      </span>
                    )}
                  </div>

                  {uploading ? (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: "10px"
                      }}
                    >
                      <div
                        className="skeleton"
                        style={{ height: "20px", width: "60%" }}
                      />
                      <div className="skeleton" style={{ height: "90px" }} />
                      <div
                        className="skeleton"
                        style={{ height: "36px", width: "45%" }}
                      />
                    </div>
                  ) : analysisResult ? (
                    <div>
                      {analysisResult.detectedSkills.length > 0 ? (
                        <>
                          <div className="skills-wrap">
                            {analysisResult.detectedSkills.map((skill) => {
                              const isMatched = matchedSkillSet.has(
                                skill.toLowerCase()
                              );
                              return (
                                <span
                                  key={skill}
                                  className={`skill-chip ${
                                    isMatched ? "matched" : ""
                                  }`}
                                  title={
                                    isMatched
                                      ? "Matched in your recommended jobs"
                                      : "Extracted from resume"
                                  }
                                >
                                  {isMatched && <Icon name="check" size={12} />}
                                  {skill}
                                </span>
                              );
                            })}
                          </div>

                          <p
                            style={{
                              marginTop: "14px",
                              fontSize: "12.5px",
                              color: "var(--text-muted)"
                            }}
                          >
                            Green badges indicate skills matched across your
                            qualified recommendations below.
                          </p>
                        </>
                      ) : (
                        <p style={{ color: "var(--text-muted)", margin: 0 }}>
                          No technical skills were detected in this PDF. Try
                          uploading a resume with a clearer skills or project
                          section.
                        </p>
                      )}
                    </div>
                  ) : (
                    <div
                      style={{
                        padding: "28px 16px",
                        textAlign: "center",
                        color: "var(--text-muted)",
                        backgroundColor: "#fafafa",
                        borderRadius: "var(--radius-md)",
                        border: "1px solid var(--border-subtle)"
                      }}
                    >
                      Upload a PDF resume on the left to inspect your extracted
                      skill profile and qualified matches.
                    </div>
                  )}
                </div>
              </div>

              {analysisResult && (
                <div style={{ marginTop: "28px" }}>
                  {analysisResult.recommendedJobs.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm match-chat-entry"
                      aria-controls="career-chat-panel"
                      onClick={(event) => openChat(event.currentTarget, "matches")}
                    >
                      <Icon name="sparkles" size={16} />
                      Ask about my matches
                    </button>
                  )}
                  <div className="page-header">
                    <div>
                      <h2 className="page-title" style={{ fontSize: "18px" }}>
                        Recommended roles (
                        {recommendationTiers.allCount})
                      </h2>
                      <p className="page-description">
                        Ranking scores measure how closely each listing aligns with your resume.
                      </p>
                    </div>

                    {recommendationTiers.allCount > 0 && (
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: "8px"
                        }}
                      >
                        <button
                          type="button"
                          className={`btn btn-sm ${
                            tierFilter === "all"
                              ? "btn-primary"
                              : "btn-secondary"
                          }`}
                          onClick={() => setTierFilter("all")}
                        >
                          All Matches ({recommendationTiers.allCount})
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${
                            tierFilter === "strong"
                              ? "btn-primary"
                              : "btn-secondary"
                          }`}
                          onClick={() => setTierFilter("strong")}
                        >
                          Strong ({recommendationTiers.strongCount})
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${
                            tierFilter === "good"
                              ? "btn-primary"
                              : "btn-secondary"
                          }`}
                          onClick={() => setTierFilter("good")}
                        >
                          Good 50–64% ({recommendationTiers.goodCount})
                        </button>
                      </div>
                    )}
                  </div>

                  {recommendationTiers.visible.length === 0 && (
                    <div className="empty-state">
                      <h2 className="empty-state-title">
                        {tierFilter === "all" ? "No roles met the match cutoff" : "No roles in this score tier"}
                      </h2>
                      <p className="empty-state-desc">
                        Check another score tier or adjust your target role preference.
                      </p>
                    </div>
                  )}

                  {[
                    { label: "", roles: recommendationTiers.visible },
                    { label: "Related roles", roles: tierFilter === "all" ? recommendationTiers.related : [] }
                  ].map(({ label, roles }) => roles.length > 0 && (
                    <Fragment key={label}>
                      {label && (
                        <div className="page-header" style={{ marginTop: "24px" }}>
                          <div>
                            <h3 className="page-title" style={{ fontSize: "16px" }}>{label}</h3>
                            <p className="page-description">
                              These listings scored below the match cutoff.
                            </p>
                          </div>
                        </div>
                      )}
                      <div className="job-stack">
                        {roles.map((job) => (
                          <JobCard bookmark={bookmarkFor(job)}
                            key={job.id}
                            job={job}
                            rank={label ? null : analysisResult.recommendedJobs.findIndex((item) => item.id === job.id) + 1}
                            onGenerateExplanation={handleGenerateExplanation}
                            isGeneratingExplanation={explainingJobId === job.id}
                          />
                        ))}
                      </div>
                    </Fragment>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeNav === "jobs" && (
            <div>
              <div className="page-header">
                <div>
                  <h1 className="page-title">Job Explorer</h1>
                  <p className="page-description">
                    Search and filter all {stats.totalJobs} indexed Malaysian IT
                    roles and available application links.
                  </p>
                </div>
              </div>

              <div className="toolbar">
                <div className="search-input-wrap">
                  <span className="search-input-icon">
                    <Icon name="search" size={15} />
                  </span>
                  <input
                    type="text"
                    className="input"
                    placeholder="Search by title, company, or city..."
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setVisibleCount(12);
                    }}
                  />
                </div>

                <select
                  className="select"
                  aria-label="Filter by role level"
                  value={roleFilter}
                  onChange={(e) => {
                    setRoleFilter(e.target.value);
                    setVisibleCount(12);
                  }}
                >
                  <option value="all">All Role Levels</option>
                  <option value="internship">Internship</option>
                  <option value="entry">Entry-Level / Graduate</option>
                  <option value="experienced">Mid / Senior</option>
                  <option value="general">Standard Role</option>
                </select>

                <select
                  className="select"
                  aria-label="Filter by location"
                  value={locationFilter}
                  onChange={(e) => {
                    setLocationFilter(e.target.value);
                    setVisibleCount(12);
                  }}
                >
                  <option value="all">All Locations</option>
                  {stats.allLocations.map((loc) => (
                    <option key={loc} value={loc}>
                      {loc}
                    </option>
                  ))}
                </select>

                <select
                  className="select"
                  aria-label="Sort jobs"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                >
                  <option value="newest">Sort: Newest</option>
                  <option value="links">Sort: Most Links</option>
                  <option value="company">Sort: Company A–Z</option>
                </select>
              </div>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "12px",
                  marginBottom: "16px"
                }}
              >
                <span style={{ fontSize: "13px", color: "var(--text-muted)" }}>
                  Showing{" "}
                  <strong style={{ color: "var(--text-primary)" }}>
                    {Math.min(visibleCount, filteredJobs.length)}
                  </strong>{" "}
                  of{" "}
                  <strong style={{ color: "var(--text-primary)" }}>
                    {filteredJobs.length}
                  </strong>{" "}
                  matching roles
                </span>

                <label className="checkbox-pill">
                  <input
                    type="checkbox"
                    checked={verifiedOnly}
                    onChange={(e) => {
                      setVerifiedOnly(e.target.checked);
                      setVisibleCount(12);
                    }}
                  />
                  With application links only
                </label>
              </div>

              {loadingJobs ? (
                <div className="job-stack">
                  {[1, 2, 3, 4].map((n) => (
                    <div
                      key={n}
                      className="skeleton"
                      style={{ height: "160px", borderRadius: "12px" }}
                    />
                  ))}
                </div>
              ) : filteredJobs.length === 0 ? (
                <div className="empty-state">
                  <h2 className="empty-state-title">No matching jobs found</h2>
                  <p className="empty-state-desc">
                    Try clearing your search keyword or resetting the role and
                    location filters.
                  </p>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      setSearchQuery("");
                      setRoleFilter("all");
                      setLocationFilter("all");
                      setVerifiedOnly(false);
                    }}
                  >
                    Reset Filters
                  </button>
                </div>
              ) : (
                <>
                  <div className="job-stack">
                    {filteredJobs.slice(0, visibleCount).map((job) => (
                      <JobCard bookmark={bookmarkFor(job)} key={job.id} job={job} />
                    ))}
                  </div>

                  {visibleCount < filteredJobs.length && (
                    <div
                      style={{
                        marginTop: "24px",
                        display: "flex",
                        justifyContent: "center"
                      }}
                    >
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setVisibleCount((prev) => prev + 12)}
                      >
                        Load More Roles ({filteredJobs.length - visibleCount}{" "}
                        remaining)
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </main>
      </div>

      <div className="career-chat-widget">
        <button
          ref={chatLauncherRef}
          className="btn btn-primary career-chat-launcher"
          type="button"
          aria-expanded={chatOpen}
          aria-controls="career-chat-panel"
          onClick={(event) => chatOpen ? closeChat() : openChat(event.currentTarget)}
        >
          <Icon name="sparkles" size={17} />
          Career Assistant
        </button>

        <section
          id="career-chat-panel"
          className="career-chat-panel"
          aria-labelledby="career-chat-title"
          hidden={!chatOpen}
          onKeyDown={(event) => {
            if (event.key === "Escape") closeChat();
          }}
        >
          <header className="career-chat-header">
            <span className="chat-avatar chat-header-avatar" aria-hidden="true"><Icon name="sparkles" size={19} /></span>
            <div className="career-chat-heading">
              <h2 id="career-chat-title">Career Assistant</h2>
              <p>{matchChatAnalysis ? "Job matches attached" : "General career questions"}</p>
            </div>
            <button
              ref={chatCloseRef}
              type="button"
              className="btn btn-secondary btn-sm career-chat-close"
              aria-label="Close Career Assistant"
              onClick={closeChat}
            >
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          </header>

          {hasJobMatches && (
            <div className="career-chat-mode">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setChatMode(matchChatAnalysis ? "general" : "matches")}
              >
                {matchChatAnalysis ? "Start general chat" : "Ask about my matches"}
              </button>
            </div>
          )}

          <CareerChat
            key={matchChatAnalysis?.id ?? "general"}
            jobs={matchChatAnalysis?.recommendedJobs ?? []}
            resumeFile={matchChatAnalysis?.resumeFile ?? null}
            isOpen={chatOpen}
          />
        </section>
      </div>
    </div>
  );
}

export default App;
