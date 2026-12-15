import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .automation import Busy, Run, run, serialize
from .database import engine
from .settings import automation_key, setting
from .fetch_more_jobs import collect, verify_saved_jobs


def authorize(request: Request, x_automation_key: str = Header("")):
    if (
        setting("CAREERLENS_LOCAL_UI") == "1"
        and request.client and request.client.host == "127.0.0.1"
        and request.headers.get("host") in {
            "127.0.0.1:8010", "localhost:8010", "127.0.0.1:8000", "localhost:8000"
        }
        and request.headers.get("origin") in {
            "http://127.0.0.1:5174", "http://localhost:5174",
            "http://127.0.0.1:5173", "http://localhost:5173",
        }
        and "forwarded" not in request.headers
        and "x-forwarded-for" not in request.headers
        and not x_automation_key
    ):
        return
    key = automation_key()
    if not key or not secrets.compare_digest(key.encode(), x_automation_key.encode()):
        raise HTTPException(401, "Automation key required")


router = APIRouter(prefix="/automation", dependencies=[Depends(authorize)])


@router.post("/ingest")
def ingest(idempotency_key: Annotated[str | None, Header(min_length=1, max_length=120)] = None):
    try:
        return run(engine, collect, idempotency_key)
    except Busy:
        raise HTTPException(409, "Ingestion already running") from None


@router.post("/verify")
def verify():
    try:
        return run(engine, verify_saved_jobs, workflow="Availability verification")
    except Busy:
        raise HTTPException(409, "Ingestion already running") from None


@router.get("/executions")
def history(limit: int = Query(25, ge=1, le=100), offset: int = Query(0, ge=0)):
    with Session(engine) as db:
        return [
            serialize(r)
            for r in db.scalars(select(Run).order_by(Run.id.desc()).offset(offset).limit(limit))
        ]


@router.get("/executions/{execution_id}")
def details(execution_id: int):
    with Session(engine) as db:
        row = db.get(Run, execution_id)
        if not row:
            raise HTTPException(404, "Unknown execution")
        return serialize(row)


@router.get("/status")
def status():
    rows = history(1, 0)
    return rows[0] if rows else None


@router.get("/stats")
def stats():
    with Session(engine) as db:
        return dict(db.execute(select(
            func.count().label("total"),
            func.count().filter(Run.workflow == "Job ingestion").label("ingestions"),
            func.coalesce(func.sum(Run.inserted).filter(Run.workflow == "Job ingestion"), 0).label("imported"),
            func.count().filter(Run.status == "SUCCESS").label("successful"),
            func.count().filter(Run.status == "FAILED").label("failed"),
            func.count().filter(Run.status == "PARTIAL_SUCCESS").label("partial"),
            func.avg(Run.duration).label("average"),
            func.max(Run.completed).filter(Run.status == "SUCCESS").label("last"),
        )).mappings().one())


@router.get("/quality")
def quality():
    from .quality import audit

    with Session(engine) as db:
        return audit(db)
