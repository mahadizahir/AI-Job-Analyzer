from pathlib import Path

from dotenv import dotenv_values
from sqlalchemy import create_engine, event, inspect
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import make_url

if __package__:
    from .settings import setting
else:
    from settings import setting

BASE_DIR = Path(__file__).resolve().parent
SQLITE_URL = f"sqlite:///{BASE_DIR / 'jobs.db'}"


def neon_engine(*, direct=False):
    key = "DATABASE_URL_UNPOOLED" if direct else "DATABASE_URL"
    raw = setting(key) or dotenv_values(BASE_DIR.parent / ".env.local", interpolate=False).get(key)
    if not raw:
        raise RuntimeError(f"Neon configuration is missing {key}")
    url = make_url(raw)
    if url.get_backend_name() not in ("postgresql", "postgres"):
        raise ValueError("Expected a PostgreSQL connection")
    url = url.set(drivername="postgresql+psycopg")
    if url.query.get("sslmode") not in ("require", "verify-ca", "verify-full"):
        url = url.update_query_dict({"sslmode": "require"})
    return create_engine(
        url,
        pool_pre_ping=True,
        hide_parameters=True,
        connect_args={"prepare_threshold": None, "connect_timeout": 15},
    )


def configured_engine():
    provider = setting("CAREERLENS_DB", "sqlite").strip().lower()
    if provider == "neon":
        return neon_engine()
    if provider != "sqlite":
        raise ValueError("CAREERLENS_DB must be sqlite or neon")
    local = create_engine(SQLITE_URL)

    @event.listens_for(local, "connect")
    def enable_sqlite_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    return local


def upsert(session, table):
    insert = pg_insert if session.get_bind().dialect.name == "postgresql" else sqlite_insert
    return insert(table)


def initialize_empty_database(bind, metadata):
    """Bootstrap a fresh installation. Never migrate an existing catalog on startup."""
    if not inspect(bind).get_table_names():
        metadata.create_all(bind)


engine = configured_engine()
