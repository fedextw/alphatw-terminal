"""Publication guards for exchange session dates (not run timestamps)."""
import re
from datetime import date


def normalize(value):
    text = re.sub(r"\D", "", str(value))
    if len(text) == 7:
        return f"{int(text[:3]) + 1911}-{text[3:5]}-{text[5:7]}"
    if len(text) == 8:
        return f"{text[:4]}-{text[4:6]}-{text[6:8]}"
    return str(value)


def market_trade_date(value):
    try:
        return date.fromisoformat(normalize(value)) if value else None
    except (ValueError, TypeError):
        return None


def check_market_publication(candidate, previous, today):
    """Preserve the last published bundle when a provider regresses or omits its date."""
    old = market_trade_date((previous.get("dataHealth") or {}).get("tradeDate") or previous.get("tradeDateRoc"))
    new = market_trade_date(candidate)
    if not new or new > today or (old and new < old):
        raise ValueError(f"market publication rejected: candidate={new} previous={old} today={today}")


