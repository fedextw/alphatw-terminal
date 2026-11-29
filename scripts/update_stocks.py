import json
import math
import os
import re
from collections import defaultdict
from datetime import datetime, timezone, timedelta

import numpy as np
import pandas as pd
import requests
import urllib3
import yfinance as yf

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

TW_TZ = timezone(timedelta(hours=8))

GLOBAL_SYMBOLS = [
    {"symbol": "^GSPC", "name": "S&P 500", "group": "美股"},
    {"symbol": "^IXIC", "name": "那斯達克", "group": "美股"},
    {"symbol": "^SOX", "name": "費城半導體", "group": "美股"},
    {"symbol": "^DJI", "name": "道瓊工業", "group": "美股"},
    {"symbol": "^VIX", "name": "VIX 恐慌指數", "group": "風險"},
    {"symbol": "DX-Y.NYB", "name": "美元指數", "group": "匯率"},
    {"symbol": "GC=F", "name": "黃金期貨", "group": "商品"},
    {"symbol": "CL=F", "name": "WTI 原油", "group": "商品"},
]

# Official TWSE / TPEx 2-digit industry code fallback map
INDUSTRY_CODE_MAP = {
    "01": "水泥工業",
    "02": "食品工業",
    "03": "塑膠工業",
    "04": "紡織纖維",
    "05": "電機機械",
    "06": "電器電纜",
    "07": "化學生技醫療",
    "08": "玻璃陶瓷",
    "09": "造紙工業",
    "10": "鋼鐵工業",
    "11": "橡膠工業",
    "12": "汽車工業",
    "13": "電子工業",
    "14": "建材營造",
    "15": "航運業",
    "16": "觀光餐旅",
    "17": "金融保險業",
    "18": "貿易百貨",
    "19": "綜合",
    "20": "其他",
    "21": "化學工業",
    "22": "生技醫療業",
    "23": "油電燃氣業",
    "24": "半導體業",
    "25": "電腦及週邊設備業",
    "26": "光電業",
    "27": "通信網路業",
    "28": "電子零組件業",
    "29": "電子通路業",
    "30": "資訊服務業",
    "31": "其他電子業",
    "32": "文化創意業",
    "33": "農業科技業",
    "34": "電子商務",
    "35": "綠能環保",
    "36": "數位雲端",
    "37": "運動休閒",
    "38": "居家生活",
    "80": "管理股票",
    "91": "存託憑證",
}

# Popular Taiwan ETF trailing reference metadata (TWSE BWIBBU_ALL does not list ETF dividend yields)
ETF_META_MAP = {
    "0050": {"cat": "市值型", "yield": 3.1},
    "006208": {"cat": "市值型", "yield": 2.9},
    "00692": {"cat": "市值型", "yield": 4.2},
    "00850": {"cat": "市值型", "yield": 4.5},
    "00922": {"cat": "市值型", "yield": 4.8},
    "00923": {"cat": "市值型", "yield": 4.6},
    "00905": {"cat": "市值型", "yield": 5.2},
    "0056": {"cat": "高股息", "yield": 8.4},
    "00878": {"cat": "高股息", "yield": 7.8},
    "00919": {"cat": "高股息", "yield": 9.8},
    "00929": {"cat": "高股息", "yield": 7.2},
    "00713": {"cat": "高股息", "yield": 8.1},
    "00915": {"cat": "高股息", "yield": 9.2},
    "00918": {"cat": "高股息", "yield": 9.5},
    "00940": {"cat": "高股息", "yield": 5.8},
    "00939": {"cat": "高股息", "yield": 5.6},
    "00900": {"cat": "高股息", "yield": 7.5},
    "00934": {"cat": "高股息", "yield": 7.1},
    "00936": {"cat": "高股息", "yield": 6.8},
    "00701": {"cat": "高股息", "yield": 6.2},
    "00946": {"cat": "高股息", "yield": 6.5},
    "00944": {"cat": "高股息", "yield": 6.0},
    "00932": {"cat": "高股息", "yield": 6.6},
    "00731": {"cat": "高股息", "yield": 6.4},
    "00881": {"cat": "科技半導體", "yield": 4.5},
    "00891": {"cat": "科技半導體", "yield": 7.2},
    "00892": {"cat": "科技半導體", "yield": 4.8},
    "00927": {"cat": "科技半導體", "yield": 6.8},
    "0052": {"cat": "科技半導體", "yield": 2.4},
    "00830": {"cat": "科技半導體", "yield": 1.8},
    "00757": {"cat": "科技半導體", "yield": 0.0},
    "00935": {"cat": "科技半導體", "yield": 3.5},
    "00947": {"cat": "科技半導體", "yield": 3.8},
    "00904": {"cat": "科技半導體", "yield": 5.0},
    "00679B": {"cat": "債券型", "yield": 4.6},
    "00687B": {"cat": "債券型", "yield": 4.7},
    "00937B": {"cat": "債券型", "yield": 5.9},
    "00720B": {"cat": "債券型", "yield": 5.4},
    "00751B": {"cat": "債券型", "yield": 5.3},
    "00772B": {"cat": "債券型", "yield": 5.2},
    "00933B": {"cat": "債券型", "yield": 5.4},
    "00740B": {"cat": "債券型", "yield": 5.5},
    "00764B": {"cat": "債券型", "yield": 4.5},
    "00795B": {"cat": "債券型", "yield": 4.6},
    "00948B": {"cat": "債券型", "yield": 5.8},
    "00953B": {"cat": "債券型", "yield": 7.6},
    "00712": {"cat": "高股息", "yield": 8.0},
}

NORMAL_STOCK_RE = re.compile(r"^[1-9]\d{3}$")
ETF_CODE_RE = re.compile(r"^00\d{2,4}[A-Z]?$")


def safe_float(val, default=0.0):
    try:
        if val is None:
            return default
        s = str(val).strip().replace(",", "").replace("+", "").replace("X", "").replace(" ", "")
        if not s or s in ("-", "--", "---", "N/A", "nan", "None", "null"):
            return default
        f = float(s)
        if math.isnan(f) or math.isinf(f):
            return default
        return f
    except Exception:
        return default


def safe_round(val, digits=2, default=0.0):
    f = safe_float(val, default)
    return round(f, digits)


def fetch_json_list(session, url, label):
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
    }
    for verify_ssl in (True, False):
        try:
            resp = session.get(url, headers=headers, timeout=25, verify=verify_ssl)
            resp.raise_for_status()
            text = resp.content.decode("utf-8-sig", errors="replace")
            data = json.loads(text)
            if isinstance(data, list):
                print(f"[OK] {label}: {len(data)} rows")
                return data
            print(f"[WARN] {label}: unexpected payload type {type(data)}")
            return []
        except requests.exceptions.SSLError:
            if verify_ssl:
                continue
            print(f"[WARN] {label}: SSL error")
            return []
        except Exception as e:
            print(f"[WARN] {label}: failed ({e})")
            return []
    return []


def infer_etf_category(code, name):
    if code in ETF_META_MAP:
        return ETF_META_MAP[code]["cat"]
    if code.endswith("B") or "債" in name or "美債" in name or "投等債" in name:
        return "債券型"
    if any(k in name for k in ("高息", "高股息", "優息", "息利", "股利", "配息", "永續高息")):
        return "高股息"
    if any(k in name for k in ("半導體", "科技", "AI", "5G", "電動車", "晶片", "費半", "那斯達克", "關鍵科技", "資安")):
        return "科技半導體"
    if any(k in name for k in ("正2", "反1", "2X", "1X")) or code.endswith("L") or code.endswith("R"):
        return "槓桿反向"
    if any(k in name for k in ("台灣50", "台50", "市值", "權值", "領袖50", "公司治理", "ESG", "S&P", "標普", "道瓊")):
        return "市值型"
    return "主題型"


def normalize_sector(raw_sector):
    if not raw_sector:
        return "其他"
    s = str(raw_sector).strip()
    if s in INDUSTRY_CODE_MAP:
        return INDUSTRY_CODE_MAP[s]
    # Clean redundant suffixes slightly while keeping official names readable
    return s if s else "其他"


def fetch_global_and_taiex():
    global_data = []
    sox_pct = 0.0
    for g in GLOBAL_SYMBOLS:
        try:
            df = yf.Ticker(g["symbol"]).history(period="10d", interval="1d")
            if df is None or len(df) < 2:
                continue
            close = float(df["Close"].iloc[-1])
            prev = float(df["Close"].iloc[-2])
            change = close - prev
            pct = (change / prev * 100.0) if prev else 0.0
            if g["symbol"] == "^SOX":
                sox_pct = round(pct, 2)
            global_data.append({
                "symbol": g["symbol"],
                "name": g["name"],
                "group": g["group"],
                "price": round(close, 2),
                "change": round(change, 2),
                "changePct": round(pct, 2),
            })
        except Exception as e:
            print(f"[WARN] Global symbol {g['symbol']} failed: {e}")

    taiex = {
        "price": 0.0,
        "change": 0.0,
        "changePct": 0.0,
        "high": 0.0,
        "low": 0.0,
        "volume": 0,
        "candles": [],
    }
    try:
        tdf = yf.Ticker("^TWII").history(period="6mo", interval="1d")
        if tdf is not None and len(tdf) >= 2:
            tdf = tdf.dropna(subset=["Close"])
            tdf["MA5"] = tdf["Close"].rolling(5).mean()
            tdf["MA20"] = tdf["Close"].rolling(20).mean()
            tdf["MA60"] = tdf["Close"].rolling(60).mean()
            last = tdf.iloc[-1]
            prev = tdf.iloc[-2]
            c_last = float(last["Close"])
            c_prev = float(prev["Close"])
            candles = []
            for idx, r in tdf.iterrows():
                o = safe_round(r["Open"], 2, safe_round(r["Close"], 2))
                h = safe_round(r["High"], 2, o)
                l = safe_round(r["Low"], 2, o)
                c = safe_round(r["Close"], 2, o)
                if c <= 0:
                    continue
                candles.append({
                    "time": idx.strftime("%Y-%m-%d"),
                    "open": o,
                    "high": h,
                    "low": l,
                    "close": c,
                    "volume": int(safe_float(r["Volume"], 0)),
                    "ma5": safe_round(r["MA5"], 2, None) if not pd.isna(r["MA5"]) else None,
                    "ma20": safe_round(r["MA20"], 2, None) if not pd.isna(r["MA20"]) else None,
                    "ma60": safe_round(r["MA60"], 2, None) if not pd.isna(r["MA60"]) else None,
                })
            taiex = {
                "price": round(c_last, 2),
                "change": round(c_last - c_prev, 2),
                "changePct": round(((c_last / c_prev) - 1.0) * 100.0, 2) if c_prev else 0.0,
                "high": round(float(last["High"]), 2),
                "low": round(float(last["Low"]), 2),
                "volume": int(safe_float(last["Volume"], 0)),
                "candles": candles,
            }
            print(f"[OK] TAIEX ^TWII: {taiex['price']} ({taiex['changePct']:+.2f}%), {len(candles)} candles")
    except Exception as e:
        print(f"[WARN] TAIEX fetch failed: {e}")

    return global_data, taiex, sox_pct


def score_security(item, sox_pct):
    is_etf = item["market"] == "ETF"
    price = item["price"]
    change_pct = item["changePct"]
    high = item["high"]
    low = item["low"]
    vol_lots = item["volLots"]
    pe = item["pe"]
    pb = item["pb"]
    div_yield = item["yield"]
    rev_yoy = item["revYoY"]
    cum_yoy = item["cumRevYoY"]
    rev_mom = item["revMoM"]
    sector = item["sector"]

    # 1. Value & Growth Score (0~100)
    vg = 50.0
    if not is_etf:
        if rev_yoy >= 40:
            vg += 24
        elif rev_yoy >= 20:
            vg += 18
        elif rev_yoy >= 10:
            vg += 12
        elif rev_yoy >= 0:
            vg += 5
        elif rev_yoy <= -25:
            vg -= 14
        elif rev_yoy <= -10:
            vg -= 8

        if cum_yoy >= 15:
            vg += 8
        elif cum_yoy >= 5:
            vg += 4
        elif cum_yoy <= -15:
            vg -= 6

        if rev_mom >= 10:
            vg += 4

        if 6 <= pe <= 16:
            vg += 18
        elif 16 < pe <= 22:
            vg += 13
        elif 22 < pe <= 30:
            vg += 6
        elif pe > 50:
            vg -= 8
        elif pe <= 0:
            vg -= 12

        if 0.6 <= pb <= 2.2:
            vg += 8
        elif 2.2 < pb <= 4.0:
            vg += 4
        elif pb > 8.0:
            vg -= 5
    else:
        # ETF value/growth reflects category & valuation balance
        etf_cat = item.get("etfCategory", "")
        vg = 66.0
        if etf_cat in ("市值型", "科技半導體"):
            vg += 12
        elif etf_cat == "高股息":
            vg += 6
        if vol_lots >= 5000:
            vg += 8
        elif vol_lots >= 1000:
            vg += 4

    vg_score = round(max(15.0, min(98.0, vg)), 1)

    # 2. Dividend / Defense Score (0~100)
    div = 42.0
    if div_yield >= 8.0:
        div += 36
    elif div_yield >= 6.0:
        div += 32
    elif div_yield >= 5.0:
        div += 26
    elif div_yield >= 3.5:
        div += 16
    elif div_yield >= 2.0:
        div += 8

    if not is_etf:
        if 0 < pe <= 15:
            div += 14
        elif 15 < pe <= 20:
            div += 9
        elif pe <= 0 or pe > 35:
            div -= 10

        if 0 < pb <= 1.8:
            div += 7
        elif 1.8 < pb <= 3.0:
            div += 3

        if rev_yoy >= 5:
            div += 8
        elif rev_yoy >= -8:
            div += 4
        elif rev_yoy < -20:
            div -= 10
    else:
        etf_cat = item.get("etfCategory", "")
        if etf_cat in ("高股息", "債券型"):
            div += 14
        elif etf_cat == "市值型":
            div += 8

    if vol_lots >= 500:
        div += 6
    elif vol_lots >= 100:
        div += 3
    elif vol_lots < 30:
        div -= 8

    div_score = round(max(15.0, min(98.0, div)), 1)

    # 3. Momentum Score (0~100)
    mom = 52.0
    if 2.0 <= change_pct <= 7.5:
        mom += 20
    elif change_pct > 7.5:
        mom += 18
    elif 0.5 <= change_pct < 2.0:
        mom += 12
    elif 0 < change_pct < 0.5:
        mom += 5
    elif -2.0 <= change_pct < 0:
        mom -= 4
    elif change_pct < -2.0:
        mom -= 12

    # Intraday close position (close near high = strong buying pressure)
    if high > low > 0:
        pos = (price - low) / (high - low)
        if pos >= 0.75:
            mom += 10
        elif pos >= 0.5:
            mom += 4
        elif pos <= 0.25:
            mom -= 6

    if vol_lots >= 10000:
        mom += 15
    elif vol_lots >= 2000:
        mom += 12
    elif vol_lots >= 500:
        mom += 8
    elif vol_lots >= 150:
        mom += 4
    elif vol_lots < 30:
        mom -= 10

    tech_sectors = ("半導體業", "電腦及週邊設備業", "電子零組件業", "其他電子業", "通信網路業", "光電業", "資訊服務業")
    if sector in tech_sectors:
        mom += 4 if sox_pct >= 0 else -2

    mom_score = round(max(15.0, min(98.0, mom)), 1)

    # Composite Quant Score
    if is_etf:
        total = round(mom_score * 0.40 + div_score * 0.40 + vg_score * 0.20, 1)
    else:
        total = round(vg_score * 0.42 + mom_score * 0.33 + div_score * 0.25, 1)
    total = round(max(18.0, min(98.0, total)), 1)

    if total >= 80:
        rating = "強力買進"
    elif total >= 70:
        rating = "偏多買進"
    elif total >= 58:
        rating = "區間持有"
    else:
        rating = "保守觀望"

    # Strategy Tags
    tags = []
    if is_etf:
        etf_cat = item.get("etfCategory", "主題型")
        tags.append(f"{etf_cat}ETF")
        if div_yield >= 5.5:
            tags.append("高息金牛")
        if vol_lots >= 10000:
            tags.append("人氣爆量")
    else:
        if rev_yoy >= 30:
            tags.append("營收爆發")
        elif rev_yoy >= 15:
            tags.append("營收YoY高成長")
        if 8 <= pe <= 22 and rev_yoy >= 15:
            tags.append("低本益比黑馬")
        elif 0 < pe <= 13:
            tags.append("低估價值")
        if div_yield >= 5.0 and 0 < pe < 20:
            tags.append("高息金牛")
        elif div_yield >= 4.0:
            tags.append("穩健配息")
        if 0 < pb <= 1.2:
            tags.append("低淨值比")
        if change_pct >= 3.0 and vol_lots >= 500:
            tags.append("強勢動能")
        if vol_lots >= 10000:
            tags.append("人氣爆量")
        if 10 <= price <= 50:
            tags.append("小資銅板")

    # Baseline strategy estimates for overview tables (Deep Dive uses live 6mo OHLCV via /api/stock)
    buy_low = round(price * 0.965, 2)
    buy_high = round(price * 1.005, 2)
    upside = 1.18 if total >= 82 else (1.14 if total >= 74 else 1.10)
    downside = 0.92 if total >= 75 else 0.93
    target_price = round(price * upside, 2)
    stop_loss = round(price * downside, 2)
    risk = max(price - stop_loss, 0.01)
    rr_ratio = round((target_price - price) / risk, 2)

    est_div = item.get("dps", 0.0)
    if est_div <= 0 and div_yield > 0:
        est_div = round(price * div_yield / 100.0, 2)

    return {
        "totalScore": total,
        "valueGrowthScore": vg_score,
        "dividendScore": div_score,
        "momentumScore": mom_score,
        "rating": rating,
        "tags": tags[:4],
        "estDividend": round(est_div, 2),
        "buyZone": f"{buy_low:.2f}~{buy_high:.2f}" if price < 100 else f"{buy_low:.1f}~{buy_high:.1f}",
        "targetPrice": round(target_price, 2) if price < 100 else round(target_price, 1),
        "stopLoss": round(stop_loss, 2) if price < 100 else round(stop_loss, 1),
        "rrRatio": rr_ratio,
    }


def main():
    print("=== AlphaTW Institutional 2.0 Full-Market Data Pipeline ===")
    session = requests.Session()

    # 1. Global indices & TAIEX via yfinance (only 9 tickers total -> super fast)
    global_data, taiex, sox_pct = fetch_global_and_taiex()

    # 2. Fetch all 8 TWSE & TPEx OpenAPI endpoints
    twse_day = fetch_json_list(session, "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL", "TWSE STOCK_DAY_ALL")
    twse_pe = fetch_json_list(session, "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL", "TWSE BWIBBU_ALL")
    twse_rev = fetch_json_list(session, "https://openapi.twse.com.tw/v1/opendata/t187ap05_L", "TWSE Monthly Revenue")
    twse_ind = fetch_json_list(session, "https://openapi.twse.com.tw/v1/opendata/t187ap03_L", "TWSE Industry Info")

    tpex_day = fetch_json_list(session, "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes", "TPEx Daily Close")
    tpex_pe = fetch_json_list(session, "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis", "TPEx PE/Yield/PB")
    tpex_rev = fetch_json_list(session, "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O", "TPEx Monthly Revenue")
    tpex_ind = fetch_json_list(session, "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O", "TPEx Industry Info")

    # 3. Build lookup maps for PE/Yield/PB, Monthly Revenue, Industry
    val_map = {}
    for row in twse_pe:
        code = str(row.get("Code", "")).strip()
        if code:
            val_map[code] = {
                "pe": safe_round(row.get("PEratio"), 2),
                "yield": safe_round(row.get("DividendYield"), 2),
                "pb": safe_round(row.get("PBratio"), 2),
                "dps": 0.0,
            }
    for row in tpex_pe:
        code = str(row.get("SecuritiesCompanyCode", "")).strip()
        if code:
            val_map[code] = {
                "pe": safe_round(row.get("PriceEarningRatio"), 2),
                "yield": safe_round(row.get("YieldRatio"), 2),
                "pb": safe_round(row.get("PriceBookRatio"), 2),
                "dps": safe_round(row.get("DividendPerShare"), 2),
            }

    rev_map = {}
    sector_map = {}
    for row in twse_rev + tpex_rev:
        code = str(row.get("公司代號", "")).strip()
        if not code:
            continue
        ind_name = normalize_sector(row.get("產業別", ""))
        if ind_name and ind_name != "其他":
            sector_map[code] = ind_name
        rev_map[code] = {
            "revYoY": safe_round(row.get("營業收入-去年同月增減(%)"), 2),
            "revMoM": safe_round(row.get("營業收入-上月比較增減(%)"), 2),
            "cumRevYoY": safe_round(row.get("累計營業收入-前期比較增減(%)"), 2),
            "revMonth": str(row.get("資料年月", "")).strip(),
        }

    for row in twse_ind:
        code = str(row.get("公司代號", "")).strip()
        if code and code not in sector_map:
            sector_map[code] = normalize_sector(row.get("產業別", ""))

    for row in tpex_ind:
        code = str(row.get("SecuritiesCompanyCode", "")).strip()
        if code and code not in sector_map:
            sector_map[code] = normalize_sector(row.get("SecuritiesIndustryCode", ""))

    # 4. Merge all TWSE & TPEx quotes (exclude warrants, keep normal 4-digit stocks & 00xxxx ETFs)
    all_stocks = []
    seen_codes = set()
    trade_date_roc = ""

    def process_quote(code, name, market_origin, open_p, high_p, low_p, close_p, change_val, shares, trade_value):
        nonlocal trade_date_roc
        if not code or code in seen_codes:
            return
        is_etf = bool(ETF_CODE_RE.match(code))
        is_normal = bool(NORMAL_STOCK_RE.match(code))
        if not (is_etf or is_normal):
            return
        if close_p <= 0:
            return

        seen_codes.add(code)
        market = "ETF" if is_etf else market_origin
        prev_close = close_p - change_val
        if prev_close > 0:
            change_pct = round((change_val / prev_close) * 100.0, 2)
        else:
            change_pct = 0.0

        # Guard against crazy outlier change_pct from data glitches or newly listed IPOs
        if abs(change_pct) > 100:
            change_pct = 0.0

        vol_lots = int(round(shares / 1000.0))
        val = val_map.get(code, {})
        rev = rev_map.get(code, {})

        etf_cat = infer_etf_category(code, name) if is_etf else ""
        sector = "ETF" if is_etf else sector_map.get(code, "其他")

        div_yield = val.get("yield", 0.0)
        if is_etf and div_yield <= 0 and code in ETF_META_MAP:
            div_yield = ETF_META_MAP[code]["yield"]

        base_item = {
            "code": code,
            "name": name,
            "market": market,
            "exchange": market_origin,  # 上市 or 上櫃 (needed for .TW vs .TWO)
            "sector": sector,
            "etfCategory": etf_cat,
            "price": round(close_p, 2),
            "open": round(open_p if open_p > 0 else close_p, 2),
            "high": round(high_p if high_p > 0 else close_p, 2),
            "low": round(low_p if low_p > 0 else close_p, 2),
            "change": round(change_val, 2),
            "changePct": change_pct,
            "volLots": vol_lots,
            "tradeValue": round(trade_value / 1e8, 3),  # in 億元
            "pe": val.get("pe", 0.0),
            "pb": val.get("pb", 0.0),
            "yield": round(div_yield, 2),
            "dps": val.get("dps", 0.0),
            "revYoY": rev.get("revYoY", 0.0),
            "revMoM": rev.get("revMoM", 0.0),
            "cumRevYoY": rev.get("cumRevYoY", 0.0),
        }

        scored = score_security(base_item, sox_pct)
        base_item.update(scored)
        # Drop internal helper 'dps' from final compact output
        base_item.pop("dps", None)
        all_stocks.append(base_item)

    for row in twse_day:
        if not trade_date_roc and row.get("Date"):
            trade_date_roc = str(row.get("Date")).strip()
        code = str(row.get("Code", "")).strip()
        name = str(row.get("Name", "")).strip()
        close_p = safe_float(row.get("ClosingPrice"))
        open_p = safe_float(row.get("OpeningPrice"))
        high_p = safe_float(row.get("HighestPrice"))
        low_p = safe_float(row.get("LowestPrice"))
        raw_chg = str(row.get("Change", "0")).strip()
        change_val = 0.0 if raw_chg.startswith("X") else safe_float(raw_chg)
        shares = safe_float(row.get("TradeVolume"))
        trade_value = safe_float(row.get("TradeValue"))
        process_quote(code, name, "上市", open_p, high_p, low_p, close_p, change_val, shares, trade_value)

    for row in tpex_day:
        code = str(row.get("SecuritiesCompanyCode", "")).strip()
        name = str(row.get("CompanyName", "")).strip()
        close_p = safe_float(row.get("Close"))
        open_p = safe_float(row.get("Open"))
        high_p = safe_float(row.get("High"))
        low_p = safe_float(row.get("Low"))
        raw_chg = str(row.get("Change", "0")).strip()
        change_val = 0.0 if raw_chg.startswith("X") else safe_float(raw_chg)
        shares = safe_float(row.get("TradingShares"))
        trade_value = safe_float(row.get("TransactionAmount"))
        process_quote(code, name, "上櫃", open_p, high_p, low_p, close_p, change_val, shares, trade_value)

    print(f"[OK] Total merged Taiwan securities: {len(all_stocks)}")

    # 5. Market Breadth Statistics
    normal_stocks = [s for s in all_stocks if s["market"] != "ETF"]
    etf_stocks = [s for s in all_stocks if s["market"] == "ETF"]

    up_cnt = sum(1 for s in all_stocks if s["change"] > 0)
    down_cnt = sum(1 for s in all_stocks if s["change"] < 0)
    flat_cnt = len(all_stocks) - up_cnt - down_cnt
    limit_up = sum(1 for s in normal_stocks if s["changePct"] >= 9.5)
    limit_down = sum(1 for s in normal_stocks if s["changePct"] <= -9.5)
    total_tv_billion = round(sum(s["tradeValue"] for s in all_stocks), 2)

    breadth = {
        "total": len(all_stocks),
        "listedCount": sum(1 for s in all_stocks if s["market"] == "上市"),
        "otcCount": sum(1 for s in all_stocks if s["market"] == "上櫃"),
        "etfCount": len(etf_stocks),
        "up": up_cnt,
        "down": down_cnt,
        "flat": flat_cnt,
        "limitUp": limit_up,
        "limitDown": limit_down,
        "upRatio": round((up_cnt / max(up_cnt + down_cnt, 1)) * 100.0, 1),
        "totalTradeValueBillion": total_tv_billion,
    }

    # 6. Sector Heatmap (Normal stocks grouped by industry)
    sector_groups = defaultdict(list)
    for s in normal_stocks:
        sector_groups[s["sector"]].append(s)

    total_stock_tv = sum(s["tradeValue"] for s in normal_stocks) or 1.0
    sector_heatmap = []
    for sec_name, items in sector_groups.items():
        if len(items) < 3:
            continue
        sec_tv = sum(x["tradeValue"] for x in items)
        avg_chg = sum(x["changePct"] for x in items) / len(items)
        sec_up = sum(1 for x in items if x["change"] > 0)
        sec_down = sum(1 for x in items if x["change"] < 0)
        leader = max(items, key=lambda x: (x["tradeValue"] > 0.5, x["changePct"], x["tradeValue"]))
        sector_heatmap.append({
            "sector": sec_name,
            "count": len(items),
            "upCount": sec_up,
            "downCount": sec_down,
            "avgChangePct": round(avg_chg, 2),
            "tradeValueBillion": round(sec_tv, 2),
            "weightPct": round((sec_tv / total_stock_tv) * 100.0, 2),
            "leader": {
                "code": leader["code"],
                "name": leader["name"],
                "changePct": leader["changePct"],
            },
        })
    sector_heatmap.sort(key=lambda x: x["tradeValueBillion"], reverse=True)
    sector_heatmap = sector_heatmap[:24]

    # 7. Four Curated Institutional Lists (25~30 items each)
    # (A) AI Alpha Strong Buy List
    alpha_candidates = [
        s for s in normal_stocks
        if s["volLots"] >= 500 and s["price"] >= 15 and s["revYoY"] > 0
    ]
    if len(alpha_candidates) < 30:
        alpha_candidates = [s for s in normal_stocks if s["volLots"] >= 200 and s["price"] >= 10]
    alpha_buy = sorted(
        alpha_candidates,
        key=lambda x: (x["totalScore"], x["momentumScore"], x["tradeValue"]),
        reverse=True,
    )[:30]

    # (B) Hidden Gems (Value + High Growth Dark Horses)
    gem_candidates = [
        s for s in normal_stocks
        if s["revYoY"] > 15 and 8 <= s["pe"] <= 22 and (s["pb"] <= 0 or s["pb"] <= 4.5) and s["volLots"] >= 100
    ]
    if len(gem_candidates) < 25:
        gem_candidates = [
            s for s in normal_stocks
            if s["revYoY"] > 10 and 6 <= s["pe"] <= 25 and s["volLots"] >= 50
        ]
    hidden_gems = []
    for s in sorted(
        gem_candidates,
        key=lambda x: (x["valueGrowthScore"] * 0.65 + x["totalScore"] * 0.35, x["revYoY"]),
        reverse=True,
    )[:30]:
        item_copy = dict(s)
        gem_tags = list(item_copy["tags"])
        if "營收YoY高成長" not in gem_tags and "營收爆發" not in gem_tags:
            gem_tags.insert(0, "營收YoY高成長")
        if "低本益比黑馬" not in gem_tags:
            gem_tags.insert(1, "低本益比黑馬")
        item_copy["tags"] = gem_tags[:4]
        hidden_gems.append(item_copy)

    # (C) Dividend Vault (High-Yield Cash Cows: Quality Stocks + High-Dividend ETFs)
    div_stock_candidates = [
        s for s in normal_stocks
        if 5.0 <= s["yield"] <= 14.5 and 5.0 <= s["pe"] < 20 and s["revYoY"] >= -15 and s["volLots"] >= 150
    ]
    div_etf_candidates = [
        s for s in etf_stocks
        if s["yield"] >= 5.0 and s["volLots"] >= 500
    ]
    div_pool = sorted(
        div_stock_candidates,
        key=lambda x: (x["dividendScore"], x["yield"], x["volLots"]),
        reverse=True,
    )[:22] + sorted(
        div_etf_candidates,
        key=lambda x: (x["yield"], x["volLots"]),
        reverse=True,
    )[:8]
    dividend_vault = sorted(div_pool, key=lambda x: (x["dividendScore"], x["yield"]), reverse=True)[:30]

    # (D) Hot Taiwan ETFs (Balanced across Market Cap, High Dividend, Tech/Semi, Bonds)
    etf_by_cat = defaultdict(list)
    for e in etf_stocks:
        etf_by_cat[e.get("etfCategory", "主題型")].append(e)
    for cat in etf_by_cat:
        etf_by_cat[cat].sort(key=lambda x: (x["tradeValue"], x["volLots"]), reverse=True)

    hot_etfs_map = {}
    for cat, quota in (("市值型", 7), ("高股息", 9), ("科技半導體", 7), ("債券型", 7)):
        for e in etf_by_cat.get(cat, [])[:quota]:
            hot_etfs_map[e["code"]] = e
    # Fill up to 30 by highest tradeValue if needed
    for e in sorted(etf_stocks, key=lambda x: (x["tradeValue"], x["volLots"]), reverse=True):
        if len(hot_etfs_map) >= 30:
            break
        hot_etfs_map.setdefault(e["code"], e)
    hot_etfs = sorted(hot_etfs_map.values(), key=lambda x: (x["tradeValue"], x["volLots"]), reverse=True)[:30]

    # Sort all_stocks by totalScore desc, then tradeValue desc
    all_stocks.sort(key=lambda x: (x["totalScore"], x["tradeValue"]), reverse=True)

    updated_at = datetime.now(TW_TZ).strftime("%Y-%m-%d %H:%M:%S (台灣時間)")

    # Build sector list for screener dropdown
    all_sectors = sorted({s["sector"] for s in all_stocks if s["sector"]})

    market_summary = {
        "updatedAt": updated_at,
        "tradeDateRoc": trade_date_roc,
        "taiex": taiex,
        "globalMarkets": global_data,
        "breadth": breadth,
        "sectorHeatmap": sector_heatmap,
        "sectors": all_sectors,
        "picks": {
            "alphaBuy": alpha_buy,
            "hiddenGems": hidden_gems,
            "dividendVault": dividend_vault,
            "hotEtfs": hot_etfs,
        },
    }

    # Compact array for all_stocks.json (keeps all required fields while minimizing payload)
    compact_stocks = [
        {
            "code": s["code"],
            "name": s["name"],
            "market": s["market"],
            "exchange": s["exchange"],
            "sector": s["sector"],
            "etfCategory": s["etfCategory"],
            "price": s["price"],
            "change": s["change"],
            "changePct": s["changePct"],
            "volLots": s["volLots"],
            "tradeValue": s["tradeValue"],
            "pe": s["pe"],
            "pb": s["pb"],
            "yield": s["yield"],
            "estDividend": s["estDividend"],
            "revYoY": s["revYoY"],
            "revMoM": s["revMoM"],
            "totalScore": s["totalScore"],
            "valueGrowthScore": s["valueGrowthScore"],
            "dividendScore": s["dividendScore"],
            "momentumScore": s["momentumScore"],
            "rating": s["rating"],
            "tags": s["tags"],
        }
        for s in all_stocks
    ]

    os.makedirs("data", exist_ok=True)
    with open("data/market_summary.json", "w", encoding="utf-8") as f:
        json.dump(market_summary, f, ensure_ascii=False, separators=(",", ":"))

    with open("data/all_stocks.json", "w", encoding="utf-8") as f:
        json.dump(
            {"updatedAt": updated_at, "count": len(compact_stocks), "stocks": compact_stocks},
            f,
            ensure_ascii=False,
            separators=(",", ":"),
        )

    summary_kb = os.path.getsize("data/market_summary.json") / 1024
    all_kb = os.path.getsize("data/all_stocks.json") / 1024
    print(f"[DONE] data/market_summary.json ({summary_kb:.1f} KB)")
    print(f"[DONE] data/all_stocks.json ({all_kb:.1f} KB, {len(compact_stocks)} stocks)")
    print(
        f"  Listed={breadth['listedCount']}, OTC={breadth['otcCount']}, ETF={breadth['etfCount']} | "
        f"Up={breadth['up']}, Down={breadth['down']}, LimitUp={breadth['limitUp']}, LimitDown={breadth['limitDown']}"
    )
    print(
        f"  Lists -> alphaBuy:{len(alpha_buy)}, hiddenGems:{len(hidden_gems)}, "
        f"dividendVault:{len(dividend_vault)}, hotEtfs:{len(hot_etfs)}, sectors:{len(sector_heatmap)}"
    )


if __name__ == "__main__":
    main()
