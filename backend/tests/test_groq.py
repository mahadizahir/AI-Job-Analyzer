import json

import httpx
import pytest

from backend import groq_service as groq
from backend.explanation_service import answer_match_question, generate_match_explanation


@pytest.fixture
def responses(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "test-key")
    monkeypatch.delenv("GROQ_MODEL", raising=False)
    replies = []

    def send(request):
        assert str(request.url) == "https://api.groq.com/openai/v1/chat/completions"
        assert request.headers["authorization"] == "Bearer test-key"
        body = json.loads(request.content)
        assert body["model"] == "openai/gpt-oss-120b"
        assert body["response_format"] == {"type": "json_object"}
        assert "thinking" not in body
        message = {"role": "assistant", "content": json.dumps(replies.pop(0))}
        return httpx.Response(
            200,
            request=request,
            json={"choices": [{"index": 0, "finish_reason": "stop", "message": message}]},
        )

    sdk = groq.OpenAI

    def client(**kwargs):
        return sdk(http_client=httpx.Client(transport=httpx.MockTransport(send)), **kwargs)

    monkeypatch.setattr(groq, "OpenAI", client)
    return replies


def test_groq_services(responses):
    responses.extend(
        [
            {"skills": ["Python", "python"]},
            {"work_description": "- Build APIs"},
            {
                "explanation": "You use Python.",
                "what_to_check": "Check API requirements.",
                "resume_quote": "Python",
                "job_quote": "Python",
            },
            {"answer": "Career advice", "job_ids": [2]},
            {"answer": "A match", "job_ids": [1, 2]},
        ]
    )
    assert groq.extract_skills("Python") == ["Python"]
    assert groq.generate_work_description("Dev", "Example", "Build APIs") == "- Build APIs"
    result = generate_match_explanation("Python", "Dev", "Python APIs", ["Python"])
    assert result["explanation"] == "You use Python."
    assert answer_match_question("Advice?", "", [], [])["job_ids"] == []
    assert answer_match_question("Match?", "Python", [{"id": 1}], [])["job_ids"] == [1]
    assert not responses


def test_bad_response(responses):
    responses.append({})
    with pytest.raises(ValueError, match="Invalid skills"):
        groq.extract_skills("Python")


def test_missing_key(monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "")
    with pytest.raises(ValueError, match="GROQ_API_KEY"):
        groq.extract_skills("Python")
