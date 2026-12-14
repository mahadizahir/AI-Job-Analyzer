"""Shared listing policy for discovery, ranking and quality reports."""

from urllib.parse import urlsplit
from datetime import datetime, timezone

if __package__:
    from .deadlines import MALAYSIA_TIME, get_application_deadline
    from .settings import STALE_DAYS
else:
    from deadlines import MALAYSIA_TIME, get_application_deadline
    from settings import STALE_DAYS

ENDED = {"closed", "expired", "delisted", "no_longer_listed"}


def is_closed(posting):
    return (posting.posting_status or "").strip().lower() in ENDED or (
        posting.latest_check_result or ""
    ).strip().lower() in {"closed", "expired"}


def is_usable_posting(posting):
    return (
        not is_closed(posting) and (posting.latest_check_result or "").strip().lower() != "broken"
    )


def expiry_reason(job, today=None):
    deadline = get_application_deadline(job.description)
    if deadline and deadline < (today or datetime.now(MALAYSIA_TIME).date()):
        return "Application deadline passed"
    if job.postings and all(is_closed(p) for p in job.postings):
        return "All postings closed"
    return None


def is_visible_job(job, *, today=None):
    return not expiry_reason(job, today) and (
        not job.postings or any(is_usable_posting(p) for p in job.postings)
    )


def verification(job, now=None):
    now = now or datetime.now(timezone.utc)
    dates = []
    for posting in job.postings:
        if not is_usable_posting(posting):
            continue
        if posting.verification:
            dates.append(posting.verification.confirmed_at)
        if posting.latest_check_result == "available" and posting.latest_checked_at:
            dates.append(posting.latest_checked_at)
    valid = []
    for value in dates:
        try:
            stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=timezone.utc)
            if stamp <= now:
                valid.append(stamp)
        except ValueError:
            continue
    latest = max(valid, default=None)
    return {
        "last_verified_at": latest.astimezone(timezone.utc).isoformat() if latest else None,
        "stale": latest is None or (now - latest).days >= STALE_DAYS,
    }


def is_valid_url(value):
    if not isinstance(value, str) or not value.strip():
        return False

    try:
        parsed = urlsplit(value)

        return (
            parsed.scheme in ["http", "https"]
            and bool(parsed.hostname)
            and not any(char.isspace() for char in value)
            and parsed.port != 0
            and not parsed.username
            and not parsed.password
        )

    except ValueError:
        return False


def posting_link(posting):
    return next((url for url in (posting.application_url, posting.posting_url)
                 if is_valid_url(url)), None)


def application_options(job):
    """Keep distinct usable destinations. Never revive a closed posting via the job URL."""
    ranked = sorted(
        (p for p in job.postings if is_usable_posting(p) and posting_link(p)),
        key=lambda p: (p.posting_status == "listed", p.latest_check_result == "available",
                       is_valid_url(p.application_url), bool(p.location), -(p.id or 0)),
        reverse=True,
    )
    unique = {}
    for posting in ranked:
        unique.setdefault(posting_link(posting), posting)
    if unique:
        return next(iter(unique)), list(unique.values())
    url = job.application_url
    if is_valid_url(url) and not any(
        url in (p.application_url, p.posting_url) for p in job.postings if not is_usable_posting(p)
    ):
        return url, []
    return None, []


def is_recommendable(job, *, today=None):
    return is_visible_job(job, today=today) and bool(application_options(job)[0])
