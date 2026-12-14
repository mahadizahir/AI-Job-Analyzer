"""Minimal ASGI entry point for the n8n tunnel."""
import secrets

from fastapi import Depends, FastAPI, Header, HTTPException

from .automation_api import ingest
from .settings import setting

app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None, redirect_slashes=False)


def authorize_ingestion(x_automation_key: str = Header("")):
    key = setting("N8N_INGEST_KEY").strip()
    if not key or not secrets.compare_digest(key.encode(), x_automation_key.encode()):
        raise HTTPException(401, "Ingestion key required")


app.add_api_route(
    "/automation/ingest",
    ingest,
    methods=["POST"],
    dependencies=[Depends(authorize_ingestion)],
)
