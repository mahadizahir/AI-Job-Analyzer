import re
from datetime import date, datetime, timedelta, timezone

APPLICATION_DEADLINE_PATTERN = re.compile(
    r"\b(?:apply\s+(?:before|by)|application\s+(?:deadline|closing date)|"
    r"closing date(?:\s+for applications)?)"
    r"\s*(?::|-|\bis\b)?\s*\*{0,2}"
    r"(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/-]\d{1,2}[/-]\d{4}|"
    r"\d{1,2}\s+[a-z]+\s+\d{4}|[a-z]+\s+\d{1,2},?\s+\d{4})\b",
    re.IGNORECASE,
)
APPLICATION_DATE_FORMATS = (
    "%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y", "%d-%m-%Y", "%m-%d-%Y",
    "%d %B %Y", "%d %b %Y", "%B %d %Y", "%b %d %Y",
)
MALAYSIA_TIME = timezone(timedelta(hours=8))


def get_application_deadline(description: str | None) -> date | None:
    candidates = []
    for raw_date in APPLICATION_DEADLINE_PATTERN.findall(description or ""):
        normalized = " ".join(raw_date.replace(",", "").split())
        for date_format in APPLICATION_DATE_FORMATS:
            try:
                candidates.append(datetime.strptime(normalized, date_format).date())
            except ValueError:
                continue

    # An ambiguous numeric date may be month-first or day-first.
    # Keep the listing visible through the latest plausible deadline.
    return max(candidates, default=None)
