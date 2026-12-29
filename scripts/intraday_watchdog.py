#!/usr/bin/env python3
"""Independent Taiwan market refresh trigger. Only updates simulated market snapshots."""
import datetime as dt
import json
import re
import sys
import time
import urllib.request

BASE = "https://alphatw-terminal.vercel.app"
TW = dt.timezone(dt.timedelta(hours=8))
HOLIDAYS = {
    "2026-12-25", "2027-01-01", "2027-02-02", "2027-02-03", "2027-02-04",
    "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09",
    "2027-02-10", "2027-02-28", "2027-03-01", "2027-04-04", "2027-04-05",
    "2027-04-06", "2027-04-30", "2027-05-01", "2027-06-09", "2027-09-15",
    "2027-09-28", "2027-10-10", "2027-10-11", "2027-10-25", "2027-12-24",
    "2027-12-25", "2027-12-31",
}


def active(now):
    now = now.astimezone(TW)
    minute = now.hour * 60 + now.minute
    return now.weekday() < 5 and now.date().isoformat() not in HOLIDAYS and 9 * 60 <= minute <= 14 * 60 + 20


def request(path):
    req = urllib.request.Request(BASE + path, headers={
        "User-Agent": "AlphaTW-independent-intraday-watchdog",
        "Cache-Control": "no-cache",
    })
    with urllib.request.urlopen(req, timeout=65) as response:
        return json.load(response)


def parse_stamp(value):
    raw = str(value or "").replace("T", " ")
    match = re.match(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?", raw)
    if not match:
        return None
    stamp = match.group(0)
    try:
        fmt = "%Y-%m-%d %H:%M:%S" if len(stamp) == 19 else "%Y-%m-%d %H:%M"
        return dt.datetime.strptime(stamp, fmt).replace(tzinfo=TW)
    except ValueError:
        return None


def verify(summary, book, now):
    now = now.astimezone(TW)
    day = now.date().isoformat()
    health = (summary or {}).get("dataHealth") or {}
    reference = min(now, now.replace(hour=13, minute=35, second=0, microsecond=0))
    if health.get("intradayStatus") == "closed" and health.get("tradeDate") == day:
        market_ok = health.get("status") == "healthy"
    else:
        stamp = parse_stamp(health.get("fullMarketUpdatedAt"))
        market_ok = (
            health.get("status") == "healthy"
            and health.get("tradeDate") == day
            and stamp is not None
            and (stamp - now).total_seconds() <= 120 and (reference - stamp).total_seconds() <= 10 * 60
        )
    priced = parse_stamp((book or {}).get("pricedAt"))
    book_ok = (
        priced is not None
        and priced.date().isoformat() == day
        and (priced - now).total_seconds() <= 120 and (reference - priced).total_seconds() <= 10 * 60
    )
    if not (book or {}).get("holdings") and (book or {}).get("asOf") == day:
        book_ok = True
    return market_ok, book_ok


def run(now_fn=lambda: dt.datetime.now(TW), fetch=request, sleep=time.sleep):
    now = now_fn()
    if not active(now):
        return 0
    for attempt in range(3):
        try:
            result = fetch("/api/intraday-tick")
            summary = fetch("/api/intraday-tick?read=summary")
            book = fetch("/api/intraday-tick?read=book")
            market_ok, book_ok = verify(summary, book, now_fn())
            health = summary.get("dataHealth") or {}
            print(json.dumps({
                "time": now_fn().astimezone(TW).strftime("%Y-%m-%d %H:%M:%S"),
                "attempt": attempt + 1,
                "ok": bool(result.get("ok")) and market_ok and book_ok,
                "tradeDate": health.get("tradeDate"),
                "fullMarketUpdatedAt": health.get("fullMarketUpdatedAt"),
                "synced": health.get("intradaySyncedCount"),
                "portfolioPricedAt": book.get("pricedAt"),
                "marketOk": market_ok,
                "portfolioOk": book_ok,
            }, ensure_ascii=False), flush=True)
            if result.get("ok") and market_ok and book_ok:
                return 0
        except Exception as exc:
            print("intraday watchdog attempt " + str(attempt + 1) + " failed: " + type(exc).__name__, flush=True)
        if attempt < 2:
            sleep(31)
    return 1


if __name__ == "__main__":
    sys.exit(run())
