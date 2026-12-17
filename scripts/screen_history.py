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
MONTH_KEEP = 24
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
            "fundamentals": "公開資訊觀測站 t163sb04 綜合損益彙總（上市 sii、上櫃 otc）。存的是單季：累計數只做相減。",
            "roe": "單季歸屬母公司淨利 ÷ 當季期末歸屬母公司權益（t163sb05）。沒有這兩個官方數字就不算。",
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


def fill_fundamentals(data, quarter, rows):
    """Fill missing eps, gross margin or ROE for one stored quarter. Does not replace a stored number."""
    if quarter not in data["fundQuarters"]:
        return record_fundamentals(data, quarter, rows)
    index = data["fundQuarters"].index(quarter)
    width = len(data["fundQuarters"])
    filled = 0
    for row in rows:
        code = str(row.get("code") or "")
        if not code:
            continue
        payload = (row.get("eps"), row.get("grossMargin"), row.get("roe"))
        wrote = False
        for key, value in (("eps", payload[0]), ("grossMargin", payload[1]), ("roe", payload[2])):
            if value is None:
                continue
            series = data[key].setdefault(code, [None] * width)
            if len(series) < width:
                series.extend([None] * (width - len(series)))
            if series[index] is None:
                series[index] = value
                wrote = True
        if wrote:
            filled += 1
    return filled


def fundamental_counts(data):
    quarters = data.get("fundQuarters") or []
    if not quarters:
        return "", 0, 0, 0
    index = len(quarters) - 1

    def count(key):
        return sum(1 for series in data.get(key, {}).values() if index < len(series) and series[index] is not None)

    eps = count("eps")
    return quarters[-1], eps, count("grossMargin"), eps


def fill_institutional(data, day, rows):
    """Fill missing foreign/trust prints for one already stored session. Does not replace a stored number."""
    if day not in data["instDates"]:
        return record_institutional(data, day, rows)
    index = data["instDates"].index(day)
    width = len(data["instDates"])
    filled = 0
    for row in rows:
        if row.get("market") == "ETF":
            continue
        code = str(row.get("code") or "")
        if not code or "foreignNetLots" not in row and "trustNetLots" not in row:
            continue
        payload = (int(row.get("foreignNetLots") or 0), int(row.get("trustNetLots") or 0))
        wrote = False
        for column, value in ((data["foreignNet"], payload[0]), (data["trustNet"], payload[1])):
            series = column.setdefault(code, [None] * width)
            if len(series) < width:
                series.extend([None] * (width - len(series)))
            if series[index] is None:
                series[index] = value
                wrote = True
        if wrote:
            filled += 1
    return filled


def set_revenue_series(data, months, by_code):
    data["revenueMonths"] = list(months)
    data["revenueYoy"] = {str(code): list(values) for code, values in by_code.items()}


def set_fundamental_series(data, quarters, by_code):
    data["fundQuarters"] = list(quarters)
    data["eps"], data["grossMargin"], data["roe"] = {}, {}, {}
    for code, triples in by_code.items():
        code = str(code)
        data["eps"][code] = [item[0] for item in triples]
        data["grossMargin"][code] = [item[1] for item in triples]
        data["roe"][code] = [item[2] for item in triples]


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
        "revenueMonths": list(data.get("revenueMonths") or []),
        "eps": list(data["eps"].get(code) or []),
        "grossMargin": list(data["grossMargin"].get(code) or []),
        "roe": list(data["roe"].get(code) or []),
        "fundQuarters": list(data.get("fundQuarters") or []),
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
