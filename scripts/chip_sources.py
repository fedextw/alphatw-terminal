"""Parse, date, and cache helpers for TWSE/TPEx quotes and institutional flow."""
from __future__ import annotations

import csv
import io
import re
from datetime import date, timedelta

try:
    from market_publication import market_trade_date, normalize
except ImportError:
    from scripts.market_publication import market_trade_date, normalize


MIN_TWSE_INST_ROWS = 500
MIN_TPEX_INST_ROWS = 300
MIN_TWSE_QUOTE_ROWS = 500


def safe_float(val, default=0.0):
    try:
        if val is None:
            return default
        s = str(val).strip().replace(",", "").replace("+", "").replace("X", "").replace(" ", "")
        if s in ("", "--", "---", "N/A", "null", "None"):
            return default
        return float(s)
    except (TypeError, ValueError):
        return default


def roc_stamp(day):
    if not day:
        return ""
    return f"{day.year - 1911}{day.strftime('%m%d')}"


def recent_weekdays(today, lookback=6):
    days = []
    cursor = today
    while len(days) < lookback:
        if cursor.weekday() < 5:
            days.append(cursor)
        cursor -= timedelta(days=1)
        if (today - cursor).days > 14:
            break
    return days


def quote_rows_date(rows):
    stamps = [market_trade_date(row.get("Date")) for row in (rows or []) if isinstance(row, dict)]
    stamps = [stamp for stamp in stamps if stamp]
    return max(stamps) if stamps else None


def twse_quotes_need_refresh(rows, today, now_hour):
    stamp = quote_rows_date(rows)
    if not rows or len(rows) < MIN_TWSE_QUOTE_ROWS or not stamp:
        return True
    if today.weekday() < 5 and now_hour >= 15 and stamp < today:
        return True
    return False


MIN_TPEX_QUOTE_ROWS = 1000


def tpex_quotes_need_refresh(rows, today, now_hour):
    stamp = quote_rows_date(rows)
    if not rows or len(rows) < MIN_TPEX_QUOTE_ROWS or not stamp:
        return True
    if today.weekday() < 5 and now_hour >= 15 and stamp < today:
        return True
    return False


def tpex_daily_quotes_status(payload):
    """Classify a TPEx dailyQuotes payload.

    Returns:
      ("ok", rows) when the exchange confirmed a session (rows may be empty on holidays)
      ("empty", []) when the exchange confirmed there is no session
      ("fail", []) when the download failed or the body is not a usable report
    """
    if not isinstance(payload, dict):
        return "fail", []
    if payload.get("cloudflare_error") or payload.get("error_code"):
        return "fail", []
    stat = str(payload.get("stat", "")).strip().lower()
    if stat != "ok":
        if "沒有符合" in str(payload.get("stat", "")):
            return "empty", []
        return "fail", []
    rows = parse_tpex_daily_quotes(payload)
    if rows:
        return "ok", rows
    return "empty", []


def twse_mi_index_status(payload):
    """Classify a TWSE MI_INDEX payload the same way as TPEx dailyQuotes."""
    if not isinstance(payload, dict):
        return "fail", []
    stat = str(payload.get("stat", "")).strip()
    if stat.upper() == "OK":
        rows = parse_twse_mi_index(payload)
        if rows:
            return "ok", rows
        return "fail", []
    if "沒有符合" in stat:
        return "empty", []
    return "fail", []


def parse_twse_stock_day_csv(text):
    body = (text or "").lstrip("\ufeff").strip()
    if not body or body[0] in "[{":
        return []
    reader = csv.DictReader(io.StringIO(body))
    rows = []
    for item in reader:
        code = str(item.get("證券代號") or item.get("Code") or "").strip()
        if not code:
            continue
        rows.append({
            "Date": str(item.get("日期") or item.get("Date") or "").strip(),
            "Code": code,
            "Name": str(item.get("證券名稱") or item.get("Name") or "").strip(),
            "TradeVolume": str(item.get("成交股數") or item.get("TradeVolume") or "0"),
            "TradeValue": str(item.get("成交金額") or item.get("TradeValue") or "0"),
            "OpeningPrice": str(item.get("開盤價") or item.get("OpeningPrice") or "0"),
            "HighestPrice": str(item.get("最高價") or item.get("HighestPrice") or "0"),
            "LowestPrice": str(item.get("最低價") or item.get("LowestPrice") or "0"),
            "ClosingPrice": str(item.get("收盤價") or item.get("ClosingPrice") or "0"),
            "Change": str(item.get("漲跌價差") or item.get("Change") or "0"),
        })
    return rows


def _signed_change(direction_html, spread):
    text = str(direction_html or "")
    magnitude = abs(safe_float(spread))
    if magnitude == 0:
        return 0.0
    if "-" in text or "green" in text.lower():
        return -magnitude
    if "+" in text or "red" in text.lower():
        return magnitude
    signed = safe_float(spread)
    return signed


def parse_twse_mi_index(payload):
    if not isinstance(payload, dict) or str(payload.get("stat", "")).upper() != "OK":
        return []
    stamp = market_trade_date(payload.get("date"))
    roc = roc_stamp(stamp) if stamp else str(payload.get("date") or "")
    rows = []
    for table in payload.get("tables") or []:
        fields = table.get("fields") or []
        needed = ("證券代號", "證券名稱", "成交股數", "成交金額", "開盤價", "最高價", "最低價", "收盤價", "漲跌價差")
        if not all(name in fields for name in needed):
            continue
        idx = {name: fields.index(name) for name in needed}
        dir_i = fields.index("漲跌(+/-)") if "漲跌(+/-)" in fields else None
        for row in table.get("data") or []:
            if len(row) <= max(idx.values()):
                continue
            code = str(row[idx["證券代號"]]).strip()
            if not code:
                continue
            direction = row[dir_i] if dir_i is not None and dir_i < len(row) else ""
            change = _signed_change(direction, row[idx["漲跌價差"]])
            rows.append({
                "Date": roc,
                "Code": code,
                "Name": str(row[idx["證券名稱"]]).strip(),
                "TradeVolume": str(row[idx["成交股數"]]),
                "TradeValue": str(row[idx["成交金額"]]),
                "OpeningPrice": str(row[idx["開盤價"]]),
                "HighestPrice": str(row[idx["最高價"]]),
                "LowestPrice": str(row[idx["最低價"]]),
                "ClosingPrice": str(row[idx["收盤價"]]),
                "Change": str(change),
            })
    return rows


def parse_t86_payload(payload):
    if not isinstance(payload, dict) or str(payload.get("stat", "")).upper() != "OK":
        return {}, None
    stamp = market_trade_date(payload.get("date"))
    fields = payload.get("fields") or []
    idx_code = 0
    idx_f1 = next((i for i, f in enumerate(fields) if "外陸資買賣超" in f), 4)
    idx_f2 = next((i for i, f in enumerate(fields) if "外資自營商買賣超" in f), 7)
    idx_trust = next((i for i, f in enumerate(fields) if "投信買賣超" in f), 10)
    idx_dealer = next((i for i, f in enumerate(fields) if f == "自營商買賣超股數"), 11)
    idx_total = next((i for i, f in enumerate(fields) if "三大法人買賣超" in f), len(fields) - 1)
    inst_map = {}
    for row in payload.get("data") or []:
        if len(row) <= idx_total:
            continue
        code = str(row[idx_code]).strip()
        if not code:
            continue
        f_shares = safe_float(row[idx_f1]) + safe_float(row[idx_f2])
        inst_map[code] = {
            "foreignNetLots": int(round(f_shares / 1000.0)),
            "trustNetLots": int(round(safe_float(row[idx_trust]) / 1000.0)),
            "dealerNetLots": int(round(safe_float(row[idx_dealer]) / 1000.0)),
            "instNetLots": int(round(safe_float(row[idx_total]) / 1000.0)),
        }
    if len(inst_map) < MIN_TWSE_INST_ROWS:
        return {}, stamp
    return inst_map, stamp


def parse_tpex_daily_quotes(payload):
    if not isinstance(payload, dict) or str(payload.get("stat", "")).lower() != "ok":
        return []
    stamp = market_trade_date(payload.get("date"))
    roc = roc_stamp(stamp) if stamp else ""
    rows = []
    for table in payload.get("tables") or []:
        fields = table.get("fields") or []
        needed = ("代號", "名稱", "收盤", "漲跌", "開盤", "最高", "最低", "成交股數", "成交金額(元)")
        if not all(name in fields for name in needed):
            continue
        idx = {name: fields.index(name) for name in needed}
        table_stamp = market_trade_date(table.get("date")) or stamp
        table_roc = roc_stamp(table_stamp) if table_stamp else roc
        for row in table.get("data") or []:
            if len(row) <= max(idx.values()):
                continue
            code = str(row[idx["代號"]]).strip()
            if not code:
                continue
            rows.append({
                "Date": table_roc,
                "SecuritiesCompanyCode": code,
                "CompanyName": str(row[idx["名稱"]]).strip(),
                "Close": str(row[idx["收盤"]]),
                "Change": str(row[idx["漲跌"]]).strip(),
                "Open": str(row[idx["開盤"]]),
                "High": str(row[idx["最高"]]),
                "Low": str(row[idx["最低"]]),
                "TradingShares": str(row[idx["成交股數"]]),
                "TransactionAmount": str(row[idx["成交金額(元)"]]),
            })
    return rows


def parse_tpex_inst_payload(payload):
    if not isinstance(payload, list):
        return {}, None
    inst_map = {}
    stamp = None
    for row in payload:
        if not isinstance(row, dict):
            continue
        code = str(row.get("SecuritiesCompanyCode", "")).strip()
        if not code:
            continue
        row_date = market_trade_date(row.get("Date"))
        if row_date and (stamp is None or row_date > stamp):
            stamp = row_date
        f_val = 0.0
        for key, value in row.items():
            if "ForeignInvestorsInclude" in key and "Difference" in key:
                f_val = safe_float(value)
                break
        inst_map[code] = {
            "foreignNetLots": int(round(f_val / 1000.0)),
            "trustNetLots": int(round(safe_float(row.get("SecuritiesInvestmentTrustCompanies-Difference")) / 1000.0)),
            "dealerNetLots": int(round(safe_float(row.get("Dealers-Difference")) / 1000.0)),
            "instNetLots": int(round(safe_float(row.get("TotalDifference")) / 1000.0)),
        }
    if len(inst_map) < MIN_TPEX_INST_ROWS:
        return {}, stamp
    return inst_map, stamp


def merge_inst_maps(twse_map, tpex_map):
    merged = dict(twse_map or {})
    merged.update(tpex_map or {})
    return merged


def fill_margin_from_cache(margin_map, prev_stocks, exchange):
    filled = 0
    for code, prev in (prev_stocks or {}).items():
        if prev.get("exchange") != exchange or code in margin_map:
            continue
        margin_map[code] = {
            "marginDiff": prev.get("marginDiff", 0),
            "shortDiff": prev.get("shortDiff", 0),
        }
        filled += 1
    return filled


def fill_inst_from_cache(inst_map, prev_stocks, exchange):
    filled = 0
    for code, prev in (prev_stocks or {}).items():
        if prev.get("exchange") != exchange or code in inst_map:
            continue
        inst_map[code] = {
            "instNetLots": prev.get("instNetLots", 0),
            "foreignNetLots": prev.get("foreignNetLots", 0),
            "trustNetLots": prev.get("trustNetLots", 0),
            "dealerNetLots": prev.get("dealerNetLots", 0),
        }
        filled += 1
    return filled


def cached_source_date(prev_sources, key):
    prev = (prev_sources or {}).get(key) or {}
    return prev.get("dataDate") or prev.get("sourceTradeDate") or None


def _quote_source_dates(prev_sources):
    dates = []
    for key in ("twseQuotes", "tpexQuotes"):
        src = (prev_sources or {}).get(key) or {}
        stamp = src.get("sourceTradeDate") or src.get("dataDate")
        if stamp:
            dates.append(str(stamp))
    return dates


def resolve_inst_flow_date(twse_ok, tpex_ok, twse_date, tpex_date, used_cache, prev_sources):
    if used_cache:
        prev = (prev_sources or {}).get("instFlow") or {}
        cached = prev.get("dataDate") or prev.get("sourceTradeDate")
        prev_fresh = prev.get("ok") is True and not prev.get("usedCache")
        if cached and prev_fresh:
            return cached
        quote_dates = _quote_source_dates(prev_sources)
        if cached and quote_dates and cached > min(quote_dates):
            return min(quote_dates)
        if cached:
            return cached
        if quote_dates:
            return min(quote_dates)
        return None
    dates = []
    if twse_ok and twse_date:
        dates.append(twse_date.isoformat() if hasattr(twse_date, "isoformat") else str(twse_date))
    if tpex_ok and tpex_date:
        dates.append(tpex_date.isoformat() if hasattr(tpex_date, "isoformat") else str(tpex_date))
    if dates:
        return min(dates)
    return cached_source_date(prev_sources, "instFlow")


def preserve_cached_data_dates(health_sources, prev_sources):
    for key, src in (health_sources or {}).items():
        if not src.get("usedCache"):
            continue
        if key == "instFlow":
            continue
        cached = cached_source_date(prev_sources, key)
        if cached:
            src["dataDate"] = cached
            if key in ("twseQuotes", "tpexQuotes"):
                prev = (prev_sources or {}).get(key) or {}
                src["sourceTradeDate"] = prev.get("sourceTradeDate") or cached
    return health_sources


def iso_or_none(value):
    if not value:
        return None
    if hasattr(value, "isoformat"):
        return value.isoformat()
    stamp = market_trade_date(value)
    return stamp.isoformat() if stamp else str(value)


def normalize_iso(value):
    stamp = market_trade_date(value)
    return stamp.isoformat() if stamp else (normalize(value) if value else "")
