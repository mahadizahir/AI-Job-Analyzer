import re
from io import BytesIO
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from openai import OpenAIError
from pydantic import BaseModel, Field, TypeAdapter
from pypdf import PdfReader
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from backend.automation_api import router
from backend.availability import verification, application_options, is_recommendable
from backend.database import engine, initialize_empty_database
from backend.deadlines import get_application_deadline
from backend.groq_service import extract_skills
from backend.explanation_service import answer_match_question, generate_match_explanation
from backend.models import Base, Job
from backend.recommender import (
    CANDIDATE_EXPERIENCE,
    RESUME_WORK_TERMS,
    analyze_skill_gap,
    extract_job_skills,
    recommend_jobs,
    serialize_postings,
)


initialize_empty_database(engine, Base.metadata)

app = FastAPI(title="AI Job Analyzer & Recommendation API")

app.include_router(router)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:5174",
        "http://127.0.0.1:5174",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ExplainMatchRequest(BaseModel):
    detected_skills: list[str]
    job_title: str
    company_name: str
    description: str = ""
    matched_skills: list[str] = []


class MatchChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=4000)


class CareerChatRequest(BaseModel):
    question: str = Field(min_length=1, max_length=600)
    history: list[MatchChatMessage] = Field(default_factory=list, max_length=6)


CHAT_HISTORY = TypeAdapter(list[MatchChatMessage])


def extract_text_from_pdf(file_bytes: bytes) -> dict:
    reader = PdfReader(BytesIO(file_bytes))
    pages_text = []

    for page in reader.pages:
        content = page.extract_text() or ""
        if content.strip():
            pages_text.append(content.strip())

    return {
        "text": "\n\n".join(pages_text),
        "total_pages": len(reader.pages),
    }


def build_match_explanation(
    detected_skills: list[str],
    job_title: str,
    company_name: str,
    matched_skills: list[str],
) -> str:
    if matched_skills:
        skills_str = ", ".join(matched_skills)
        return (
            f"Candidate's {skills_str} skills directly align with the technical "
            f"requirements for {job_title} at {company_name}."
        )

    if detected_skills:
        top_skills = ", ".join(detected_skills[:5])
        return (
            f"Matched primarily on overall role context and transferable background "
            f"({top_skills}) for {job_title} at {company_name}."
        )

    return f"Matched based on overall role alignment for {job_title} at {company_name}."


@app.get("/")
def root():
    return {"message": "AI Job Analyzer API is running"}


@app.get("/jobs")
def get_jobs():
    with Session(engine) as session:
        jobs = session.scalars(
            select(Job)
            .options(selectinload(Job.postings))
            .order_by(Job.id.desc())
        ).all()

        results = []
        for job in jobs:
            if not is_recommendable(job):
                continue

            fallback_url, options = application_options(job)
            serialized_postings = serialize_postings(options)
            primary_posting = (
                serialized_postings[0] if serialized_postings else None
            )

            fallback_location = (
                primary_posting["location"] if primary_posting else None
            )
            fallback_date = (
                primary_posting["latest_checked_at"][:10]
                if (
                    primary_posting
                    and primary_posting["latest_checked_at"]
                )
                else None
            )

            results.append({
                "id": job.id,
                "company_name": job.company_name,
                "job_title": job.job_title,
                **verification(job),
                "deadline": get_application_deadline(job.description),
                "skills": extract_job_skills(job.job_title, job.description),
                "description": job.description,
                "work_description": job.work_description,
                "location": job.location or fallback_location,
                "application_url": fallback_url,
                "date_verified": job.date_verified or fallback_date,
                "postings": serialized_postings,
            })

        return results


@app.post("/upload-resume")
def upload_resume(
    file: UploadFile = File(...),
    job_type: str = Form("all"),
):
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(
            status_code=400,
            detail="Only PDF files (.pdf) are supported.",
        )

    if job_type not in ("all", "internship", "entry"):
        raise HTTPException(
            status_code=400,
            detail="Invalid job_type filter. Expected 'all', 'internship', or 'entry'.",
        )

    file_bytes = file.file.read()

    if not file_bytes:
        raise HTTPException(
            status_code=400,
            detail="Uploaded PDF file is empty.",
        )

    try:
        parsed = extract_text_from_pdf(file_bytes)
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail=f"Failed to parse PDF: {exc}",
        ) from exc

    resume_text = parsed.get("text", "")
    total_pages = parsed.get("total_pages", 1)

    if not resume_text or not resume_text.strip():
        raise HTTPException(
            status_code=400,
            detail="No readable text found in the uploaded PDF.",
        )

    try:
        detected_skills = extract_skills(resume_text)
    except (OpenAIError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="Groq could not extract skills. Check the API key and usage limits.") from exc

    recommended_jobs = recommend_jobs(
        resume_text=resume_text,
        detected_skills=detected_skills,
        job_type=job_type,
    )

    return {
        "filename": file.filename,
        "total_pages": total_pages,
        "selected_job_type": job_type,
        "detected_skills": detected_skills,
        "recommended_jobs": recommended_jobs,
    }


@app.post("/explain-match")
def explain_match(payload: ExplainMatchRequest):
    explanation = build_match_explanation(
        detected_skills=payload.detected_skills,
        job_title=payload.job_title,
        company_name=payload.company_name,
        matched_skills=payload.matched_skills,
    )
    return {"explanation": explanation}

@app.post("/jobs/{job_id}/explanation")
def explain_job(
    job_id: int,
    file: UploadFile = File(...),
    detected_skills: list[str] = Form(default=[]),
):
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF resumes are supported.")

    try:
        resume_text = extract_text_from_pdf(file.file.read())["text"]
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Could not read the resume PDF.") from exc

    if not resume_text.strip():
        raise HTTPException(status_code=400, detail="No readable text found in the resume PDF.")

    with Session(engine) as session:
        job = session.get(Job, job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="This job is no longer in the catalog.")
        title = job.job_title
        description = job.description or ""

    matched_skills, _, _ = analyze_skill_gap(detected_skills, title, description)
    try:
        return generate_match_explanation(resume_text, title, description, matched_skills)
    except (OpenAIError, ValueError) as exc:
        raise HTTPException(
            status_code=502,
            detail="Could not generate an explanation. Please try again.",
        ) from exc



@app.post("/career-chat")
def career_chat(payload: CareerChatRequest):
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Enter a question.")

    try:
        return answer_match_question(
            question,
            "",
            [],
            [turn.model_dump() for turn in payload.history],
        )
    except (OpenAIError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="Chat could not answer. Please try again.") from exc


@app.post("/match-chat")
def match_chat(
    file: UploadFile = File(...),
    question: str = Form(min_length=1, max_length=600),
    job_ids: list[int] = Form(...),
    history: str = Form(default="[]", max_length=20000),
):
    question = question.strip()
    if not question or not 1 <= len(job_ids) <= 5 or any(job_id <= 0 for job_id in job_ids):
        raise HTTPException(status_code=400, detail="Enter a question and select up to five jobs.")

    try:
        turns = CHAT_HISTORY.validate_json(history)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid chat history.") from exc

    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Only PDF resumes are supported.")

    try:
        resume_text = extract_text_from_pdf(file.file.read())["text"]
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Could not read the resume PDF.") from exc

    if not resume_text.strip():
        raise HTTPException(status_code=400, detail="No readable text found in the resume PDF.")

    with Session(engine) as session:
        saved_jobs = {
            job.id: job
            for job in session.scalars(select(Job).where(Job.id.in_(job_ids)).options(selectinload(Job.postings)))
        }
        job_context = []
        for job_id in dict.fromkeys(job_ids):
            job = saved_jobs.get(job_id)
            if job is None:
                continue

            application_checks = [
                posting["latest_checked_at"]
                for posting in serialize_postings(application_options(job)[1])
                if posting["latest_check_result"] == "available"
                and posting["latest_checked_at"]
                and (posting["application_url"] or posting["posting_url"])
            ]
            description = " ".join((job.description or "").split())
            if len(description) > 6000:
                description = description[:4200] + " [...] " + description[-1800:]
            job_context.append({
                "id": job.id,
                "title": job.job_title,
                "company": job.company_name,
                "location": job.location,
                "description": description,
                "listed_in_app": is_recommendable(job),
                "last_successful_link_check": max(application_checks, default=None),
            })

    if not job_context:
        raise HTTPException(status_code=404, detail="The selected jobs are no longer in the catalog.")

    resume_lines = [
        " ".join(line.split())[:450]
        for line in resume_text.splitlines()
        if "@" not in line and not re.search(r"https?://|\b(?:phone|mobile|tel)\s*:", line, re.I)
        and (
            RESUME_WORK_TERMS.search(line)
            or CANDIDATE_EXPERIENCE.search(line)
            or extract_job_skills("", line)
        )
    ]
    try:
        return answer_match_question(
            question,
            "\n".join(dict.fromkeys(resume_lines))[:6000],
            job_context,
            [turn.model_dump() for turn in turns[-6:]],
        )
    except (OpenAIError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="Chat could not answer. Please try again.") from exc
