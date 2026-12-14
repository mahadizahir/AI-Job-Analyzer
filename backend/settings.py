import os
from pathlib import Path

from dotenv import dotenv_values

ENV_PATH = Path(__file__).resolve().with_name(".env")


def setting(name, default=""):
    # Keep process overrides, but pick up saved .env edits on the next request.
    if name in os.environ:
        return os.environ[name]
    return dotenv_values(ENV_PATH, encoding="utf-8-sig").get(name) or default


def automation_key():
    return setting("AUTOMATION_API_KEY")


def telegram_settings():
    destinations = []
    for suffix in ("", "_2"):
        token = setting("TELEGRAM_BOT_TOKEN" + suffix)
        chat = setting("TELEGRAM_CHAT_ID" + suffix)
        if token and chat and (token, chat) not in destinations:
            destinations.append((token, chat))
    return destinations


def headcount_key():
    return setting("HEADCOUNTLABS_API_KEY").strip()


def groq_settings():
    return (
        setting("GROQ_API_KEY", "").strip(),
        setting("GROQ_MODEL", "").strip() or "openai/gpt-oss-120b",
    )


def bounded_int(name, default, minimum, maximum):
    value = int(setting(name) or default)
    if not minimum <= value <= maximum:
        raise ValueError(f"{name} must be between {minimum} and {maximum}")
    return value


STALE_DAYS = bounded_int("JOB_STALE_DAYS", 14, 1, 365)
RECHECK_LIMIT = bounded_int("MAX_JOB_RECHECKS", 10, 0, 500)
