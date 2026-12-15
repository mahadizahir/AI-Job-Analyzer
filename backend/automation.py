import json
import logging
import time
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

if __package__:
    from .database import initialize_empty_database
    from .notifications import notify
    from .models import AutomationExecution as Run, Base
else:
    from database import initialize_empty_database
    from notifications import notify
    from models import AutomationExecution as Run, Base


def now():
    return datetime.now(timezone.utc).isoformat()


def serialize(row):
    data = {
        c.name: getattr(row, c.name)
        for c in Run.__table__.columns
        if c.name not in ("active", "request_key")
    }
    data["summary"] = json.loads(row.summary)
    return data


class Busy(Exception):
    pass


def run(engine, collect, key=None, *, workflow="Job ingestion"):
    initialize_empty_database(engine, Base.metadata)
    with Session(engine, expire_on_commit=False) as db:
        row = Run(
            workflow=workflow, active="ingestion", request_key=key, status="RUNNING", started=now()
        )
        db.add(row)
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            if key:
                previous = db.scalar(select(Run).where(Run.request_key == key))
                if previous and previous.completed:
                    return serialize(previous)
            if db.scalar(select(Run.id).where(Run.active == "ingestion")) is not None:
                raise Busy from None
            raise

        start = time.monotonic()
        counts, ids = {}, []
        try:
            collect(counts, ids)
        except Exception as exc:
            row.error = (
                str(exc)
                if type(exc) is RuntimeError
                and str(exc)
                in (
                    "HEADCOUNTLABS_API_KEY not found.",
                    "API rate limit reached.",
                    "API key is invalid or unauthorized.",
                )
                else type(exc).__name__
            )
        row.processed = counts.get("received", 0)
        row.inserted = len(ids)
        row.updated = counts.get("existing_jobs_enriched", 0)
        row.duplicates = sum(counts.get(k, 0) for k in ("duplicate_api", "duplicate_database"))
        row.invalid = counts.get("missing_fields", 0)
        row.failed_requests = counts.get("failed_pages", 0) + counts.get("failed_rechecks", 0)
        if row.failed_requests and not row.error:
            row.error = "Provider page or saved posting check failed"
        row.status = "SUCCESS"
        if row.error:
            row.status = (
                "PARTIAL_SUCCESS"
                if counts.get("pages") or counts.get("availability", {}).get("confirmed")
                else "FAILED"
            )
        row.summary = json.dumps(counts)
        row.completed = now()
        row.duration = round(time.monotonic() - start, 3)
        row.active = None
        db.commit()
        result = serialize(row)
        logging.getLogger(__name__).info(
            "execution=%s workflow=%s status=%s seconds=%s inserted=%s failed_requests=%s",
            row.id, workflow, row.status, row.duration, row.inserted, row.failed_requests,
        )
        notify(engine, result, ids, bool(key and key.startswith("daily-")))
        return result
