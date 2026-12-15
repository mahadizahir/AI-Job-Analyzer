"""Never select a developer's Neon project during offline test collection."""
import os

import pytest

os.environ["CAREERLENS_DB"] = "sqlite"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TELEGRAM_BOT_TOKEN"] = ""
os.environ["TELEGRAM_BOT_TOKEN_2"] = ""


@pytest.fixture(autouse=True)
def isolate_settings(tmp_path, monkeypatch):
    from backend import settings

    monkeypatch.setattr(settings, "ENV_PATH", tmp_path / ".env")
