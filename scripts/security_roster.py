"""Publish official current company identities and separate Emerging price snapshots."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.request import Request, urlopen

TAIPEI = timezone(timedelta(hours=8))
ROOT = Path(__file__).resolve().parents[1]
ROSTER_SOURCES = {
    "上市": ("https://openapi.twse.com.tw/v1/opendata/t187ap03_L", 500),
    "上櫃": ("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O", 350),
    "興櫃": ("https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_R", 150),
}
ESB_QUOTE_SOURCE = "https://www.tpex.org.tw/openapi/v1/tpex_esb_latest_statistics"
CODE = re.compile(r"[0-9]{4}")
ISSUER_CODE = re.compile(r"[0-9]{4}(?:[0-9]{2})?")


def stamp(value):
    text = str(value or "").strip().replace("/", "").replace("-", "")
    if not re.fullmatch(r"[0-9]{7,8}", text):
        return None
    try:
        year = int(text[:-4]) + (1911 if len(text) == 7 else 0)
        return date(year, int(text[-4:-2]), int(text[-2:])).isoformat()
    except ValueError:
        return None


def parse_company(item, market):
    code = str(item.get("公司代號") or item.get("SecuritiesCompanyCode") or "").strip()
    name = str(item.get("公司簡稱") or item.get("CompanyAbbreviation")
               or item.get("公司名稱") or item.get("CompanyName") or "").strip()
    as_of = stamp(item.get("出表日期") or item.get("Date"))
    if not ISSUER_CODE.fullmatch(code) or not name or not as_of:
        raise ValueError("invalid company identity or report date")
    return {"code": code, "name": name, "exchange": market,
            "industryCode": str(item.get("產業別") or item.get("SecuritiesIndustryCode") or "").strip() or None,
            "listingDate": stamp(item.get("上市日期") or item.get("上櫃日期")
                                 or item.get("興櫃日期") or item.get("DateOfListing"))}, as_of


def amount(value, integer=False):
    text = str(value if value is not None else "").replace(",", "").strip()
    if not re.fullmatch(r"[0-9]{1,14}" if integer else r"[0-9]{1,7}(?:\.[0-9]{1,8})?", text):
        return None
    num = int(text) if integer else float(text)
    return num if (num >= 0 if integer else num > 0) else None


def parse_emerging(item):
    code, as_of = str(item.get("SecuritiesCompanyCode") or "").strip(), stamp(item.get("Date"))
    if not CODE.fullmatch(code) or not as_of:
        raise ValueError("invalid Emerging quote or session")
    suspend = str(item.get("SuspendTime") or "").strip()
    latest = amount(item.get("LatestPrice"))
    volume = amount(item.get("TransactionVolume"), integer=True)
    # A positive last price from a zero-volume quote is not a trade for this session.
    latest = latest if volume and volume > 0 else None
    return {"code": code, "latestPrice": latest, "averagePrice": amount(item.get("Average")) if volume else None,
            "previousAveragePrice": amount(item.get("PreviousAveragePrice")), "volumeShares": volume,
            "status": "suspension_reported" if re.fullmatch(r"[0-9]{6}", suspend) and suspend != "000000"
                      else "snapshot" if latest is not None else "missing_price"}, as_of


def fetch_json(url):
    with urlopen(Request(url, headers={"Accept": "application/json", "User-Agent": "AlphaTW research"}), timeout=14) as res:
        raw = res.read(8 * 1024 * 1024 + 1)
    if len(raw) > 8 * 1024 * 1024:
        raise ValueError("oversize dataset")
    return json.loads(raw)


def load_report(scope, url, minimum, parse, prior, checked, reader):
    base = {"scope": scope, "source": url, "checkedAt": checked.isoformat(timespec="seconds")}
    old = prior.get("rows") or []
    old_date = prior.get("asOf")
    try:
        data = reader(url)
        if not isinstance(data, list) or len(data) < max(minimum, len(old) * 0.85):
            raise ValueError("incomplete report")
        parsed = [parse(item) for item in data]
        rows, days = [item for item, _ in parsed], {day for _, day in parsed}
        if len(days) != 1 or len({row["code"] for row in rows}) != len(rows):
            raise ValueError("mixed dates or duplicate IDs")
        as_of = next(iter(days))
        if as_of > checked.date().isoformat() or (old_date and as_of < old_date):
            raise ValueError("future or older report")
        return {**base, "asOf": as_of, "status": "ok", "count": len(rows), "rows": rows}
    except (OSError, ValueError, TypeError, AttributeError) as exc:
        print(f"[universe] {scope}: {type(exc).__name__}: {exc}")
        return {**base, "asOf": old_date, "status": "cache" if old else "unavailable", "count": len(old), "rows": old}


def build(previous, checked=None, reader=fetch_json):
    checked = (checked or datetime.now(TAIPEI)).astimezone(TAIPEI)
    prev_markets = previous.get("markets") or {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {m: pool.submit(load_report, "official_company_roster", url, n,
                               lambda row, market=m: parse_company(row, market), prev_markets.get(m) or {},
                               checked, reader)
                for m, (url, n) in ROSTER_SOURCES.items()}
        quotes = pool.submit(load_report, "emerging_last_price_snapshot", ESB_QUOTE_SOURCE, 150,
                             parse_emerging, previous.get("emergingQuotes") or {}, checked, reader)
        markets = {m: f.result() for m, f in jobs.items()}
        esb = quotes.result()
    return {"schemaVersion": 1, "markets": markets, "emergingQuotes": esb}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--output", type=Path, default=ROOT / "data/security_roster.json")
    args = ap.parse_args()
    previous = json.loads(args.output.read_text(encoding="utf-8")) if args.output.exists() else {}
    data = build(previous)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=args.output.parent, encoding="utf-8", delete=False) as tmp:
        json.dump(data, tmp, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        tmp.write("\n")
    os.replace(tmp.name, args.output)
    print("[universe]", {market: (report["count"], report["asOf"], report["status"])
                          for market, report in data["markets"].items()},
          "Emerging quotes:", data["emergingQuotes"]["count"], data["emergingQuotes"]["status"])
    return 0 if all(report["status"] == "ok" for report in [*data["markets"].values(), data["emergingQuotes"]]) else 1


if __name__ == "__main__":
    raise SystemExit(main())
