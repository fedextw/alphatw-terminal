import json
import os
from datetime import datetime, timezone, timedelta
import numpy as np
import pandas as pd
import requests
import yfinance as yf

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

WATCHLIST = [
    {"code": "2330", "name": "台積電", "sector": "半導體", "theme": "AI 晶圓代工龍頭"},
    {"code": "2308", "name": "台達電", "sector": "電源散熱", "theme": "AI 伺服器電源與液冷"},
    {"code": "2382", "name": "廣達", "sector": "AI 伺服器", "theme": "雲端大廠伺服器主力"},
    {"code": "2317", "name": "鴻海", "sector": "電子代工", "theme": "AI 機櫃與電動車"},
    {"code": "3711", "name": "日月光投控", "sector": "半導體封測", "theme": "CoWoS 先進封裝受惠"},
    {"code": "2454", "name": "聯發科", "sector": "IC 設計", "theme": "邊緣 AI 與旗艦晶片"},
    {"code": "2881", "name": "富邦金", "sector": "金融保險", "theme": "壽險與銀行獲利龍頭"},
    {"code": "2412", "name": "中華電", "sector": "電信防禦", "theme": "高殖利率防禦核心"},
]


def safe_float(val, default=0.0):
    try:
        if val is None or val == "" or str(val).lower() == "nan":
            return default
        return round(float(val), 2)
    except Exception:
        return default


def fetch_twse_valuation():
    url = "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL"
    valuation_map = {}
    try:
        resp = requests.get(url, timeout=15)
        resp.raise_for_status()
        for row in resp.json():
            code = row.get("Code", "").strip()
            if code:
                valuation_map[code] = {
                    "pe": safe_float(row.get("PEratio")),
                    "yield": safe_float(row.get("DividendYield")),
                    "pb": safe_float(row.get("PBratio")),
                }
    except Exception as e:
        print(f"[警告] 證交所 OpenAPI 抓取失敗，改用預設估值: {e}")
    return valuation_map


def calc_rsi(series, period=14):
    delta = series.diff()
    gain = delta.clip(lower=0).rolling(window=period).mean()
    loss = (-delta.clip(upper=0)).rolling(window=period).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi = 100 - (100 / (1 + rs))
    return safe_float(rsi.iloc[-1], 50.0)


def fetch_quote_summary(symbol):
    df = yf.Ticker(symbol).history(period="10d", interval="1d")
    if df is None or len(df) < 2:
        return None
    close = float(df["Close"].iloc[-1])
    prev = float(df["Close"].iloc[-2])
    change = close - prev
    pct = (change / prev * 100) if prev else 0.0
    return {
        "price": round(close, 2),
        "change": round(change, 2),
        "changePct": round(pct, 2),
    }


def analyze_taiwan_stock(item, val_map, sox_pct):
    code = item["code"]
    ticker = yf.Ticker(f"{code}.TW")
    df = ticker.history(period="4mo", interval="1d")
    if df is None or len(df) < 20:
        return None

    df["MA5"] = df["Close"].rolling(5).mean()
    df["MA20"] = df["Close"].rolling(20).mean()
    df["MA60"] = df["Close"].rolling(60).mean()

    last = df.iloc[-1]
    prev = df.iloc[-2]
    price = round(float(last["Close"]), 2)
    change = round(price - float(prev["Close"]), 2)
    change_pct = round((change / float(prev["Close"])) * 100, 2)

    ma5 = safe_float(last["MA5"], price)
    ma20 = safe_float(last["MA20"], price)
    ma60 = safe_float(last["MA60"], ma20)
    rsi = calc_rsi(df["Close"])

    vol_now = float(last["Volume"])
    vol_avg5 = float(df["Volume"].tail(5).mean()) or 1.0
    vol_ratio = round(vol_now / vol_avg5, 2)

    twse_val = val_map.get(code, {})
    pe = twse_val.get("pe", 0.0)
    div_yield = twse_val.get("yield", 0.0)
    pb = twse_val.get("pb", 0.0)

    score_fund = 65
    if 0 < pe <= 22:
        score_fund += 18
    elif 22 < pe <= 35:
        score_fund += 10
    if div_yield >= 3.5:
        score_fund += 12
    elif div_yield >= 2.0:
        score_fund += 6
    score_fund = min(98, score_fund)

    score_tech = 50
    if price > ma5:
        score_tech += 12
    if price > ma20:
        score_tech += 15
    if ma5 > ma20:
        score_tech += 10
    if 45 <= rsi <= 68:
        score_tech += 10
    elif rsi > 75:
        score_tech -= 10
    score_tech = max(30, min(98, score_tech))

    ret_5d = ((price / float(df["Close"].iloc[-6])) - 1) * 100 if len(df) >= 6 else 0
    score_mom = 60 + (10 if vol_ratio >= 1.1 else 0) + (12 if ret_5d > 0 else -8)
    score_mom = max(35, min(95, int(score_mom)))

    is_tech = item["sector"] in ["半導體", "AI 伺服器", "電源散熱", "電子代工", "半導體封測", "IC 設計"]
    score_global = 75 + (10 if (is_tech and sox_pct >= 0) else (-6 if is_tech else 5))
    score_global = max(40, min(96, score_global))

    daily_vol = float(df["Close"].pct_change().tail(20).std() * 100)
    score_risk = max(45, min(95, int(95 - daily_vol * 10)))

    total_score = round(
        score_fund * 0.30
        + score_tech * 0.25
        + score_mom * 0.15
        + score_global * 0.15
        + score_risk * 0.15,
        1,
    )

    if total_score >= 82:
        rating = "強力買進"
    elif total_score >= 73:
        rating = "逢低買進"
    elif total_score >= 62:
        rating = "區間持有"
    else:
        rating = "暫時觀望"

    buy_low = round(min(price, ma20) * 0.97, 1)
    buy_high = round(price * 1.01, 1)
    stop_loss = round(min(ma20, ma60) * 0.94, 1)
    target_price = round(price * (1.15 if total_score >= 80 else 1.10), 1)
    rr_ratio = round((target_price - price) / max(price - stop_loss, 1.0), 2)

    recent = df.tail(20)
    history = [
        {
            "date": idx.strftime("%m/%d"),
            "close": round(float(r["Close"]), 2),
            "ma5": safe_float(r["MA5"], float(r["Close"])),
            "ma20": safe_float(r["MA20"], float(r["Close"])),
        }
        for idx, r in recent.iterrows()
    ]

    return {
        "code": code,
        "name": item["name"],
        "sector": item["sector"],
        "theme": item["theme"],
        "price": price,
        "change": change,
        "changePct": change_pct,
        "pe": pe,
        "yield": div_yield,
        "pb": pb,
        "ma5": ma5,
        "ma20": ma20,
        "rsi": rsi,
        "volRatio": vol_ratio,
        "totalScore": total_score,
        "rating": rating,
        "scores": {
            "fundamental": score_fund,
            "technical": score_tech,
            "momentum": score_mom,
            "global": score_global,
            "risk": score_risk,
        },
        "strategy": {
            "buyZone": f"{buy_low} ~ {buy_high}",
            "targetPrice": target_price,
            "stopLoss": stop_loss,
            "rrRatio": rr_ratio,
        },
        "history": history,
    }


def main():
    print("開始更新全球與台股數據...")
    global_data = []
    sox_pct = 0.0
    for g in GLOBAL_SYMBOLS:
        q = fetch_quote_summary(g["symbol"])
        if q:
            if g["symbol"] == "^SOX":
                sox_pct = q["changePct"]
            global_data.append({**g, **q})

    taiex_df = yf.Ticker("^TWII").history(period="2mo", interval="1d")
    taiex_df["MA5"] = taiex_df["Close"].rolling(5).mean()
    taiex_df["MA20"] = taiex_df["Close"].rolling(20).mean()
    taiex_last = taiex_df.iloc[-1]
    taiex_prev = taiex_df.iloc[-2]
    taiex = {
        "price": round(float(taiex_last["Close"]), 2),
        "change": round(float(taiex_last["Close"] - taiex_prev["Close"]), 2),
        "changePct": round(float((taiex_last["Close"] / taiex_prev["Close"] - 1) * 100), 2),
        "history": [
            {
                "date": idx.strftime("%m/%d"),
                "close": round(float(r["Close"]), 2),
                "ma5": safe_float(r["MA5"], float(r["Close"])),
                "ma20": safe_float(r["MA20"], float(r["Close"])),
            }
            for idx, r in taiex_df.tail(25).iterrows()
        ],
    }

    val_map = fetch_twse_valuation()
    stocks = []
    for item in WATCHLIST:
        res = analyze_taiwan_stock(item, val_map, sox_pct)
        if res:
            stocks.append(res)

    stocks.sort(key=lambda x: x["totalScore"], reverse=True)

    output = {
        "updatedAt": datetime.now(TW_TZ).strftime("%Y-%m-%d %H:%M:%S (台灣時間)"),
        "taiex": taiex,
        "globalMarkets": global_data,
        "stocks": stocks,
    }

    os.makedirs("data", exist_ok=True)
    with open("data/market_data.json", "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
    print(f"更新完成！共寫入 {len(stocks)} 檔台股資料。")


if __name__ == "__main__":
    main()
