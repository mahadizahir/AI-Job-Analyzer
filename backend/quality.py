from collections import Counter
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import selectinload

if __package__:
    from .fetch_more_jobs import is_valid_date, is_valid_url, normalize
    from .deadlines import get_application_deadline
    from .availability import expiry_reason, verification, is_visible_job
    from .models import Job, Posting
else:
    from fetch_more_jobs import is_valid_date, is_valid_url, normalize
    from deadlines import get_application_deadline
    from availability import expiry_reason, verification, is_visible_job
    from models import Job, Posting


def inspect_job(job, seen):
    errors, warnings = [], []
    identity = normalize(job.company_name), normalize(job.job_title)
    duplicate = all(identity) and identity in seen
    seen.add(identity)
    for label, value in (
        ("company", job.company_name),
        ("title", job.job_title),
        ("description", job.description),
    ):
        if not normalize(value):
            errors.append("Missing " + label)
    urls = [job.application_url] + [
        url for p in job.postings for url in (p.application_url, p.posting_url)
    ]
    if not any(normalize(url) for url in urls):
        errors.append("Missing application URL")
    elif any(url and not is_valid_url(url) for url in urls):
        errors.append("Invalid application URL")
    if job.date_verified and not is_valid_date(job.date_verified):
        errors.append("Invalid verification date")
    for p in job.postings:
        if p.source_posted_at:
            try:
                datetime.fromisoformat(p.source_posted_at.replace("Z", "+00:00"))
                if not is_valid_date(p.source_posted_at[:10]):
                    raise ValueError
            except ValueError:
                errors.append("Invalid posting date")
        ended = normalize(p.posting_status) in ("closed", "expired", "delisted", "no_longer_listed")
        if (ended and p.latest_check_result == "available") or (
            p.posting_status == "listed" and p.latest_check_result == "closed"
        ):
            warnings.append("Conflicting availability")
        if p.latest_check_result == "broken":
            warnings.append("Broken posting")
    deadline = get_application_deadline(job.description)
    reason = expiry_reason(job)
    freshness = verification(job)
    if not is_visible_job(job):
        freshness["stale"] = False
    elif freshness["stale"]:
        warnings.append("Stale verification" if freshness["last_verified_at"] else "Never verified")
    return dict(
        id=job.id,
        title=job.job_title,
        company=job.company_name,
        errors=sorted(set(errors)),
        warnings=sorted(set(warnings)),
        duplicate=duplicate,
        expired=bool(reason),
        expiry_reason=reason,
        **freshness,
        url=job.application_url,
        verified=job.date_verified,
        deadline=deadline.isoformat() if deadline else None,
        postings=[
            dict(
                id=p.id,
                confirmed_at=p.verification.confirmed_at if p.verification else None,
                url=p.application_url or p.posting_url,
                posted=p.source_posted_at,
                status=p.posting_status,
                check=p.latest_check_result,
            )
            for p in job.postings
        ],
    )


def audit(db):
    rows, categories, seen = [], Counter(), set()
    valid = missing = duplicates = expired = 0
    query = select(Job).options(
        selectinload(Job.postings).selectinload(Posting.verification)
    ).order_by(Job.id)
    for job in db.scalars(query):
        row = inspect_job(job, seen)
        rows.append(row)
        categories.update(row["errors"] + row["warnings"])
        missing += any(e.startswith("Missing") for e in row["errors"])
        duplicates += row["duplicate"]
        expired += row["expired"]
        valid += not (row["errors"] or row["duplicate"] or row["expired"])
    total = len(rows)
    return dict(
        total=total,
        valid=valid,
        invalid=total - valid,
        missing=missing,
        duplicates=duplicates,
        expired=expired,
        stale=sum(r["stale"] for r in rows),
        categories=categories,
        percentage=round(100 * valid / total, 1) if total else None,
        checked=datetime.now(timezone.utc).isoformat(),
        records=rows[::-1],
    )
