from fastapi.testclient import TestClient

from backend import automation_api
from backend.ingestion_gateway import app


def test_ingestion_only(monkeypatch):
    monkeypatch.setenv("AUTOMATION_API_KEY", "admin")
    monkeypatch.setenv("N8N_INGEST_KEY", "")
    monkeypatch.setattr(automation_api, "run", lambda engine, collect, key: {"key": key})
    with TestClient(app) as client:
        path = "/automation/ingest"
        assert client.post(path).status_code == 401
        monkeypatch.setenv("N8N_INGEST_KEY", "test-only")
        assert client.post(path, headers={"X-Automation-Key": "admin"}).status_code == 401
        client.headers.update({"X-Automation-Key": "test-only", "Idempotency-Key": "daily"})
        assert client.post(path).json() == {"key": "daily"}
        assert client.get(path).status_code == 405
        for url in ("/docs", "/openapi.json", "/jobs", "/automation/stats", "/automation/applications"):
            assert client.get(url).status_code == 404
        for url in ("/career-chat", "/upload-resume", "/automation/verify"):
            assert client.post(url).status_code == 404
