"""One-time official close history for moving averages and institutional streaks.

Daily update_stocks.py only appends the latest session. This script fills the gap
from TWSE MI_INDEX and TPEx daily quotes. It does not invent missing sessions.
"""
import json
import re
import time
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

KEEP = re.compile(r"^(?:[1-9]\d{3}|00\d{2,4}[A-Z]?)$")

from screen_history import PATH, load, record_institutional, record_prices, save

ROOT = Path(__file__).resolve().parents[1]
START = date(2026, 9, 8)
END = date(2026, 12, 9)


def fetch(url, params):
    req = Request(f"{url}?{urlencode(params)}", headers={"User-Agent": "Mozilla/5.0 AlphaTW history", "Accept": "application/json"})
    with urlopen(req, timeout=45) as response:
        return json.loads(response.read())


def rows_from_tables(body, code_name, close_name, volume_name, market):
    rows = []
    for table in body.get("tables") or []:
        fields = table.get("fields") or []
        if not all(name in fields for name in (code_name, close_name, volume_name)):
            continue
        ci, pi, vi = (fields.index(name) for name in (code_name, close_name, volume_name))
        for row in table.get("data") or []:
            if len(row) <= max(ci, pi, vi):
                continue
            code = str(row[ci]).strip()
            if not KEEP.match(code):
                continue
            try:
                price = float(str(row[pi]).replace(",", ""))
                volume = int(round(float(str(row[vi]).replace(",", "")) / 1000.0))
            except ValueError:
                continue
            if price <= 0:
                continue
            rows.append({"code": code, "market": market, "price": price, "volLots": volume})
    return rows


def session_rows(day):
    stamp = day.strftime("%Y%m%d")
    rows = []
    try:
        twse = fetch("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX", {"date": stamp, "type": "ALLBUT0999", "response": "json"})
        if str(twse.get("stat", "")).upper() == "OK":
            rows.extend(rows_from_tables(twse, "證券代號", "收盤價", "成交股數", "上市"))
    except Exception as exc:
        print(f"[WARN] TWSE {day} {type(exc).__name__}")
    time.sleep(0.15)
    try:
        tpex = fetch("https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes", {"date": day.strftime("%Y/%m/%d"), "id": "", "response": "json"})
        if str(tpex.get("stat", "")).lower() == "ok":
            rows.extend(rows_from_tables(tpex, "代號", "收盤", "成交股數", "上櫃"))
    except Exception as exc:
        print(f"[WARN] TPEx {day} {type(exc).__name__}")
    return rows


def inst_rows(day, codes):
    body = fetch("https://www.twse.com.tw/rwd/zh/fund/T86", {"date": day.strftime("%Y%m%d"), "selectType": "ALLBUT0999", "response": "json"})
    if str(body.get("stat", "")).upper() != "OK":
        return []
    fields = body.get("fields") or []
    foreign_i = next(i for i, name in enumerate(fields) if "外陸資買賣超" in name)
    dealer_foreign_i = next(i for i, name in enumerate(fields) if "外資自營商買賣超" in name)
    trust_i = next(i for i, name in enumerate(fields) if "投信買賣超" in name)
    rows = []
    for row in body.get("data") or []:
        code = str(row[0]).strip()
        if code not in codes:
            continue
        foreign = (float(str(row[foreign_i]).replace(",", "")) + float(str(row[dealer_foreign_i]).replace(",", ""))) / 1000.0
        trust = float(str(row[trust_i]).replace(",", "")) / 1000.0
        rows.append({"code": code, "market": "上市", "foreignNetLots": int(round(foreign)), "trustNetLots": int(round(trust))})
    return rows


def main():
    data = load(PATH)
    day = START
    while day <= END:
        iso = day.isoformat()
        if day.weekday() < 5 and iso not in data["priceDates"]:
            rows = session_rows(day)
            if len(rows) >= 800:
                record_prices(data, iso, rows)
                save(data, PATH)
                print(f"[OK] prices {iso} {len(rows)}")
            else:
                print(f"[SKIP] {iso} rows={len(rows)}")
            time.sleep(0.2)
        day += timedelta(days=1)
    codes = set(data["close"])
    for iso in data["priceDates"][-8:]:
        if iso in data["instDates"]:
            continue
        try:
            rows = inst_rows(date.fromisoformat(iso), codes)
        except Exception as exc:
            print(f"[WARN] T86 {iso} {type(exc).__name__}")
            continue
        if len(rows) >= 500:
            record_institutional(data, iso, rows)
            print(f"[OK] inst {iso} {len(rows)}")
        time.sleep(0.3)
    save(data, PATH)
    print(json.dumps({"priceDays": len(data["priceDates"]), "instDays": len(data["instDates"]), "codes": len(data["close"])}, ensure_ascii=False))


if __name__ == "__main__":
    main()
