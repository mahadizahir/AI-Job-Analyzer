from sqlalchemy import ForeignKey, Integer, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class Job(Base):
    __tablename__ = "jobs"

    id: Mapped[int] = mapped_column(
        Integer, primary_key=True
    )

    company_name: Mapped[str] = mapped_column(String(200))

    job_title: Mapped[str] = mapped_column(Text)

    description: Mapped[str] = mapped_column(Text)

    work_description: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )

    location: Mapped[str | None] = mapped_column(
        String(300), nullable=True
    )

    application_url: Mapped[str | None] = mapped_column(
        String(1000), nullable=True
    )

    date_verified: Mapped[str | None] = mapped_column(
        String(10), nullable=True
    )

    postings: Mapped[list["Posting"]] = relationship(
        back_populates="job",
        cascade="all, delete-orphan"
    )


class Posting(Base):
    __tablename__ = "postings"

    id: Mapped[int] = mapped_column(
        Integer, primary_key=True
    )

    job_id: Mapped[int] = mapped_column(
        Integer, ForeignKey("jobs.id"), nullable=False
    )

    api_posting_id: Mapped[str | None] = mapped_column(
        String(100), unique=True, nullable=True
    )

    source_posting_id: Mapped[str | None] = mapped_column(
        String(100), nullable=True
    )

    posting_source: Mapped[str | None] = mapped_column(
        String(100), nullable=True
    )

    posting_url: Mapped[str | None] = mapped_column(
        String(1000), nullable=True
    )

    application_url: Mapped[str | None] = mapped_column(
        String(1000), nullable=True
    )

    location: Mapped[str | None] = mapped_column(
        String(300), nullable=True
    )

    posting_status: Mapped[str | None] = mapped_column(
        String(50), nullable=True
    )

    latest_check_result: Mapped[str | None] = mapped_column(
        String(50), nullable=True
    )

    latest_checked_at: Mapped[str | None] = mapped_column(
        String(30), nullable=True
    )

    source_posted_at: Mapped[str | None] = mapped_column(
        String(30), nullable=True
    )

    first_seen_at: Mapped[str | None] = mapped_column(
        String(30), nullable=True
    )

    last_completed_fetch_at: Mapped[str | None] = mapped_column(
        String(30), nullable=True
    )

    job: Mapped["Job"] = relationship(
        back_populates="postings"
    )


    verification: Mapped["PostingVerification | None"] = relationship(
        lazy="selectin", cascade="all, delete-orphan"
    )


class PostingVerification(Base):
    __tablename__ = "posting_verifications"

    posting_id: Mapped[int] = mapped_column(ForeignKey("postings.id", ondelete="CASCADE"), primary_key=True)
    confirmed_at: Mapped[str]


class HeadcountPostingJob(Base):
    __tablename__ = "headcount_posting_jobs"

    api_posting_id: Mapped[str] = mapped_column(
        ForeignKey("postings.api_posting_id", ondelete="CASCADE"), primary_key=True
    )
    provider_job_id: Mapped[str] = mapped_column(String(36), nullable=False)



class HeadcountJobRecheck(Base):
    __tablename__ = "headcount_job_rechecks"

    provider_job_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    last_attempted_at: Mapped[str] = mapped_column(String(32), nullable=False)


class AutomationExecution(Base):
    __tablename__ = "automation_executions"

    id: Mapped[int] = mapped_column(primary_key=True)
    workflow: Mapped[str] = mapped_column(default="Job ingestion")
    request_key: Mapped[str | None] = mapped_column(unique=True)
    active: Mapped[str | None] = mapped_column(unique=True)
    status: Mapped[str] = mapped_column(index=True)
    started: Mapped[str]
    completed: Mapped[str | None]
    duration: Mapped[float | None]
    processed: Mapped[int] = mapped_column(default=0)
    inserted: Mapped[int] = mapped_column(default=0)
    updated: Mapped[int] = mapped_column(default=0)
    duplicates: Mapped[int] = mapped_column(default=0)
    invalid: Mapped[int] = mapped_column(default=0)
    failed_requests: Mapped[int] = mapped_column(default=0)
    error: Mapped[str | None]
    summary: Mapped[str] = mapped_column(Text, default="{}")


class JobFetchProgress(Base):
    __tablename__ = "job_fetch_progress"

    keyword: Mapped[str] = mapped_column(primary_key=True)
    filters: Mapped[str] = mapped_column(Text)
    snapshot: Mapped[str | None]
    next_cursor: Mapped[str | None] = mapped_column(Text)
    last_page: Mapped[int]
    updated_at: Mapped[str]
