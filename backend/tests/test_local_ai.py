"""Exercise the actual PDF parser and optionally cached MiniLM without contacting providers."""
import os
from io import BytesIO

import numpy as np
import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from sqlalchemy import create_engine
from sqlalchemy.orm import Session


def resume_pdf():
    writer = PdfWriter()
    page = writer.add_blank_page(612, 792)
    name = NameObject
    font = DictionaryObject({
        name("/Type"): name("/Font"), name("/Subtype"): name("/Type1"),
        name("/BaseFont"): name("/Helvetica"),
    })
    page[name("/Resources")] = DictionaryObject({
        name("/Font"): DictionaryObject({name("/F1"): font})
    })
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 30 700 Td (Python SQL backend developer building REST APIs) Tj ET")
    page[name("/Contents")] = stream
    buf = BytesIO()
    writer.write(buf)
    return buf.getvalue()


@pytest.fixture
def local_api(tmp_path, monkeypatch):
    from backend import database
    from backend.models import Base

    engine = create_engine(f"sqlite:///{tmp_path / 'catalog.db'}")
    monkeypatch.setattr(database, "engine", engine)
    from backend import main, recommender, automation_api
    database.initialize_empty_database(engine, Base.metadata)
    for module in (main, recommender, automation_api):
        monkeypatch.setattr(module, "engine", engine)
    monkeypatch.setattr(recommender, "CACHE_PATH", tmp_path / "cache.npz")
    try:
        with TestClient(main.app) as client:
            yield main, recommender, client
    finally:
        engine.dispose()


def test_resume_and_local_cors(local_api, monkeypatch):
    main, _, client = local_api
    assert client.get("/").status_code == 200
    assert client.get("/jobs", headers={"Origin": "http://localhost:5173"}).headers[
        "access-control-allow-origin"] == "http://localhost:5173"
    assert "Python SQL" in main.extract_text_from_pdf(resume_pdf())["text"]
    assert client.post("/upload-resume", files={"file": ("bad.pdf", b"")}).status_code == 400
    monkeypatch.setenv("GROQ_API_KEY", "")
    assert client.post("/upload-resume", files={"file": ("test.pdf", resume_pdf())}).status_code == 502


@pytest.mark.skipif(os.getenv("CAREERLENS_TEST_MODEL") != "1", reason="Requires local MiniLM weights")
def test_cached_minilm_ranking(local_api, monkeypatch):
    from backend.models import Job

    main, rec, client = local_api
    with Session(main.engine) as db:
        for title in ("Python SQL backend developer", "Python REST API developer"):
            db.add(Job(company_name="Demo", job_title=title, description=title,
                       application_url="https://example.org/apply"))
        db.commit()
    listings = client.get("/jobs").json()
    assert len(listings) == 2
    assert all("Python" in job["skills"] and job["deadline"] is None for job in listings)
    monkeypatch.setattr(main, "extract_skills", lambda text: ["Python", "SQL"])
    model = rec.get_model()
    assert model is rec.get_model()
    vector = model.encode("Python SQL", normalize_embeddings=True)
    assert vector.shape == (384,) and np.isclose(vector @ vector, 1)
    files = {"file": ("test.pdf", resume_pdf())}
    rows = client.post("/upload-resume", files=files).json()["recommended_jobs"]
    assert len(rows) == 2 and rows[0]["similarity_score"] >= rows[1]["similarity_score"]
    for row in rows:
        expected = .75 * row["semantic_score"] + .25 * row["skill_overlap_score"]
        assert np.isclose(row["similarity_score"], expected)
    with np.load(rec.CACHE_PATH) as cache:
        assert cache["embeddings"].shape == (2, 384)
        assert np.allclose(np.linalg.norm(cache["embeddings"], axis=1), 1)
    stamp = rec.CACHE_PATH.stat().st_mtime_ns
    assert client.post("/upload-resume", files=files).json()["recommended_jobs"] == rows
    assert rec.CACHE_PATH.stat().st_mtime_ns == stamp
