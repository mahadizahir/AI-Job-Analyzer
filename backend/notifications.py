import logging

import requests
from sqlalchemy.orm import Session


if __package__:
    from .settings import telegram_settings
else:
    from settings import telegram_settings


def notify(engine, result, ids, daily):
    destinations = telegram_settings()
    if not destinations:
        return
    try:
        if __package__:
            from .quality import audit
        else:
            from quality import audit
        heading = "Daily automation summary" if daily else result["workflow"]
        lines = [
            f"CareerLens • {heading} #{result['id']} • {result['status']}",
            "{processed} received, {inserted} new, {updated} updated, "
            "{duplicates} duplicates, {invalid} rejected".format(**result),
        ]
        if result["error"]:
            lines.append(result["error"])
        with Session(engine) as db:
            report = audit(db)
        if report["invalid"] or report["categories"] or result["invalid"]:
            lines.append(
                f"Quality warning: {report['invalid']} invalid stored jobs, {report['stale']} need verification. "
                "Review Data Quality and execution details."
            )
        new = set(ids)
        for row in report["records"]:
            if row["id"] in new and not row["expired"] and not row["duplicate"]:
                lines.append(f"{row['title']} at {row['company']} (#{row['id']})")
                if not row["errors"] and row["url"]:
                    lines.append(row["url"])
        message = "\n".join(lines)[:4000]
    except Exception as exc:
        logging.getLogger(__name__).warning("Telegram summary failed (%s)", type(exc).__name__)
        return
    for token, chat in destinations:
        _send(token, chat, message)


def _send(token, chat, message):
    try:
        response = requests.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={
                "chat_id": chat,
                "text": message,
                "disable_web_page_preview": True,
            },
            timeout=8,
            allow_redirects=False,
        )
        response.raise_for_status()
        if not response.json().get("ok"):
            raise ValueError
    except Exception as exc:
        # Request exceptions may include the bot token in their URL.
        logging.getLogger(__name__).warning("Telegram delivery failed (%s)", type(exc).__name__)
