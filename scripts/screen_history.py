"""Incremental close, institutional, revenue and fundamental history.

Daily runs append one session. Older sessions are not rewritten.
"""
import json
import os
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PATH = ROOT / "data" / "screen_history.json"
PRICE_KEEP = 80
INST_KEEP = 15
MONTH_KEEP = 8
QUARTER_KEEP = 8


def empty():
    return {
        "schemaVersion": 1,
        "priceDates": [],
        "close": {},
        "volumeLots": {},
        "instDates": [],
        "foreignNet": {},
        "trustNet": {},
        "revenueMonths": [],
        "revenueYoy": {},
        "fundQuarters": [],
        "eps": {},
        "grossMargin": {},
        "roe": {},
        "sources": {
            "prices": "TWSE MI_INDEX / OpenAPI STOCK_DAY_ALL、TPEx dailyQuotes / daily close",
            "institutional": "TWSE T86、TPEx 三大法人",
            "revenue": "TWSE t187ap05_L、TPEx mopsfin_t187ap05_O",
            "fundamentals": "TWSE t187ap14_L（EPS）、t187ap17_L（毛利率）；TPEx mopsfin_t187ap14_O（EPS）",
            "roe": "目前公開檔沒有 ROE 欄位，不估算",
        },
    }


def load(path=PATH):
    if not path.exists():
        return empty()
    with path.open(encoding="utf-8") as handle:
        data = json.load(handle)
    if data.get("schemaVersion") != 1:
        raise ValueError("Unrecognized screen history")
    base = empty()
    base.update(data)
    return base


def save(data, path=PATH):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as tmp:
        json.dump(data, tmp, ensure_ascii=False, separators=(",", ":"))
        tmp.write("\n")
        name = tmp.name
    os.replace(name, path)


def _pad(series, width):
    if len(series) < width:
        series[:0] = [None] * (width - len(series))
    elif len(series) > width:
        del series[: len(series) - width]


def record_prices(data, day, rows):
    observed = {}
    for row in rows:
        if row.get("market") == "ETF":
            continue
        price = row.get("price")
        if not price or price <= 0:
            continue
        volume = row.get("volLots")
        observed[str(row["code"])] = (round(float(price), 4), None if volume is None else int(volume))
    return _append_aligned(data["priceDates"], (
        (data["close"], 0),
        (data["volumeLots"], 1),
    ), day, observed, PRICE_KEEP)


def record_institutional(data, day, rows):
    observed = {}
    for row in rows:
        if row.get("market") == "ETF":
            continue
        if "foreignNetLots" not in row and "trustNetLots" not in row:
            continue
        observed[str(row["code"])] = (
            int(row.get("foreignNetLots") or 0),
            int(row.get("trustNetLots") or 0),
        )
    return _append_aligned(data["instDates"], (
        (data["foreignNet"], 0),
        (data["trustNet"], 1),
    ), day, observed, INST_KEEP)


def _append_aligned(dates, columns, day, observed, keep):
    if day in dates:
        return False
    dates.append(day)
    codes = set()
    for column, _idx in columns:
        codes.update(column)
    codes.update(observed)
    width = len(dates)
    for code in codes:
        payload = observed.get(code)
        for column, idx in columns:
            series = column.setdefault(code, [])
            _pad(series, width - 1)
            series.append(None if payload is None else payload[idx])
    if len(dates) > keep:
        drop = len(dates) - keep
        del dates[:drop]
        for column, _idx in columns:
            for series in column.values():
                del series[:drop]
    return True


def record_revenue(data, month, rows):
    if not month or month in data["revenueMonths"]:
        return False
    data["revenueMonths"].append(month)
    seen = {str(row["code"]): row.get("revYoY") for row in rows if row.get("code") and row.get("market") != "ETF"}
    codes = set(data["revenueYoy"]) | set(seen)
    width = len(data["revenueMonths"])
    for code in codes:
        series = data["revenueYoy"].setdefault(code, [])
        _pad(series, width - 1)
        series.append(seen.get(code))
    if len(data["revenueMonths"]) > MONTH_KEEP:
        drop = len(data["revenueMonths"]) - MONTH_KEEP
        del data["revenueMonths"][:drop]
        for series in data["revenueYoy"].values():
            del series[:drop]
    return True


def record_fundamentals(data, quarter, rows):
    if not quarter or quarter in data["fundQuarters"]:
        return False
    data["fundQuarters"].append(quarter)
    seen = {}
    for row in rows:
        code = str(row.get("code") or "")
        if not code:
            continue
        seen[code] = (row.get("eps"), row.get("grossMargin"), row.get("roe"))
    width = len(data["fundQuarters"])
    codes = set(data["eps"]) | set(data["grossMargin"]) | set(data["roe"]) | set(seen)
    for code in codes:
        payload = seen.get(code)
        for key, idx in (("eps", 0), ("grossMargin", 1), ("roe", 2)):
            series = data[key].setdefault(code, [])
            _pad(series, width - 1)
            series.append(None if payload is None else payload[idx])
    if len(data["fundQuarters"]) > QUARTER_KEEP:
        drop = len(data["fundQuarters"]) - QUARTER_KEEP
        del data["fundQuarters"][:drop]
        for key in ("eps", "grossMargin", "roe"):
            for series in data[key].values():
                del series[:drop]
    return True


def metrics_for(data, code, price=None):
    code = str(code)
    closes = list(data["close"].get(code) or [])
    volumes = list(data["volumeLots"].get(code) or [])
    if price and price > 0 and closes and closes[-1] != round(float(price), 4):
        # Live price is compared with stored closes; it is not written back.
        pass
    return {
        "closes": closes,
        "volumes": volumes,
        "price": price,
        "foreignNet": list(data["foreignNet"].get(code) or []),
        "trustNet": list(data["trustNet"].get(code) or []),
        "revenueYoy": list(data["revenueYoy"].get(code) or []),
        "eps": list(data["eps"].get(code) or []),
        "grossMargin": list(data["grossMargin"].get(code) or []),
        "roe": list(data["roe"].get(code) or []),
    }


def coverage(data):
    roe_points = sum(1 for series in data["roe"].values() if any(v is not None for v in series))
    return {
        "priceDays": len(data["priceDates"]),
        "instDays": len(data["instDates"]),
        "revenueMonths": list(data["revenueMonths"]),
        "fundQuarters": list(data["fundQuarters"]),
        "roeAvailable": roe_points > 0,
        "latestPriceDate": data["priceDates"][-1] if data["priceDates"] else None,
        "latestInstDate": data["instDates"][-1] if data["instDates"] else None,
    }
