"""Append actual published AlphaTW picks and settle them from dated exchange reports."""
import argparse
import hashlib
import json
import math
import os
import re
import sys
import tempfile
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

TAIPEI = ZoneInfo("Asia/Taipei")
ROOT = Path(__file__).resolve().parents[1]
SNAPSHOT = ROOT / "data/market_summary.json"
JOURNAL = ROOT / "data/pick_journal.json"
LIMIT = 10
GROUPS = {
    "alphaBuy": ("綜合評分", "totalScore"),
    "hiddenGems": ("價值成長加權評分", None),
    "dividendVault": ("股息評分", "dividendScore"),
    "hotEtfs": ("成交額（億元）", "tradeValue"),
    "smartMoneyPicks": ("持股分布評分", "smartMoneyScore"),
    "ignitionPicks": ("成交量倍率", "volRatio"),
    # R2_1213：首頁「潛力股」「優質好股」兩份名單也每天凍結一份，之後才能誠實回答「這兩個名單入選後到底表現如何」。
    "potentialScreen": ("綜合評分", "totalScore"),
    "qualityScreen": ("綜合評分", "totalScore"),
}
SCREEN_GROUPS = {"potentialScreen": "potential", "qualityScreen": "quality"}   # 名單來源：market_summary.screen.<key>
SCREEN_LIMIT = 30
PERIODS = {"d5": 5, "d20": 20}
TWSE_REPORT = "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX"
TPEX_REPORT = "https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes"
INDEX_REPORT = "https://www.twse.com.tw/rwd/zh/TAIEX/MI_5MINS_HIST"
FEES = {"commissionPerSidePct": 0.1425, "stockSellTaxPct": 0.3,
        "etfSellTaxPct": 0.1, "slippagePerSidePct": 0.1}
METHOD = {
    "id": "price-only-v1",
    "limitPerGroup": LIMIT,
    "screenGroupLimit": SCREEN_LIMIT,
    "entry": "名單鎖定日之後第一個台股交易日開盤（名單若在盤前鎖定，也從隔一個交易日起算）。",
    "exit": "從進場交易日算第 1 日，以第 5／20 個台股交易日收盤衡量。",
    "calendar": "證交所加權指數歷史資料所載實際交易日；不以平日推算。",
    "fees": FEES,
    "benchmark": "發行量加權股價指數，同日開盤進場、同日收盤結算，為不扣費用的價格比較。",
    "limitations": "用交易所公開未還原報價，未計配息、除權／分割調整、匯率與漲跌停排隊。特殊商品稅率不另套用，成本只作統一假設。",
    "sources": {"TWSE": TWSE_REPORT, "TPEx": TPEX_REPORT, "TAIEX": INDEX_REPORT},
}
SIGNALS = (
    "price", "revYoY", "revMoM", "cumRevYoY", "pe", "pb", "yield", "volLots", "tradeValue",
    "changePct", "totalScore", "valueGrowthScore", "dividendScore", "momentumScore",
    "smartMoneyScore", "major400Pct", "major1000Pct", "major400Delta",
    "shareholdersDelta", "instNetLots", "instVolRatio", "ret20d", "pos20Pct", "volRatio",
    "etfCategory", "rating", "stage", "nextExDiv",
)
LAMP_SCRIPT = ROOT / "assets/data-lamp.js"
_MARKET_HOLIDAYS = None


def market_holidays():
    """Same TWSE closed-session list as the site header and /api/quotes."""
    global _MARKET_HOLIDAYS
    if _MARKET_HOLIDAYS is None:
        text = LAMP_SCRIPT.read_text(encoding="utf-8")
        found = re.search(r"const HOLIDAYS = new Set\(\[(.*?)\]\);", text, re.S)
        if not found:
            raise ValueError("找不到台灣股市休市日清單")
        days = set(re.findall(r"\d{4}-\d{2}-\d{2}", found.group(1)))
        if "2026-12-25" not in days:
            raise ValueError("休市日清單缺少已知休市日")
        _MARKET_HOLIDAYS = days
    return _MARKET_HOLIDAYS


def is_trading_day(day):
    return day.weekday() < 5 and day.isoformat() not in market_holidays()


def session_on_or_before(day):
    while not is_trading_day(day):
        day -= timedelta(days=1)
    return day


def date_iso(raw):
    text = str(raw or "").strip()
    found = re.fullmatch(r"(\d{2,4})[/-](\d{1,2})[/-](\d{1,2})", text)
    if not found and text.isdigit() and len(text) in (7, 8):
        found = re.fullmatch(r"(\d{3,4})(\d{2})(\d{2})", text)
    if not found:
        return None
    try:
        y, m, d = map(int, found.groups())
        return date(y + 1911 if y < 1911 else y, m, d).isoformat()
    except ValueError:
        return None


def number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        n = float(str(value).replace(",", "").strip())
    except ValueError:
        return None
    return n if math.isfinite(n) else None


def quote_value(value):
    result = number(value)
    return result if result is not None and result > 0 else None


def load_journal(path):
    if path.exists():
        with path.open(encoding="utf-8") as f:
            result = json.load(f)
        if result.get("schemaVersion") != 1 or not isinstance(result.get("cohorts"), list):
            raise ValueError("Unrecognized pick journal; existing file was not modified.")
        return result
    return {"schemaVersion": 1, "methodology": METHOD, "updatedAt": None, "cohorts": []}


def expected_close_day(now):
    """Session that should already have a frozen close list."""
    now = now.astimezone(TAIPEI)
    day = now.date()
    if now.hour < 15 or not is_trading_day(day):
        day -= timedelta(days=1)
    return session_on_or_before(day)


def snapshot_clock(snap):
    try:
        created = datetime.fromisoformat(str(snap.get("updatedAt") or "").split(" (", 1)[0])
    except ValueError:
        return None
    return created.replace(tzinfo=TAIPEI) if created.tzinfo is None else created.astimezone(TAIPEI)


def quotes_are_fresh(health, source_date, require_dates):
    sources = (health or {}).get("sources") or {}
    seen = []
    for key in ("twseQuotes", "tpexQuotes"):
        src = sources.get(key) or {}
        if src.get("ok") is not True or src.get("usedCache") is True:
            return False
        day = date_iso(src.get("sourceTradeDate"))
        if day:
            seen.append(day)
    if any(day != source_date for day in seen):
        return False
    return not require_dates or len(seen) == 2


def capture(journal, raw_snapshot, now, source_commit=None, allow_seed=False):
    snap = json.loads(raw_snapshot)
    now = now.astimezone(TAIPEI)
    health = snap.get("dataHealth") or {}
    board = snap.get("closeBoard") or {}
    board_date = date_iso(board.get("tradeDate"))
    use_board = bool(board_date) and not board.get("intradaySyncedCount") and quotes_are_fresh(health, board_date, True)
    source = board if use_board else snap
    source_date = board_date if use_board else date_iso(health.get("tradeDate") or snap.get("tradeDateRoc"))
    if not source_date or source_date > now.date().isoformat():
        raise ValueError("Snapshot has no valid source trade date")
    if allow_seed and journal["cohorts"]:
        raise ValueError("Seed is allowed only on an empty journal")
    published_date = now.date().isoformat() if allow_seed else source_date
    overlay_count = 0 if use_board else (health.get("intradaySyncedCount") or 0)
    mode = "observed-seed"
    if not allow_seed:
        if not quotes_are_fresh(health, source_date, require_dates=use_board):
            print(f"[journal] skip capture: both listing markets must have fresh quotes for {source_date}")
            return False
        created = snapshot_clock(snap)
        same_day = source_date == now.date().isoformat() and now.hour >= 15 and is_trading_day(now.date())
        backfill = source_date == expected_close_day(now).isoformat() and overlay_count == 0
        if same_day:
            if not created or created.date() != now.date() or created.hour < 15 or created > now:
                print("[journal] skip capture: snapshot must have an actual same-day after-close timestamp")
                return False
            mode = "post-close-mixed" if overlay_count else "post-close"
        elif backfill:
            if not created or created.date().isoformat() < source_date:
                print("[journal] skip capture: backfill snapshot is older than its trade date")
                return False
            if created.date().isoformat() == source_date and created.hour < 15:
                print("[journal] skip capture: snapshot was taken before that session's close")
                return False
            mode = "post-close-backfill"
        else:
            print(f"[journal] skip capture: requires weekday 15:00–23:59 Taipei and same-day market data, got source={source_date}")
            return False
    digest = hashlib.sha256(raw_snapshot).hexdigest()
    if any(c.get("snapshotSha256") == digest for c in journal["cohorts"]):
        return False
    if not allow_seed and any(
        c.get("sourceTradeDate") == source_date and c.get("captureMode") != "observed-seed"
        for c in journal["cohorts"]
    ):
        return False
    groups = {}
    for group, (score_label, score_key) in GROUPS.items():
        limit = LIMIT
        if group in SCREEN_GROUPS:
            screen = snap.get("screen") or {}
            # 只在「名單的價格日」跟這次歸檔的交易日一致時才收，否則寧可不收（不拿舊名單充數）
            values = screen.get(SCREEN_GROUPS[group], []) if date_iso(screen.get("latestPriceDate")) == source_date else []
            limit = SCREEN_LIMIT
        else:
            values = source.get(group, []) if group.endswith("Picks") else (source.get("picks") or {}).get(group, [])
        group_rows = []
        for rank, pick in enumerate(values[:limit], 1):
            if not re.fullmatch(r"[0-9A-Z]{4,6}", str(pick.get("code", ""))):
                continue
            signals = {k: pick[k] for k in SIGNALS if k in pick and pick[k] is not None}
            score = number(pick.get(score_key)) if score_key else None
            if group == "hiddenGems":
                value, total = number(pick.get("valueGrowthScore")), number(pick.get("totalScore"))
                score = round(value * 0.65 + total * 0.35, 4) if value is not None and total is not None else None
            # Freeze original tags and chip evidence; never rerank from subsequent data.
            reasons = list(dict.fromkeys(str(v) for v in [*(pick.get("tags") or []), *(pick.get("chipSignals") or [])] if v))
            row = {
                "rank": rank, "code": str(pick["code"]), "name": pick.get("name", ""),
                "market": pick.get("market"), "exchange": pick.get("exchange"), "sector": pick.get("sector"),
                "score": score, "scoreLabel": score_label, "reasons": reasons, "signals": signals,
                "riskFlags": list(pick.get("riskFlags") or []),
                "outcomes": {key: {"status": "pending", "reason": "等待進場與觀察期交易日"} for key in PERIODS},
            }
            if "screenPassed" in pick:
                row["filtersPassed"] = list(pick.get("screenPassed") or [])
                row["filterTags"] = list(pick.get("screenTags") or [])
            group_rows.append(row)
        groups[group] = group_rows
    if not any(groups.values()):
        print("[journal] skip capture: source contains no valid picks")
        return False
    journal["cohorts"].insert(0, {
        "id": published_date + "-" + digest[:12], "publishedDate": published_date,
        "publishedAt": now.isoformat(timespec="seconds"), "sourceTradeDate": source_date,
        "sourceUpdatedAt": snap.get("updatedAt"), "sourceCommit": source_commit,
        "snapshotSha256": digest, "captureMode": mode,
        "sourceHealth": {"status": health.get("status"), "tdccDate": date_iso(health.get("tdccDate")),
                         "intradaySyncedCount": 0 if use_board else health.get("intradaySyncedCount")},
        "groups": groups,
    })
    return True


def percent(x):
    return round(x * 100, 4)


def calculate(entry, exit_price, is_etf):
    fee = FEES["commissionPerSidePct"] / 100
    slip = FEES["slippagePerSidePct"] / 100
    tax_pct = FEES["etfSellTaxPct" if is_etf else "stockSellTaxPct"]
    tax = tax_pct / 100
    gross = exit_price / entry
    net = (exit_price * (1 - slip) * (1 - fee - tax)) / (entry * (1 + slip) * (1 + fee))
    return {"grossReturnPct": percent(gross - 1), "netReturnPct": percent(net - 1),
            "costPct": percent(gross - net), "sellTaxPctApplied": tax_pct}


def fetch_json(url, params):
    req = Request(f"{url}?{urlencode(params)}", headers={"User-Agent": "Mozilla/5.0 AlphaTW journal", "Accept": "application/json"})
    with urlopen(req, timeout=7) as response:
        raw = response.read(6_000_001)
    if len(raw) > 6_000_000:
        raise ValueError("Exchange report exceeded size limit")
    return json.loads(raw)


def parse_index(body, expected_month):
    if date_iso(body.get("date", "")) != expected_month + "-01" or str(body.get("stat", "")).upper() != "OK":
        return None
    fields = body.get("fields") or []
    needed = ("日期", "開盤指數", "收盤指數")
    if not all(f in fields for f in needed):
        return None
    di, oi, ci = (fields.index(f) for f in needed)
    out = {}
    for row in body.get("data") or []:
        if len(row) <= max(di, oi, ci):
            continue
        day = date_iso(row[di])
        op, cl = quote_value(row[oi]), quote_value(row[ci])
        if day and day[:7] == expected_month and op is not None and cl is not None:
            out[day] = {"open": op, "close": cl}
    return out


def parse_market(body, exchange, expected_date, minimum_rows=100):
    if date_iso(body.get("date", "")) != expected_date or str(body.get("stat", "")).upper() != "OK":
        return None
    if exchange == "TWSE":
        needed = ("證券代號", "開盤價", "收盤價", "成交股數")
    elif exchange == "TPEx":
        needed = ("代號", "開盤", "收盤", "成交股數")
    else:
        return None
    out = {}
    for table in body.get("tables") or []:
        fields = table.get("fields") or []
        if not all(f in fields for f in needed):
            continue
        ii, oi, ci, vi = (fields.index(f) for f in needed)
        for row in table.get("data") or []:
            if len(row) <= max(ii, oi, ci, vi):
                continue
            code = str(row[ii]).strip()
            if not re.fullmatch(r"[0-9A-Z]{4,6}", code):
                continue
            volume = quote_value(row[vi])
            out[code] = {"open": quote_value(row[oi]) if volume else None,
                         "close": quote_value(row[ci]) if volume else None}
    return out if len(out) >= minimum_rows else None


class ExchangeReports:
    def __init__(self, fetch=fetch_json, max_requests=24, budget_seconds=80):
        self.fetch = fetch
        self.max_requests = max_requests
        self.deadline = time.monotonic() + budget_seconds
        self.attempted = 0
        self.cached = {}

    def get(self, endpoint, params, parser):
        key = (endpoint, tuple(params.items()))
        if key not in self.cached:
            if self.attempted >= self.max_requests or time.monotonic() >= self.deadline:
                return None
            self.attempted += 1
            try:
                if self.attempted > 1:
                    time.sleep(0.20)
                self.cached[key] = parser(self.fetch(endpoint, params))
            except (OSError, ValueError, AttributeError, TypeError) as error:
                print(f"[journal] provider unavailable: {endpoint} ({type(error).__name__})")
                self.cached[key] = None
        return self.cached[key]

    def index(self, month):
        return self.get(INDEX_REPORT, {"date": month.replace("-", "") + "01", "response": "json"},
                        lambda body: parse_index(body, month))

    def market(self, exchange, day):
        if exchange == "TWSE":
            return self.get(TWSE_REPORT, {"date": day.replace("-", ""), "type": "ALLBUT0999", "response": "json"},
                            lambda body: parse_market(body, exchange, day))
        if exchange == "TPEx":
            return self.get(TPEX_REPORT, {"date": day.replace("-", "/"), "id": "", "response": "json"},
                            lambda body: parse_market(body, exchange, day))
        return None


def months_between(start, stop):
    month = date.fromisoformat(start).replace(day=1)
    last = date.fromisoformat(stop).replace(day=1)
    while month <= last:
        yield month.isoformat()[:7]
        month = (month.replace(day=28) + timedelta(days=4)).replace(day=1)


def evaluate(journal, now, reports):
    now = now.astimezone(TAIPEI)
    # Data published earlier may still be preliminary. No same-session marks before 15:00.
    through = (now.date() - timedelta(days=now.hour < 15)).isoformat()
    changed = False
    # Oldest first; dates shared by many tickers are fetched once per run.
    for cohort in reversed(journal["cohorts"]):
        rows = [p for group in cohort["groups"].values() for p in group
                if any(o["status"] == "pending" for o in p["outcomes"].values())]
        if not rows or cohort["publishedDate"] >= through:
            continue
        sessions = {}
        for month in months_between(cohort["publishedDate"], through):
            calendar = reports.index(month)
            if calendar is None:
                break  # Never count sessions across an unverified missing month.
            sessions.update({d: q for d, q in calendar.items() if cohort["publishedDate"] < d <= through})
            if len(sessions) >= max(PERIODS.values()):
                break
        days = sorted(sessions)
        if not days:
            continue
        entry_day = days[0]
        for pick in rows:
            exchange = ("TWSE" if pick["exchange"] == "上市" else "TPEx" if pick["exchange"] == "上櫃"
                        else "TWSE" if pick["market"] == "上市" else "TPEx" if pick["market"] == "上櫃" else None)
            # Once verified, do not lose or overwrite the opening print during later provider failures.
            pinned = next((quote_value(o.get("entryPrice")) for o in pick["outcomes"].values()
                           if o.get("entryDate") == entry_day and quote_value(o.get("entryPrice"))), None)
            entry_book = reports.market(exchange, entry_day) if exchange and pinned is None else None
            entry = pinned if pinned is not None else (
                (entry_book.get(pick["code"]) or {}).get("open") if entry_book is not None else None)
            for key, duration in PERIODS.items():
                before = pick["outcomes"][key]
                if before["status"] != "pending":
                    continue
                exit_day = days[duration - 1] if len(days) >= duration else None
                after = {"status": "pending", "entryDate": entry_day, "entryPrice": entry,
                         "exitDate": exit_day, "priceSource": exchange if entry else None,
                         "reason": "等待觀察期足夠的交易日"}
                if not exchange:
                    after.update(status="unavailable", reason="未載明可驗證的交易市場")
                elif entry_book is None and entry is None:
                    after.update(reason="等待交易所進場日報價驗證")
                elif not entry:
                    after.update(status="unavailable", reason="進場日無可驗證的有效開盤成交，不以其他日期替代")
                elif exit_day:
                    exit_book = reports.market(exchange, exit_day)
                    out = (exit_book.get(pick["code"]) or {}).get("close") if exit_book is not None else None
                    if exit_book is None:
                        after.update(reason="等待交易所觀察期收盤報價驗證")
                    elif not out:
                        after.update(status="unavailable", reason="觀察期結算日無可驗證的收盤成交，不以其他日期替代")
                    else:
                        benchmark = percent(sessions[exit_day]["close"] / sessions[entry_day]["open"] - 1)
                        computed = calculate(entry, out, pick["market"] == "ETF")
                        after.update(status="realized", reason=None, exitPrice=out, priceSource=exchange,
                                     benchmarkGrossReturnPct=benchmark, benchmarkNetReturnPct=None,
                                     excessVsBenchmarkPct=round(computed["netReturnPct"] - benchmark, 4),
                                     **computed)
                if before != after:
                    pick["outcomes"][key] = after
                    changed = True
    return changed


def write_journal(path, journal):
    path.parent.mkdir(parents=True, exist_ok=True)
    # Compact monthly history payload before HTTP compression; atomic replacement.
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as tmp:
        json.dump(journal, tmp, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        tmp.write("\n")
    os.replace(tmp.name, path)


def record_capture_status(journal, now, market_date, captured):
    now = now.astimezone(TAIPEI)
    expected_day = now.date() - timedelta(days=int(now.hour < 15))
    expected = session_on_or_before(expected_day).isoformat()
    existing = any(c["publishedDate"] == expected and c["sourceTradeDate"] == expected
                   for c in journal["cohorts"])
    status = "captured" if captured else "already-captured" if existing else "missed"
    journal["captureStatus"] = {"status": status, "expectedTradeDate": expected,
                                "sourceTradeDate": market_date, "checkedAt": now.isoformat(timespec="seconds")}
    return captured or existing


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--capture", action="store_true")
    ap.add_argument("--require-capture", action="store_true", help="Record and fail a missing expected archive independently of evaluation")
    ap.add_argument("--evaluate", action="store_true")
    ap.add_argument("--seed-observed-snapshot", action="store_true")
    ap.add_argument("--source-commit")
    ap.add_argument("--journal", type=Path, default=JOURNAL)
    args = ap.parse_args()
    if not (args.capture or args.evaluate or args.seed_observed_snapshot):
        ap.error("Specify --capture, --evaluate, or --seed-observed-snapshot")
    if args.seed_observed_snapshot and not args.source_commit:
        ap.error("--seed-observed-snapshot requires the checked-in snapshot --source-commit")
    if args.require_capture and (not args.capture or args.evaluate or args.seed_observed_snapshot):
        ap.error("--require-capture needs standalone --capture")
    now = datetime.now(TAIPEI)
    journal = load_journal(args.journal)
    changed = False
    failed_capture = False
    if args.capture or args.seed_observed_snapshot:
        # Existing workflow commits this concurrently generated snapshot atomically
        # with the journal, so GITHUB_SHA would identify the old snapshot, not this one.
        raw = SNAPSHOT.read_bytes()
        changed = capture(journal, raw, now, args.source_commit, args.seed_observed_snapshot)
        if args.require_capture:
            snap = json.loads(raw)
            source_date = date_iso((snap.get("dataHealth") or {}).get("tradeDate") or snap.get("tradeDateRoc"))
            failed_capture = not record_capture_status(journal, now, source_date, changed)
            changed = True
            print(f"[journal] archive status={journal['captureStatus']['status']}; source={source_date}")
    if changed:
        journal["updatedAt"] = now.isoformat(timespec="seconds")
        write_journal(args.journal, journal)  # Lock selection even if the quote provider is temporarily unavailable.
    if failed_capture:
        raise ValueError("Expected after-close ranking was not archived; existing cohorts are intact")
    if args.evaluate and evaluate(journal, now, ExchangeReports()):
        journal["updatedAt"] = datetime.now(TAIPEI).isoformat(timespec="seconds")
        write_journal(args.journal, journal)
        changed = True
    print(f"[journal] {'updated' if changed else 'unchanged'}; {len(journal['cohorts'])} captured cohorts")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        print(f"[journal] {error}", file=sys.stderr)
        sys.exit(1)
