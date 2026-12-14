"""Copy a stopped CareerLens SQLite installation into an empty Neon database."""

from sqlalchemy import create_engine, inspect, select, text

from .database import BASE_DIR, neon_engine
from .models import Base


def copy_records(source, target):
    tables = Base.metadata.sorted_tables
    if inspect(target).get_table_names(schema="public"):
        raise RuntimeError("Refusing to copy into a nonempty public schema")
    names = set(inspect(source).get_table_names())
    expected = {table.name for table in tables}
    if names not in (expected, expected - {"job_fetch_progress"}):
        raise RuntimeError("Unexpected SQLite tables")
    if source.exec_driver_sql("PRAGMA foreign_key_check").first():
        raise RuntimeError("SQLite has foreign key violations")
    if source.exec_driver_sql(
        "SELECT 1 FROM automation_executions WHERE active IS NOT NULL"
    ).first():
        raise RuntimeError("Ingestion is running")
    Base.metadata.create_all(target, checkfirst=False)
    for table in tables:
        if table.name not in names:
            continue
        if set(c["name"] for c in inspect(source).get_columns(table.name)) != set(
            table.columns.keys()
        ):
            raise RuntimeError(f"Unexpected columns in {table.name}")
        query = select(table).order_by(*table.primary_key.columns)
        rows = [dict(r) for r in source.execute(query).mappings()]
        if rows:
            for start in range(0, len(rows), 250):
                target.execute(table.insert(), rows[start : start + 250])
            key = table.autoincrement_column
            if key is not None:
                target.execute(
                    text("SELECT setval(pg_get_serial_sequence(:tbl, :col), :last, true)"),
                    dict(tbl=table.name, col=key.name, last=max(r[key.name] for r in rows)),
                )
        if rows != [dict(r) for r in target.execute(query).mappings()]:
            raise RuntimeError(f"Verification failed for {table.name}")
        print(f"{table.name}: {len(rows)} rows verified")


if __name__ == "__main__":
    source_db = create_engine(
        f"sqlite:///file:{(BASE_DIR / 'jobs.db').as_posix()}?mode=ro&uri=true"
    )
    with source_db.connect() as source, neon_engine(direct=True).begin() as target:
        source.exec_driver_sql("BEGIN")
        copy_records(source, target)
    print("Migration committed")
