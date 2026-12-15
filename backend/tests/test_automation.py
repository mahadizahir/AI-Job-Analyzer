from unittest.mock import Mock

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from backend import fetch_more_jobs as source
from backend.automation import run
from backend.models import AutomationExecution, Base, Job


@pytest.fixture
def database(tmp_path, monkeypatch):
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "")
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN_2", "")
    engine = create_engine(f"sqlite:///{tmp_path / 'test.db'}")
    Base.metadata.create_all(engine)
    monkeypatch.setattr(source, "engine", engine)
    monkeypatch.setattr(source, "SEARCH_TITLES", ["software"])
    monkeypatch.setenv("HEADCOUNTLABS_API_KEY", "test")
    monkeypatch.setattr(source.time, "sleep", lambda _: None)
    monkeypatch.setattr(source.requests.Session, "get", Mock(side_effect=AssertionError))
    yield engine
    engine.dispose()


def page(records, cursor=None):
    response = Mock(status_code=200)
    response.json.return_value = {"data": records, "next_cursor": cursor}
    return response


def test_legacy_catalog_without_progress_table(tmp_path, monkeypatch):
    from sqlalchemy import inspect
    from backend.models import JobFetchProgress

    legacy = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    Base.metadata.create_all(legacy, tables=[
        t for t in Base.metadata.sorted_tables if t is not JobFetchProgress.__table__
    ])
    monkeypatch.setattr(source, "engine", legacy)
    monkeypatch.setattr(source, "SEARCH_TITLES", ["software"])
    monkeypatch.setenv("HEADCOUNTLABS_API_KEY", "test")
    monkeypatch.setattr(source.requests.Session, "get", Mock(return_value=page([])))
    try:
        result = source.fetch_more_jobs()
        assert result["status"] == "SUCCESS"
        assert result["summary"]["cursor_persistence"] is False
        assert not inspect(legacy).has_table("job_fetch_progress")
    finally:
        legacy.dispose()


def test_quality_missing_fields_and_bad_secondary_url(client, database):
    from backend.models import Posting

    with Session(database) as db:
        db.add(Job(company_name=" ", job_title="", description="",
                   postings=[Posting(application_url="https://example.org", posting_url="bad")]))
        db.commit()
    result = client.get("/automation/quality").json()
    assert result["missing"] == 1
    assert set(result["records"][0]["errors"]) == {
        "Missing title", "Missing company", "Missing description", "Invalid application URL"
    }


def test_retention(database, tmp_path):
    import sqlite3
    from datetime import datetime, timedelta
    from backend.models import Posting

    today = datetime.now(source.MALAYSIA_TIME).date()
    old = (today - timedelta(days=30)).isoformat()
    recent = (today - timedelta(days=29)).isoformat()
    assert not source.old_posting(old + "T16:00:00Z", None, today - timedelta(days=30))
    with database.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE job_applications(job_id INTEGER REFERENCES jobs(id))")
        conn.exec_driver_sql("INSERT INTO job_applications VALUES (5)")
    with Session(database) as db:
        for i, dates in enumerate([[old], [None], [old, recent], [old, None], [old], []], 1):
            db.add(Job(id=i, job_title=str(i), company_name="Test", description="Test",
                       postings=[Posting(source_posted_at=d, first_seen_at=old if i == 2 else None)
                                 for d in dates]))
        db.commit()
    incoming = dict(title="Software Engineer", employer_name="Test",
                    currentness="current", description="Develop Python software",
                    postings=[dict(posting_id="old", source_posted_at=old, application_url="https://example.org")])
    source.requests.Session.get.side_effect = [page([incoming]), page([incoming])]
    result = source.fetch_more_jobs()
    assert result["summary"]["deleted_old_jobs"] == 2
    assert result["summary"]["skipped_old_jobs"] == 1
    assert source.fetch_more_jobs()["summary"]["deleted_old_jobs"] == 0
    with Session(database) as db:
        assert set(db.scalars(select(Job.id))) == {3, 4, 5, 6}
    backup = sqlite3.connect(tmp_path / "test.before-retention.db")
    assert backup.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == 6
    backup.close()


def test_ingest(database):
    job = dict(
        title="Software Engineer",
        employer_name="Example",
        description="Develop Python software",
        currentness="current",
    )
    source.requests.Session.get.side_effect = [
        Mock(status_code=429, headers={"Retry-After": "1"}),
        page([job, {}], "next"),
        page([job]),
        page([job]),
    ]
    first = source.fetch_more_jobs()
    assert first["status"] == "SUCCESS", first
    assert (first["processed"], first["inserted"], first["duplicates"], first["invalid"]) == (
        3,
        1,
        1,
        1,
    )
    second = source.fetch_more_jobs()
    assert second["inserted"] == second["invalid"] == 0
    with Session(database) as db:
        assert len(db.scalars(select(Job)).all()) == 1
        assert len(db.scalars(select(AutomationExecution)).all()) == 2


def test_discovery_budget(database, monkeypatch, titles=tuple(source.SEARCH_TITLES)):
    assert len(titles) == len(set(map(str.casefold, titles))) == 50
    assert source.MAX_RECORDS_SCANNED == 2500
    monkeypatch.setattr(source, "SEARCH_TITLES", [*titles, "over budget"])
    request = source.requests.Session.get
    request.side_effect = lambda *args, **kwargs: page(
        [{}] * kwargs["params"]["limit"], "next" if "cursor" not in kwargs["params"] else None
    )
    result = source.fetch_more_jobs()
    assert result["processed"] == 2500
    assert [call.kwargs["params"]["title"] for call in request.call_args_list] == [
        title for title in titles for _ in range(2)
    ]


def test_resume_each_keyword_and_restart(database, monkeypatch):
    from backend.models import JobFetchProgress

    monkeypatch.setattr(source, "SEARCH_TITLES", ["software", "data"])
    request = source.requests.Session.get
    request.side_effect = [
        page([{}], "s2"), page([{}], "s3"), page([{}], "d2"), page([{}], "d3"),
        page([{}], "s2"), page([{}]), page([{}], "d2"), page([{}], "d4"),
        page([{}], "s2"), page([{}]), page([{}], "d2"), page([]),
    ]
    runs = [source.fetch_more_jobs() for _ in range(3)]
    assert [r["summary"]["resumed_pages"] for r in runs] == [0, 2, 1]
    assert [call.kwargs["params"].get("cursor") for call in request.call_args_list] == [
        None, "s2", None, "d2", None, "s3", None, "d3", None, "s2", None, "d4",
    ]
    with Session(database) as db:
        assert db.get(JobFetchProgress, "data").last_page == 4
        assert db.get(JobFetchProgress, "software").next_cursor is None


def test_cursor_recovery(database):
    request = source.requests.Session.get
    request.side_effect = [
        page([{}], "p2"), page([{}], "old"),
        page([{}], "new"), Mock(status_code=400),
        page([{}], "fresh"), page([{}], "p3"),
        page([{}], "fresh"), *[Mock(status_code=503)] * 3,
        page([{}], "fresh"), page([]),
    ]
    runs = [source.fetch_more_jobs() for _ in range(5)]
    assert runs[1]["summary"]["cursor_resets"] == 1
    assert request.call_args_list[5].kwargs["params"]["cursor"] == "new"
    assert request.call_args.kwargs["params"]["cursor"] == "p3"


def test_changed_snapshot(database):
    first = page([{}], "new")
    first.json.return_value["snapshot_watermark"] = "later"
    request = source.requests.Session.get
    request.side_effect = [page([{}], "p2"), page([{}], "old"), first, page([])]
    source.fetch_more_jobs()
    assert source.fetch_more_jobs()["summary"]["cursor_resets"] == 1
    assert request.call_args.kwargs["params"]["cursor"] == "new"


def test_failure(database):
    source.requests.Session.get.side_effect = [Mock(status_code=503)] * 3
    result = run(database, source.collect, "daily")
    assert result["status"] == "FAILED" and result["failed_requests"] == 1
    assert run(database, source.collect, "daily") == result
    assert source.requests.Session.get.call_count == 3


@pytest.fixture
def client(database, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from backend import automation_api

    monkeypatch.setattr(automation_api, "engine", database)
    monkeypatch.setenv("AUTOMATION_API_KEY", "test")
    app = FastAPI()
    app.include_router(automation_api.router)
    with TestClient(app) as http:
        assert http.post("/automation/ingest").status_code == 401
        http.headers["X-Automation-Key"] = "test"
        yield http


def test_local_ui_access(client, monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setenv("AUTOMATION_API_KEY", "")
    url = "http://127.0.0.1:8010/automation/status"
    headers = {"Origin": "http://127.0.0.1:5174"}
    monkeypatch.setenv("CAREERLENS_LOCAL_UI", "0")
    with TestClient(client.app, client=("127.0.0.1", 12345)) as local:
        assert local.get(url, headers=headers).status_code == 401
        monkeypatch.setenv("CAREERLENS_LOCAL_UI", "1")
        assert local.get(url, headers=headers).status_code == 200
        assert local.get("http://localhost:8000/automation/status",
                         headers={"Origin": "http://localhost:5173"}).status_code == 200
        assert local.get(url, headers={**headers, "X-Forwarded-For": "192.0.2.1"}).status_code == 401
        assert local.get(url).status_code == 401
        assert local.get(url, headers={"Origin": "https://example.org"}).status_code == 401
        assert local.get(url, headers={**headers, "Host": "example.org"}).status_code == 401
    with TestClient(client.app, client=("192.0.2.1", 12345)) as remote:
        assert remote.get(url, headers=headers).status_code == 401


def test_api(client):
    source.requests.Session.get.side_effect = [page([])]
    assert client.get("/automation/status").json() is None
    result = client.post("/automation/ingest").json()
    assert result["status"] == "SUCCESS"
    assert client.get("/automation/executions/1").json() == result
    assert client.get("/automation/status").json() == result
    stats = client.get("/automation/stats").json()
    assert stats["successful"] == stats["ingestions"] == 1
    assert stats["imported"] == 0
    assert client.get("/automation/executions/2").status_code == 404
    assert client.get("/automation/executions?limit=0").status_code == 422


def test_quality(client, database):
    from backend.models import Posting

    with Session(database) as db:
        db.add_all(
            [
                Job(
                    company_name="A",
                    job_title="Dev",
                    description="ok",
                    application_url="https://example.org",
                ),
                Job(
                    company_name="a",
                    job_title=" DEV ",
                    description=" ",
                    application_url="javascript:x",
                    postings=[
                        Posting(
                            source_posted_at="invalid",
                            posting_status="no_longer_listed",
                            latest_check_result="available",
                        )
                    ],
                ),
            ]
        )
        db.commit()
    report = client.get("/automation/quality").json()
    assert report["percentage"] == 50
    assert report["duplicates"] == report["expired"] == report["missing"] == 1
    assert len(report["records"][0]["errors"]) == 3
    assert report["records"][0]["warnings"]
    assert client.get("/automation/quality").json()["total"] == 2


def test_notifications(database, monkeypatch, caplog):
    from backend import notifications

    monkeypatch.setenv("TELEGRAM_CHAT_ID", "test")
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "secret-token")
    send = Mock(side_effect=TimeoutError("secret-token"))
    monkeypatch.setattr(notifications.requests, "post", send)
    job = dict(
        title="Software Engineer",
        employer_name="Example",
        description="Develop Python software",
        currentness="current",
    )
    source.requests.Session.get.side_effect = [page([job]), page([job]), Mock(status_code=401)]
    assert run(database, source.collect, "daily-1")["status"] == "SUCCESS"
    run(database, source.collect, "daily-1")
    source.fetch_more_jobs()
    source.fetch_more_jobs()
    messages = [call.kwargs["json"]["text"] for call in send.call_args_list]
    assert len(messages) == 3
    assert "Daily" in messages[0] and "Quality warning" in messages[0]
    assert "Software Engineer" in messages[0] and "Software Engineer" not in messages[1]
    assert "FAILED" in messages[2]
    assert "secret-token" not in caplog.text


def test_second_telegram_destination(database, monkeypatch):
    from backend import notifications

    for suffix in ("", "_2"):
        monkeypatch.setenv("TELEGRAM_BOT_TOKEN" + suffix, "token" + suffix)
        monkeypatch.setenv("TELEGRAM_CHAT_ID" + suffix, "chat" + suffix)
    send = Mock(side_effect=[TimeoutError(), Mock()])
    monkeypatch.setattr(notifications.requests, "post", send)
    result = dict(workflow="Test", id=1, status="SUCCESS", processed=0, inserted=0,
                  updated=0, duplicates=0, invalid=0, error=None)
    notifications.notify(database, result, [], False)
    first, second = send.call_args_list
    assert first.kwargs["json"]["chat_id"] == "chat"
    assert second.kwargs["json"]["chat_id"] == "chat_2"
    assert "/bottoken_2/" in second.args[0]
    assert first.kwargs["json"]["text"] == second.kwargs["json"]["text"]
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "")
    assert notifications.telegram_settings() == [("token_2", "chat_2")]


def test_tracker_is_browser_only(client):
    assert "job_applications" not in Base.metadata.tables
    assert client.get("/automation/applications").status_code == 404
    assert client.put("/automation/bookmarks/1").status_code == 404


def test_partial_and_lock(database):
    from backend.automation import Busy

    source.requests.Session.get.side_effect = [page([{}], "next"), Mock(status_code=400)]
    assert source.fetch_more_jobs()["status"] == "PARTIAL_SUCCESS"
    with Session(database) as db:
        db.add(AutomationExecution(active="ingestion", started="test", status="RUNNING"))
        db.commit()
    with pytest.raises(Busy):
        source.fetch_more_jobs()


def test_enrichment_and_deadline(database):
    from backend.quality import audit

    job = dict(
        title="Software Engineer",
        employer_name="Example",
        description="Develop Python software. Apply by 2020-01-01",
        currentness="current",
    )
    richer = dict(job, postings=[dict(posting_id="abc", application_url="https://example.org")])
    source.requests.Session.get.side_effect = [page([job]), page([richer, richer])]
    assert source.fetch_more_jobs()["inserted"] == 1
    assert source.fetch_more_jobs()["updated"] == 1
    with Session(database) as db:
        result = audit(db)
        assert result["expired"] == 1
        assert len(result["records"][0]["postings"]) == 1


def test_main_routes(database, monkeypatch):
    from fastapi.testclient import TestClient
    from backend import database as config, automation_api

    monkeypatch.setattr(config, "engine", database)
    monkeypatch.setattr(automation_api, "engine", database)
    monkeypatch.setenv("AUTOMATION_API_KEY", "test")
    from backend import main

    monkeypatch.setattr(main, "engine", database)
    with TestClient(main.app) as http:
        assert http.get("/jobs").json() == []
        assert http.get("/automation/stats").status_code == 401
        assert "/upload-resume" in http.get("/openapi.json").json()["paths"]


def test_application_options():
    from backend.availability import application_options, is_recommendable
    from backend.models import Posting

    url = "https://example.org/apply"
    job = Job(description="Python", application_url="javascript:invalid")
    assert not is_recommendable(job)
    job.application_url = url
    assert is_recommendable(job)
    job.postings = [Posting(application_url=url, posting_status="closed"),
                    Posting(posting_status="listed")]
    assert not is_recommendable(job)
    first = Posting(application_url="bad", posting_url=url)
    best = Posting(application_url=url, posting_status="listed")
    job.postings.extend([first, best])
    assert application_options(job) == (url, [best])
    best.latest_check_result = "broken"
    assert application_options(job) == (url, [first])


def test_link_recovery_and_fresh_skip(database):
    from backend.models import Posting, HeadcountPostingJob
    from backend.availability import is_recommendable

    with Session(database) as db:
        db.add(Job(company_name="X", job_title="a", description="Python",
                   postings=[Posting(api_posting_id="a", posting_status="listed")]))
        db.flush()
        db.add(HeadcountPostingJob(api_posting_id="a", provider_job_id="a"))
        db.commit()
    request = source.requests.Session.get
    request.side_effect = [page({"job_id": "a", "postings": [{
        "posting_id": "a", "posting_status": "listed", "application_url": "https://example.org/apply"
    }]})]
    for _ in range(2):
        source.verify_saved_jobs({}, set())
    assert request.call_count == 1
    with Session(database) as db:
        assert is_recommendable(db.scalar(select(Job)))


def test_verification_rotation(database, monkeypatch):
    from backend.models import Posting, HeadcountPostingJob
    from backend.availability import is_visible_job, verification
    from backend.quality import audit

    with Session(database) as db:
        for key in ["a", "b", "c"]:
            db.add(
                Job(
                    company_name="X",
                    job_title=key,
                    description="Python",
                    postings=[Posting(api_posting_id=key, posting_status="listed")],
                )
            )
            db.flush()
            db.add(HeadcountPostingJob(api_posting_id=key, provider_job_id=key))
        db.commit()
    monkeypatch.setattr(source, "MAX_JOB_RECHECKS", 1)
    detail = page({"job_id": "a", "postings": [{"posting_id": "a", "posting_status": "listed"}]})
    request = source.requests.Session.get
    request.side_effect = [detail, Mock(status_code=410), Mock(status_code=429)]
    results = [source.fetch_more_jobs(verify_only=True) for _ in range(3)]
    assert [call.args[0].split("/")[-1] for call in request.call_args_list] == ["a", "b", "c"]
    assert results[0]["workflow"] == "Availability verification"
    assert results[1]["summary"]["availability"]["retired_postings"] == 1
    assert results[2]["summary"]["recheck_stop_http"] == 429
    assert results[2]["status"] == "FAILED"
    with Session(database) as db:
        first, second, third = db.scalars(select(Job).order_by(Job.id)).all()
        assert not verification(first)["stale"]
        assert not is_visible_job(second)
        assert is_visible_job(third) and verification(third)["last_verified_at"] is None
        assert audit(db)["expired"] == audit(db)["stale"] == 1


def test_stale_and_partial_closure():
    from datetime import datetime, timezone
    from backend.models import Posting
    from backend.availability import is_visible_job, verification

    job = Job(
        description="Python",
        postings=[
            Posting(posting_status="closed"),
            Posting(
                posting_status="listed",
                latest_check_result="available",
                latest_checked_at="2020-01-01T00:00:00Z",
            ),
        ],
    )
    assert is_visible_job(job)
    assert verification(job, datetime(2025, 1, 1, tzinfo=timezone.utc))["stale"]
    job.postings[1].latest_check_result = "expired"
    assert not is_visible_job(job)
    assert not is_visible_job(Job(description="Apply by 2001-01-01"))


def test_verify_endpoint(client):
    result = client.post("/automation/verify").json()
    assert result["workflow"] == "Availability verification"
    assert result["summary"]["availability"]["attempted"] == 0
    source.requests.Session.get.assert_not_called()


def test_headcount_key_reload(database, tmp_path, monkeypatch):
    from backend import settings

    env = tmp_path / ".env"
    monkeypatch.setattr(settings, "ENV_PATH", env)
    monkeypatch.delenv("HEADCOUNTLABS_API_KEY")
    env.write_text("HEADCOUNTLABS_API_KEY=\n")
    assert source.fetch_more_jobs()["status"] == "FAILED"
    source.requests.Session.get.assert_not_called()
    env.write_text("HEADCOUNTLABS_API_KEY=sample-test-key\n")
    source.requests.Session.get.side_effect = [page([])]
    assert source.fetch_more_jobs()["status"] == "SUCCESS"
    assert source.headcount_key() == "sample-test-key"
    assert source.fetch_more_jobs(verify_only=True)["status"] == "SUCCESS"


def test_unicode_ingestion_on_windows_pipe(database, monkeypatch):
    import io
    import sys

    job = dict(title="Software Engineer \u4e2d\u6587", employer_name="Example",
               description="Develop Python software", currentness="current")
    source.requests.Session.get.side_effect = [page([job])]
    pipe = io.TextIOWrapper(io.BytesIO(), encoding="cp1252", write_through=True)
    with monkeypatch.context() as patch:
        patch.setattr(sys, "stdout", pipe)
        result = source.fetch_more_jobs()
    assert result["status"] == "SUCCESS"
    assert result["summary"]["availability"]["attempted"] == 0
    with Session(database) as db:
        assert db.scalar(select(Job.job_title)) == job["title"]
