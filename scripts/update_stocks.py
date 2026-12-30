import copy
import csv
import io
import json
import math
import os
import re
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone, timedelta

import numpy as np
import pandas as pd
import requests
import urllib3
import yfinance as yf

if __package__:
    from .market_publication import check_market_publication, market_trade_date, quote_update_error
    from .screen_filters import MIN_AVG_VOLUME_LOTS, PRESETS, evaluate as evaluate_screen
    from .screen_history import coverage as history_coverage
    from .screen_history import load as load_screen_history
    from .screen_history import fundamental_counts, metrics_for, record_institutional, record_prices, record_revenue, save as save_screen_history
    from .mops_history import sync_statement_history
    from .chip_sources import (
        fill_inst_from_cache,
        fill_margin_from_cache,
        iso_or_none,
        merge_inst_maps,
        parse_t86_payload,
        parse_tpex_daily_quotes,
        parse_tpex_inst_payload,
        parse_twse_mi_index,
        parse_twse_stock_day_csv,
        preserve_cached_data_dates,
        quote_rows_date,
        recent_weekdays,
        resolve_inst_flow_date,
        tpex_daily_quotes_status,
        tpex_quotes_need_refresh,
        twse_mi_index_status,
        twse_quotes_need_refresh,
    )
else:
    from market_publication import check_market_publication, market_trade_date, quote_update_error
    from screen_filters import MIN_AVG_VOLUME_LOTS, PRESETS, evaluate as evaluate_screen
    from screen_history import coverage as history_coverage
    from screen_history import load as load_screen_history
    from screen_history import fundamental_counts, metrics_for, record_institutional, record_prices, record_revenue, save as save_screen_history
    from mops_history import sync_statement_history
    from chip_sources import (
        fill_inst_from_cache,
        fill_margin_from_cache,
        iso_or_none,
        merge_inst_maps,
        parse_t86_payload,
        parse_tpex_daily_quotes,
        parse_tpex_inst_payload,
        parse_twse_mi_index,
        parse_twse_stock_day_csv,
        preserve_cached_data_dates,
        quote_rows_date,
        recent_weekdays,
        resolve_inst_flow_date,
        tpex_daily_quotes_status,
        tpex_quotes_need_refresh,
        twse_mi_index_status,
        twse_quotes_need_refresh,
    )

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

US_CHAIN_SYMBOLS = [
    {"symbol": "TSM", "name": "台積電 ADR", "role": "晶圓代工風向球"},
    {"symbol": "NVDA", "name": "輝達 NVIDIA", "role": "AI GPU 算力龍頭"},
    {"symbol": "AVGO", "name": "博通 Broadcom", "role": "ASIC 與光通訊晶片"},
    {"symbol": "AMD", "name": "超微 AMD", "role": "AI 加速器與伺服器 CPU"},
    {"symbol": "AAPL", "name": "蘋果 Apple", "role": "消費電子與蘋概鏈"},
    {"symbol": "MSFT", "name": "微軟 Microsoft", "role": "雲端資本支出指標"},
    {"symbol": "SMCI", "name": "美超微 SMCI", "role": "AI 機櫃與液冷指標"},
]

SUPPLY_CHAIN_THEMES = [
    {
        "name": "AI 伺服器",
        "desc": "受惠北美雲端大廠 GPU 機櫃出貨與資本支出擴張",
        "drivers": ["NVDA", "SMCI", "MSFT"],
        "codes": ["2382", "3231", "6669", "2317", "2356", "2376"],
    },
    {
        "name": "CoWoS 先進封裝",
        "desc": "連動台積電先進製程產能與封測設備擴張動能",
        "drivers": ["TSM", "NVDA", "AMD"],
        "codes": ["2330", "3711", "3131", "3583", "6187", "2449"],
    },
    {
        "name": "CPO 矽光子",
        "desc": "高速光傳輸與共同封裝光學（800G/1.6T）概念股",
        "drivers": ["AVGO", "NVDA", "TSM"],
        "codes": ["3163", "3363", "3450", "6442", "4979", "3081"],
    },
    {
        "name": "液冷散熱",
        "desc": "高功耗 AI 機櫃液冷板、CDU 與電源散熱關鍵鏈",
        "drivers": ["NVDA", "SMCI", "AVGO"],
        "codes": ["3017", "3324", "2308", "3653", "2421", "8996"],
    },
    {
        "name": "重電綠能",
        "desc": "受惠北美電網更新與 AI 資料中心電力基礎建設",
        "drivers": ["MSFT", "NVDA", "AAPL"],
        "codes": ["1519", "1513", "1503", "1504", "1514", "6806"],
    },
    {
        "name": "金融高息",
        "desc": "穩健獲利與高配息防禦核心，連動美債殖利率與道瓊",
        "drivers": ["AAPL", "MSFT"],
        "codes": ["2881", "2882", "2891", "2886", "2884", "2890"],
    },
]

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

ETF_META_MAP = {
    "0050": {"cat": "市值型", "yield": 3.1, "trait": "追蹤台灣前 50 大權值股，台積電核心配置，最貼近大盤長期複利", "audience": "核心市值配置、長期定期定額與追求資本成長族"},
    "006208": {"cat": "市值型", "yield": 2.9, "trait": "追蹤台灣 50 指數且內扣費用較低，與 0050 高度連動", "audience": "重視低費用率、長期買進持有（Buy & Hold）小資族"},
    "00692": {"cat": "市值型", "yield": 4.2, "trait": "納入公司治理評鑑篩選前百大權值股，兼顧市值與配息", "audience": "偏好大型權值且希望略高配息的穩健配置族"},
    "00850": {"cat": "市值型", "yield": 4.5, "trait": "ESG 永續篩選且設單一成分股 30% 上限，降低單股過度集中", "audience": "想參與大盤成長但希望分散單一權值風險者"},
    "00922": {"cat": "市值型", "yield": 4.8, "trait": "低碳轉型市值型，納入金融與科技龍頭且股價親民", "audience": "小資定期定額、兼顧成長與溫和現金流投資人"},
    "00923": {"cat": "市值型", "yield": 4.6, "trait": "聚焦台股低碳龍頭 50 強，科技權重高且具成長動能", "audience": "看好半導體與低碳產業趨勢的中長期投資人"},
    "00905": {"cat": "市值型", "yield": 5.2, "trait": "Smart Beta 多因子選股（價值/品質/動能）貼近大盤", "audience": "想以量化因子強化市值型報酬的進階配置族"},
    "0056": {"cat": "高股息", "yield": 8.4, "trait": "老牌高息代表，預測未來一年高殖利率 50 檔成分股、季配息", "audience": "重視長年配息紀錄、追求穩定季領股息現金流族"},
    "00878": {"cat": "高股息", "yield": 7.8, "trait": "ESG 結合過去 3 年平均高息、金融與電腦週邊均衡、波動較低", "audience": "存股新手、退休現金流與偏好低波動領息族"},
    "00919": {"cat": "高股息", "yield": 9.8, "trait": "精準鎖定已宣告高股利與高配息動能族群，季配息率亮眼", "audience": "追求高現金殖利率、能承受科技景氣循環波動者"},
    "00929": {"cat": "高股息", "yield": 7.2, "trait": "首檔 100% 聚焦科技電子股之月配息高股息 ETF", "audience": "需要每月現金流並看好科技產業長線獲利者"},
    "00713": {"cat": "高股息", "yield": 8.1, "trait": "高息結合低波動與基本面篩選，空頭防禦力表現突出", "audience": "重視抗跌防禦、追求高夏普值（風險調整報酬）族"},
    "00915": {"cat": "高股息", "yield": 9.2, "trait": "高股息搭配獲利品質與下行風險濾網，兼顧息收與價差", "audience": "追求股息與總報酬並重的策略型存股族"},
    "00918": {"cat": "高股息", "yield": 9.5, "trait": "結合高股息與歷史填息率雙篩選，強調實質填息表現", "audience": "在意填息效率、不想賺了股息賠了價差的領息族"},
    "00940": {"cat": "高股息", "yield": 5.8, "trait": "巴菲特價值投資選股邏輯結合月配息，發行價親民好入手", "audience": "小額月月存股、偏好低本益比價值選股族"},
    "00939": {"cat": "高股息", "yield": 5.6, "trait": "依台股除權息淡旺季動態調權的月配息高息策略", "audience": "偏好月配現金流與策略性換股的存股族"},
    "00900": {"cat": "高股息", "yield": 7.5, "trait": "一年三次換股貼近實際除息旺季，息收參與度高", "audience": "積極參與除息行情的高息策略型投資人"},
    "00934": {"cat": "高股息", "yield": 7.1, "trait": "除息旺季搶高息、淡季轉成長之月配息雙模式策略", "audience": "希望兼具領息與成長彈性的策略型存股族"},
    "00936": {"cat": "高股息", "yield": 6.8, "trait": "聚焦台灣中小型永續高息股，月配息且與大型權值低重疊", "audience": "已有大型權值 ETF、想補強中小型高息配置者"},
    "00701": {"cat": "高股息", "yield": 6.2, "trait": "金融與傳產高息防禦比重高、波動溫和", "audience": "保守防禦型存股族"},
    "00946": {"cat": "高股息", "yield": 6.5, "trait": "納入外資認同度篩選的科技高股息月配 ETF", "audience": "看好外資青睞科技股並想月月領息族"},
    "00944": {"cat": "高股息", "yield": 6.0, "trait": "高息結合股價動能雙因子篩選，降低成分股重疊度", "audience": "想分散傳統高息 ETF 重疊持股的策略配置族"},
    "00932": {"cat": "高股息", "yield": 6.6, "trait": "永續高股息篩選，兼顧 ESG 評分與穩定配息", "audience": "偏好永續主題的穩健領息族"},
    "00731": {"cat": "高股息", "yield": 6.4, "trait": "高息低波動策略，金融電信防禦配置扎實", "audience": "追求低波動現金流的保守型存股族"},
    "00881": {"cat": "科技半導體", "yield": 4.5, "trait": "鎖定台股 5G、AI 與半導體國家隊 30 強，成長彈性高", "audience": "看好台灣 AI 與科技供應鏈的積極成長族"},
    "00891": {"cat": "科技半導體", "yield": 7.2, "trait": "純度最高的台灣半導體供應鏈季配 ETF", "audience": "聚焦半導體景氣循環、兼顧季配息之成長投資人"},
    "00892": {"cat": "科技半導體", "yield": 4.8, "trait": "台灣半導體精選 30 強，涵蓋 IC 設計、代工與封測", "audience": "想一站布局台灣半導體核心鏈的趨勢投資人"},
    "00927": {"cat": "科技半導體", "yield": 6.8, "trait": "結合半導體產業與高息篩選，兼顧科技爆發力與季配息", "audience": "想同時掌握半導體成長與現金流的平衡投資人"},
    "0052": {"cat": "科技半導體", "yield": 2.4, "trait": "台積電權重最高之科技龍頭 ETF，攻勢凌厲", "audience": "重押台積電與台灣科技龍頭的積極成長族"},
    "00830": {"cat": "科技半導體", "yield": 1.8, "trait": "追蹤美國費城半導體指數（NVDA/AVGO/AMD/TSM）", "audience": "想直接參與全球 AI 晶片龍頭成長的跨境配置族"},
    "00757": {"cat": "科技半導體", "yield": 0.0, "trait": "精選美國十大科技巨頭（FANG+），高爆發高波動", "audience": "高風險承受度、純粹追求美股科技資本利得族"},
    "00935": {"cat": "科技半導體", "yield": 3.5, "trait": "以研發費用比率篩選台股高創新科技領袖", "audience": "重視企業研發護城河的中長線成長型投資人"},
    "00947": {"cat": "科技半導體", "yield": 3.8, "trait": "聚焦台灣 IC 設計高毛利族群，彈性大", "audience": "看好 AI 邊緣運算與 IC 設計波段動能者"},
    "00904": {"cat": "科技半導體", "yield": 5.0, "trait": "精選台灣前 30 大半導體龍頭企業、季配息", "audience": "偏好大型半導體龍頭的策略配置族"},
    "00679B": {"cat": "債券型", "yield": 4.6, "trait": "美國 20 年以上長期公債，具股債避險與降息資本利得空間", "audience": "資產配置避險、等待利率下行波段與穩健領債息族"},
    "00687B": {"cat": "債券型", "yield": 4.7, "trait": "美國 20 年以上長天期公債，流動性佳且折溢價收斂穩定", "audience": "股債平衡配置、重視低溢價防禦的穩健投資人"},
    "00937B": {"cat": "債券型", "yield": 5.9, "trait": "ESG 長天期投資等級公司債、月配息，票面息率具吸引力", "audience": "追求穩定月領高債息、分散股市波動的現金流族"},
    "00720B": {"cat": "債券型", "yield": 5.4, "trait": "長天期投資級公司債季配 ETF，息收穩健", "audience": "偏好投資級企業債收益的穩健配置族"},
    "00751B": {"cat": "債券型", "yield": 5.3, "trait": "AAA 至 A 級優質公司債，信評高、違約風險低", "audience": "重視本金安全性與穩健配息的防禦投資人"},
    "00772B": {"cat": "債券型", "yield": 5.2, "trait": "高評級長天期投資級公司債月配息代表", "audience": "追求每月穩定債息的退休／現金流配置族"},
    "00933B": {"cat": "債券型", "yield": 5.4, "trait": "聚焦全球大型金融機構 10 年以上債券、月配息", "audience": "看好大型金融債信用穩健與月領債息族"},
    "00740B": {"cat": "債券型", "yield": 5.5, "trait": "全球電信與企業投資級債券，息收具防禦力", "audience": "追求股債分散的穩健型投資人"},
    "00764B": {"cat": "債券型", "yield": 4.5, "trait": "25 年以上超長天期美債，對利率敏感度高", "audience": "看準降息循環、進行長債波段避險配置者"},
    "00795B": {"cat": "債券型", "yield": 4.6, "trait": "美國 20 年期以上公債，交易量活絡", "audience": "股債資產配置與避險防禦族"},
    "00948B": {"cat": "債券型", "yield": 5.8, "trait": "優化殖利率之投資級公司債月配息策略", "audience": "追求較高債息月領現金流的穩健族"},
    "00953B": {"cat": "債券型", "yield": 7.6, "trait": "非投資等級債（高收益債）月配息，票息率突出但波動略高", "audience": "能承受信用利差波動、追求高債息現金流投資人"},
    "00712": {"cat": "高股息", "yield": 8.0, "trait": "美國不動產抵押貸款 REITs 季配息，高殖利率特色", "audience": "想分散台股單一市場、配置海外高息資產者"},
}

def get_etf_profile(code, name, cat):
    meta = ETF_META_MAP.get(code)
    group = "市值型" if cat == "市值型" else "高股息／策略型"
    if meta and meta.get("trait"):
        return group, meta["trait"], meta["audience"]
    if cat == "市值型":
        return "市值型", "追蹤台股大型權值與市值加權結構，貼近大盤長期成長", "長期定期定額、核心市值配置投資人"
    if cat == "高股息":
        return "高股息／策略型", "篩選高現金股利與配息穩定標的，強化現金流回報", "存股領息、打造被動現金流族群"
    if cat == "科技半導體":
        return "高股息／策略型", "聚焦科技、AI 與半導體產業主題，具備波段成長動能", "看好科技趨勢、可承受較高波動的成長型投資人"
    if cat == "債券型":
        return "高股息／策略型", "配置長天期公債或投資等級債，提供債息與股債避險功能", "重視資產防禦與穩定債息之股債平衡配置族"
    return "高股息／策略型", "特定產業或策略因子選股 ETF，適合衛星部位搭配", "已有核心配置、欲增添主題彈性的進階投資人"

NORMAL_STOCK_RE = re.compile(r"^[1-9]\d{3}$")
ETF_CODE_RE = re.compile(r"^00\d{2,4}[A-Z]?$")
HTTP_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
}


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
    v = round(safe_float(val, default), digits)
    if math.isnan(v) or math.isinf(v):
        return default
    return v


def sanitize_json(obj, counter=None):
    """Recursively replace any NaN/Inf floats with 0.0 so JSON is strictly RFC 8259 valid."""
    if counter is None:
        counter = [0]
    if isinstance(obj, float):
        if math.isnan(obj) or math.isinf(obj):
            counter[0] += 1
            return 0.0
        return obj
    if isinstance(obj, dict):
        return {k: sanitize_json(v, counter) for k, v in obj.items()}
    if isinstance(obj, list):
        return [sanitize_json(v, counter) for v in obj]
    return obj


def roc_to_iso(roc_str):
    s = re.sub(r"\D", "", str(roc_str or ""))
    if len(s) == 7:
        y = int(s[:3]) + 1911
        return f"{y}-{s[3:5]}-{s[5:7]}"
    if len(s) == 8:
        return f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    return str(roc_str or "")


def fetch_raw_text(session, url, label, timeout=(10, 25), retries=3):
    last_err = None
    # requests.Session is not thread-safe; this pipeline fetches many URLs concurrently.
    for attempt in range(1, retries + 1):
        for verify_ssl in (True, False):
            try:
                resp = requests.get(url, headers=HTTP_HEADERS, timeout=timeout, verify=verify_ssl)
                resp.raise_for_status()
                raw = resp.content or b""
                encoding = str(resp.headers.get("Content-Encoding") or "").lower()
                expected = resp.headers.get("Content-Length")
                if expected and not encoding:
                    try:
                        expected_len = int(expected)
                    except ValueError:
                        expected_len = 0
                    if expected_len and len(raw) < expected_len:
                        raise IOError(f"truncated body {len(raw)}/{expected_len} bytes")
                text = raw.decode("utf-8-sig", errors="replace")
                if not text.strip():
                    raise IOError("empty body")
                return text
            except requests.exceptions.SSLError as e:
                last_err = e
                if verify_ssl:
                    continue
            except Exception as e:
                last_err = e
                break
        if attempt < retries:
            sleep_sec = min(6.0, 1.2 * attempt)
            print(f"[RETRY] {label} attempt {attempt}/{retries} failed ({last_err}); retrying in {sleep_sec}s...", flush=True)
            time.sleep(sleep_sec)
    print(f"[WARN] {label}: all {retries} attempts failed ({last_err})", flush=True)
    return None


def load_previous_cache():
    """Load previous valid JSON outputs as fallback cache if any external API temporarily fails."""
    prev_summary = {}
    prev_stocks_by_code = {}
    try:
        if os.path.exists("data/market_summary.json"):
            with open("data/market_summary.json", "r", encoding="utf-8") as f:
                prev_summary = json.load(f) or {}
    except Exception as e:
        print(f"[WARN] Could not read previous market_summary.json cache: {e}")
    try:
        if os.path.exists("data/all_stocks.json"):
            with open("data/all_stocks.json", "r", encoding="utf-8") as f:
                raw_all = json.load(f) or {}
                for st in raw_all.get("stocks", []):
                    if st.get("code"):
                        prev_stocks_by_code[st["code"]] = st
    except Exception as e:
        print(f"[WARN] Could not read previous all_stocks.json cache: {e}")
    return prev_summary, prev_stocks_by_code


def compute_market_regime(taiex, global_data, breadth):
    """Compute TAIEX position level and institutional suggested equity exposure."""
    candles = taiex.get("candles") or []
    price = float(taiex.get("price") or 0)
    last_c = candles[-1] if candles else {}
    ma20 = float(last_c.get("ma20") or price)
    ma60 = float(last_c.get("ma60") or ma20)
    g_map = {g["symbol"]: g for g in (global_data or [])}
    vix = float(g_map.get("^VIX", {}).get("price") or 18.0)
    up_ratio = float(breadth.get("upRatio") or 50.0)

    above_ma20 = price >= ma20 if ma20 > 0 else True
    above_ma60 = price >= ma60 if ma60 > 0 else True
    bias20 = round(((price / ma20) - 1.0) * 100.0, 2) if ma20 > 0 else 0.0

    if above_ma20 and above_ma60 and vix < 20 and up_ratio >= 50:
        level = "多頭強勢位階"
        exposure_pct = 80
        exposure_range = "75% ~ 85%"
        stance = "積極偏多"
        guidance = "大盤站穩月線與季線且 VIX 穩定，建議核心持股 75%~85%，保留 15%~25% 機動現金因應短線震盪。"
    elif above_ma60 and vix < 25:
        level = "偏多震盪位階"
        exposure_pct = 65
        exposure_range = "60% ~ 70%"
        stance = "逢回分批布局"
        guidance = "中期季線架構仍偏多，但短線震盪或 VIX 偏高；建議維持 60%~70% 持股，於月線附近分 3 批低接，不追高乖離過大個股。"
    elif above_ma20 or above_ma60:
        level = "高檔警戒／區間整理"
        exposure_pct = 50
        exposure_range = "45% ~ 55%"
        stance = "均衡防禦"
        guidance = "市場波動升溫（VIX 偏高或騰落分歧），建議將持股水位控管在 45%~55%，拉高高殖利率防禦股與 ETF 比重。"
    else:
        level = "弱勢防禦位階"
        exposure_pct = 35
        exposure_range = "25% ~ 40%"
        stance = "現金為王・嚴守停損"
        guidance = "加權指數跌破月線與季線，建議將持股降至 25%~40%，保留充裕現金等待大盤止穩與大戶低檔承接訊號。"

    return {
        "level": level,
        "stance": stance,
        "suggestedExposurePct": exposure_pct,
        "suggestedExposureRange": exposure_range,
        "taiexMa20": round(ma20, 2),
        "taiexMa60": round(ma60, 2),
        "bias20Pct": bias20,
        "vix": round(vix, 2),
        "guidance": guidance,
    }


def _json_payload_size(data):
    if isinstance(data, list):
        return len(data)
    if isinstance(data, dict):
        size = len(data.get("data") or [])
        if not size and data.get("tables"):
            size = sum(len(table.get("data") or []) for table in data.get("tables") or [])
        return size
    return 0


def fetch_json_payload(session, url, label, timeout=(10, 25), retries=3):
    last_err = None
    for attempt in range(1, retries + 1):
        txt = fetch_raw_text(session, url, label, timeout=timeout, retries=1)
        if not txt:
            last_err = "empty response"
        else:
            try:
                data = json.loads(txt)
            except Exception as e:
                last_err = f"JSON parse error ({e})"
                data = None
            else:
                if isinstance(data, dict) and (data.get("cloudflare_error") or data.get("error_code")):
                    last_err = f"cloudflare {data.get('status') or data.get('error_code')}"
                    data = None
                else:
                    print(f"[OK] {label}: {_json_payload_size(data)} rows")
                    return data
        if attempt < retries:
            sleep_sec = min(6.0, 1.2 * attempt)
            print(f"[RETRY] {label} attempt {attempt}/{retries} failed ({last_err}); retrying in {sleep_sec}s...", flush=True)
            time.sleep(sleep_sec)
    print(f"[WARN] {label}: all {retries} attempts failed ({last_err})", flush=True)
    return None


TDCC_URLS = (
    "https://opendata.tdcc.com.tw/getOD.ashx?id=1-5",
    "https://openapi.tdcc.com.tw/v1/opendata/1-5",
    "https://smart.tdcc.com.tw/opendata/getOD.ashx?id=1-5",
)


def tdcc_table(text):
    body = (text or "").lstrip("\ufeff").strip()
    if not body:
        return []
    if body[0] in "[{":
        data = json.loads(body)
        if isinstance(data, dict):
            data = data.get("data") or []
        rows = []
        for item in data:
            rows.append([
                str(item.get("資料日期") or item.get("\ufeff資料日期") or ""),
                str(item.get("證券代號") or ""),
                str(item.get("持股分級") or ""),
                str(item.get("人數") or "0"),
                str(item.get("股數") or "0"),
                str(item.get("占集保庫存數比例%") or "0"),
            ])
        return rows
    reader = csv.reader(io.StringIO(body))
    next(reader, None)
    return list(reader)


def fetch_tdcc_dispersion(session):
    txt = ""
    for url in TDCC_URLS:
        txt = fetch_raw_text(session, url, "TDCC Equity Dispersion (1-5)", timeout=(6, 18), retries=2) or ""
        if txt:
            break
    tdcc_map = {}
    tdcc_date = ""
    rows = tdcc_table(txt)
    if not rows:
        return tdcc_map, tdcc_date

    tmp = defaultdict(lambda: {"m400": 0.0, "m1000": 0.0, "holders": 0})
    for row in rows:
        if len(row) < 6:
            continue
        dt = row[0].strip()
        if not tdcc_date and dt:
            tdcc_date = dt
        code = row[1].strip()
        if not (NORMAL_STOCK_RE.match(code) or ETF_CODE_RE.match(code)):
            continue
        level = row[2].strip()
        people = int(safe_float(row[3], 0))
        pct = safe_float(row[5], 0.0)
        if level in ("12", "13", "14", "15"):
            tmp[code]["m400"] += pct
        if level == "15":
            tmp[code]["m1000"] = pct
        elif level == "17":
            tmp[code]["holders"] = people

    for code, v in tmp.items():
        tdcc_map[code] = {
            "major400Pct": round(min(100.0, v["m400"]), 2),
            "major1000Pct": round(min(100.0, v["m1000"]), 2),
            "shareholders": v["holders"],
        }
    tdcc_date = roc_to_iso(tdcc_date) if tdcc_date else ""
    print(f"[OK] TDCC Dispersion parsed: {len(tdcc_map)} securities (date={tdcc_date})")
    return tdcc_map, tdcc_date


def _as_quote_rows(payload):
    return payload if isinstance(payload, list) else []


def published_twse_close_date(today):
    """Return the latest known completed session from the published data and calendar."""
    known = []
    try:
        with open("data/market_summary.json", "r", encoding="utf-8") as f:
            summary = json.load(f)
        health = summary.get("dataHealth") or {}
        src = (health.get("sources") or {}).get("twseQuotes") or {}
        published = market_trade_date(src.get("sourceTradeDate") or health.get("tradeDate"))
        if published:
            known.append(published)
    except (OSError, ValueError, TypeError, AttributeError):
        pass

    holidays = set()
    try:
        with open("assets/data-lamp.js", "r", encoding="utf-8") as f:
            text = f.read()
        block = text.split("const HOLIDAYS = new Set([", 1)[1].split("]);", 1)[0]
        holidays = set(re.findall(r"20\d{2}-\d{2}-\d{2}", block))
    except (OSError, IndexError):
        pass
    cursor = today - timedelta(days=1)
    for _ in range(20):
        if cursor.weekday() < 5 and cursor.isoformat() not in holidays:
            known.append(cursor)
            break
        cursor -= timedelta(days=1)
    return max(known) if known else None


def fetch_twse_daily_quotes(session):
    """Prefer a dated TWSE close file when OpenAPI STOCK_DAY_ALL is still on the prior session.

    Walk backward only after a newer weekday is confirmed to have no session.
    A timeout or truncated download must not be replaced by an older trading day.
    """
    now_tw = datetime.now(TW_TZ)
    today = now_tw.date()
    openapi_rows = _as_quote_rows(fetch_json_payload(
        session,
        "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL",
        "TWSE STOCK_DAY_ALL",
        timeout=(10, 25),
        retries=3,
    ))
    if not twse_quotes_need_refresh(openapi_rows, today, now_tw.hour):
        # 凌晨及開盤前也不能接受比上一交易日更早的完整清單。
        if now_tw.hour < 15:
            expected = published_twse_close_date(today)
            current = quote_rows_date(openapi_rows)
            if expected and current and current < expected:
                print(
                    f"[WARN] TWSE OpenAPI {current} older than expected close {expected}; "
                    "requesting dated official close",
                    flush=True,
                )
                candidates = []
                if current < expected:
                    candidates.append(expected)
                for day in candidates:
                    for attempt in range(2):
                        payload = fetch_json_payload(
                            session,
                            f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&date={day.strftime('%Y%m%d')}&type=ALLBUT0999",
                            f"TWSE MI_INDEX {day.isoformat()}",
                            timeout=(10, 45),
                            retries=2,
                        )
                        status, rows = twse_mi_index_status(payload)
                        if status == "ok" and len(rows) >= 500 and quote_rows_date(rows) == day:
                            print(f"[OK] TWSE quotes recovered from MI_INDEX ({day}, {len(rows)} rows)", flush=True)
                            return rows
                csv_text = fetch_raw_text(
                    session,
                    "https://www.twse.com.tw/exchangeReport/STOCK_DAY_ALL?response=open_data",
                    "TWSE STOCK_DAY_ALL CSV",
                    timeout=(10, 45),
                    retries=2,
                )
                csv_rows = parse_twse_stock_day_csv(csv_text)
                csv_day = quote_rows_date(csv_rows)
                if len(csv_rows) >= 500 and csv_day and expected <= csv_day <= today:
                    return csv_rows
        return openapi_rows

    csv_text = fetch_raw_text(
        session,
        "https://www.twse.com.tw/exchangeReport/STOCK_DAY_ALL?response=open_data",
        "TWSE STOCK_DAY_ALL CSV",
        timeout=(10, 45),
        retries=3,
    )
    csv_rows = parse_twse_stock_day_csv(csv_text)
    csv_date = quote_rows_date(csv_rows)
    openapi_date = quote_rows_date(openapi_rows)
    if csv_rows and csv_date and (not openapi_date or csv_date >= openapi_date) and not twse_quotes_need_refresh(csv_rows, today, now_tw.hour):
        print(f"[OK] TWSE quotes switched to CSV close file ({csv_date}, {len(csv_rows)} rows)", flush=True)
        return csv_rows

    for day in recent_weekdays(today, lookback=4):
        payload = fetch_json_payload(
            session,
            f"https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?response=json&date={day.strftime('%Y%m%d')}&type=ALLBUT0999",
            f"TWSE MI_INDEX {day.isoformat()}",
            timeout=(10, 45),
            retries=3,
        )
        status, mi_rows = twse_mi_index_status(payload)
        if status == "fail":
            print(
                f"[WARN] TWSE MI_INDEX {day.isoformat()} could not be confirmed; "
                "not falling back to an older session",
                flush=True,
            )
            break
        if status == "empty":
            continue
        mi_date = quote_rows_date(mi_rows)
        if mi_rows and mi_date and (not openapi_date or mi_date >= openapi_date):
            print(f"[OK] TWSE quotes switched to MI_INDEX ({mi_date}, {len(mi_rows)} rows)", flush=True)
            return mi_rows
        break
    if openapi_rows and not twse_quotes_need_refresh(openapi_rows, today, now_tw.hour):
        return openapi_rows
    if csv_rows and csv_date and not twse_quotes_need_refresh(csv_rows, today, now_tw.hour):
        return csv_rows
    # After the close, a stale OpenAPI/CSV file is worse than keeping the published cache.
    if today.weekday() < 5 and now_tw.hour >= 15:
        print("[WARN] TWSE quotes: newer session unconfirmed; keeping previous cache", flush=True)
        return []
    return openapi_rows or csv_rows


def fetch_tpex_daily_quotes(session):
    """Latest TPEx close quotes from daily_close_quotes / dailyQuotes.

    tpex_mainboard_quotes has the same 上櫃股票與 ETF 收盤價, but TradingShares and
    TransactionAmount omit part of the session (odd lots / later prints). Keep the
    original close-file definitions.

    2026-12-28: daily_close_quotes timed out or truncated, 12/28 and 12/24 dailyQuotes
    failed, 12/25 was a holiday, and the old loop accepted 12/23. Only walk back
    after every newer weekday is confirmed to have no quotes.
    """
    now_tw = datetime.now(TW_TZ)
    today = now_tw.date()
    after_close = today.weekday() < 5 and now_tw.hour >= 15

    def daily_quotes_for(day):
        payload = fetch_json_payload(
            session,
            f"https://www.tpex.org.tw/www/zh-tw/afterTrading/dailyQuotes?date={day.strftime('%Y/%m/%d')}&id=&response=json",
            f"TPEx dailyQuotes {day.isoformat()}",
            timeout=(15, 90),
            retries=4,
        )
        return tpex_daily_quotes_status(payload)

    # After the close the dated dailyQuotes file is smaller than the 5 MB OpenAPI dump
    # and uses the same 成交股數 / 成交金額 definitions.
    if after_close:
        status, rows = daily_quotes_for(today)
        if status == "ok" and not tpex_quotes_need_refresh(rows, today, now_tw.hour):
            print(f"[OK] TPEx quotes switched to dailyQuotes ({quote_rows_date(rows)}, {len(rows)} rows)", flush=True)
            return rows
        if status == "fail":
            print("[WARN] TPEx dailyQuotes for today could not be confirmed; trying daily close file", flush=True)

    openapi_rows = _as_quote_rows(fetch_json_payload(
        session,
        "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes",
        "TPEx Daily Close",
        timeout=(15, 120),
        retries=3,
    ))
    if not tpex_quotes_need_refresh(openapi_rows, today, now_tw.hour):
        return openapi_rows

    for day in recent_weekdays(today, lookback=4):
        status, rows = daily_quotes_for(day)
        if status == "fail":
            print(
                f"[WARN] TPEx dailyQuotes {day.isoformat()} could not be confirmed; "
                "not falling back to an older session",
                flush=True,
            )
            break
        if status == "empty":
            continue
        stamp = quote_rows_date(rows)
        print(f"[OK] TPEx quotes switched to dailyQuotes ({stamp}, {len(rows)} rows)", flush=True)
        return rows

    if openapi_rows and not tpex_quotes_need_refresh(openapi_rows, today, now_tw.hour):
        return openapi_rows
    if after_close:
        print("[WARN] TPEx quotes: newer session unconfirmed; keeping previous cache", flush=True)
        return []
    return openapi_rows


def fetch_t86_latest(session, today):
    last_payload = None
    for day in recent_weekdays(today, lookback=6):
        payload = fetch_json_payload(
            session,
            f"https://www.twse.com.tw/rwd/zh/fund/T86?response=json&selectType=ALLBUT0999&date={day.strftime('%Y%m%d')}",
            f"TWSE T86 (3-Inst) {day.isoformat()}",
            timeout=(10, 35),
            retries=4,
        )
        last_payload = payload
        inst_map, stamp = parse_t86_payload(payload)
        if inst_map:
            print(f"[OK] TWSE T86 dated {iso_or_none(stamp)}: {len(inst_map)} rows", flush=True)
            return inst_map, stamp
        if payload and str(payload.get("stat", "")).upper() != "OK":
            print(f"[INFO] TWSE T86 {day.isoformat()} not ready ({payload.get('stat')})", flush=True)
    inst_map, stamp = parse_t86_payload(last_payload)
    return inst_map, stamp


def fetch_tpex_institutional(session):
    payload = fetch_json_payload(
        session,
        "https://www.tpex.org.tw/openapi/v1/tpex_3insti_daily_trading",
        "TPEx 3-Inst Daily",
        timeout=(10, 40),
        retries=4,
    )
    inst_map, stamp = parse_tpex_inst_payload(payload)
    if inst_map:
        print(f"[OK] TPEx 3-Inst dated {iso_or_none(stamp)}: {len(inst_map)} rows", flush=True)
    return inst_map, stamp


def fetch_institutional_and_margin(session):
    inst_map = {}
    margin_map = {}
    today = datetime.now(TW_TZ).date()
    twse_inst, tpex_inst = {}, {}
    twse_inst_date = tpex_inst_date = None

    with ThreadPoolExecutor(max_workers=4) as pool:
        f_t86 = pool.submit(fetch_t86_latest, session, today)
        f_tpex_inst = pool.submit(fetch_tpex_institutional, session)
        f_twse_mrg = pool.submit(
            fetch_json_payload,
            session,
            "https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN",
            "TWSE MI_MARGN",
            (10, 25),
            3,
        )
        f_tpex_mrg = pool.submit(
            fetch_json_payload,
            session,
            "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_margin_balance",
            "TPEx Margin Balance",
            (10, 40),
            4,
        )
        try:
            twse_inst, twse_inst_date = f_t86.result()
        except Exception as exc:
            print(f"[WARN] TWSE T86 fetch crashed ({type(exc).__name__}: {exc})", flush=True)
            twse_inst, twse_inst_date = {}, None
        try:
            tpex_inst, tpex_inst_date = f_tpex_inst.result()
        except Exception as exc:
            print(f"[WARN] TPEx 3-Inst fetch crashed ({type(exc).__name__}: {exc})", flush=True)
            tpex_inst, tpex_inst_date = {}, None
        twse_margin = f_twse_mrg.result()
        tpex_margin = f_tpex_mrg.result()

    if not isinstance(twse_margin, list) or len(twse_margin) < 500:
        print("[RETRY] TWSE margin missing after parallel fetch; retrying alone...", flush=True)
        twse_margin = fetch_json_payload(
            session,
            "https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN",
            "TWSE MI_MARGN",
            timeout=(10, 30),
            retries=4,
        )
    if not isinstance(tpex_margin, list) or len(tpex_margin) < 300:
        print("[RETRY] TPEx margin missing after parallel fetch; retrying alone...", flush=True)
        tpex_margin = fetch_json_payload(
            session,
            "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_margin_balance",
            "TPEx Margin Balance",
            timeout=(10, 45),
            retries=4,
        )

    # If the parallel burst timed out, retry the missing side on its own.
    if not twse_inst:
        print("[RETRY] TWSE T86 missing after parallel fetch; retrying alone...", flush=True)
        twse_inst, twse_inst_date = fetch_t86_latest(session, today)
    if not tpex_inst:
        print("[RETRY] TPEx 3-Inst missing after parallel fetch; retrying alone...", flush=True)
        tpex_inst, tpex_inst_date = fetch_tpex_institutional(session)

    inst_map = merge_inst_maps(twse_inst, tpex_inst)

    if isinstance(twse_margin, list):
        for row in twse_margin:
            code = str(row.get("股票代號", "")).strip()
            if not code:
                continue
            m_prev = safe_float(row.get("融資前日餘額"))
            m_today = safe_float(row.get("融資今日餘額"))
            s_prev = safe_float(row.get("融券前日餘額"))
            s_today = safe_float(row.get("融券今日餘額"))
            margin_map[code] = {
                "marginBalance": int(round(m_today)),
                "marginDiff": int(round(m_today - m_prev)),
                "shortBalance": int(round(s_today)),
                "shortDiff": int(round(s_today - s_prev)),
            }

    if isinstance(tpex_margin, list):
        for row in tpex_margin:
            code = str(row.get("SecuritiesCompanyCode", "")).strip()
            if not code:
                continue
            m_prev = safe_float(row.get("MarginPurchaseBalancePreviousDay"))
            m_today = safe_float(row.get("MarginPurchaseBalance"))
            s_prev = safe_float(row.get("ShortSaleBalancePreviousDay"))
            s_today = safe_float(row.get("ShortSaleBalance"))
            margin_map[code] = {
                "marginBalance": int(round(m_today)),
                "marginDiff": int(round(m_today - m_prev)),
                "shortBalance": int(round(s_today)),
                "shortDiff": int(round(s_today - s_prev)),
            }

    inst_meta = {
        "twseOk": bool(twse_inst),
        "tpexOk": bool(tpex_inst),
        "twseDate": iso_or_none(twse_inst_date),
        "tpexDate": iso_or_none(tpex_inst_date),
        "twseCount": len(twse_inst),
        "tpexCount": len(tpex_inst),
        "twseMarginOk": isinstance(twse_margin, list) and len(twse_margin) >= 500,
        "tpexMarginOk": isinstance(tpex_margin, list) and len(tpex_margin) >= 300,
    }
    print(
        f"[OK] Chip maps merged: inst={len(inst_map)} "
        f"(TWSE {inst_meta['twseCount']}@{inst_meta['twseDate'] or '--'}, "
        f"TPEx {inst_meta['tpexCount']}@{inst_meta['tpexDate'] or '--'}), "
        f"margin={len(margin_map)}",
        flush=True,
    )
    return inst_map, margin_map, inst_meta


def fetch_ex_dividend_calendar(session, stock_by_code):
    raw = fetch_json_payload(
        session,
        "https://openapi.twse.com.tw/v1/exchangeReport/TWT48U_ALL",
        "TWSE TWT48U_ALL (Ex-Dividend Calendar)",
    ) or []
    calendar = []
    for row in raw:
        code = str(row.get("Code", "")).strip()
        name = str(row.get("Name", "")).strip()
        if not code:
            continue
        date_roc = str(row.get("Date", "")).strip()
        ex_date = roc_to_iso(date_roc)
        ex_type = str(row.get("Exdividend", "息")).strip() or "息"
        cash_div = safe_round(row.get("CashDividend"), 4, 0.0)
        stock_div = safe_round(row.get("StockDividendRatio"), 4, 0.0)
        st = stock_by_code.get(code, {})
        price = st.get("price", 0.0)
        single_yield = round((cash_div / price) * 100.0, 2) if (cash_div > 0 and price > 0) else 0.0
        calendar.append({
            "code": code,
            "name": name or st.get("name", code),
            "market": st.get("market", "ETF" if code.startswith("00") else "上市"),
            "sector": st.get("etfCategory") or st.get("sector", "其他"),
            "exDate": ex_date,
            "exDateRoc": date_roc,
            "exType": ex_type,
            "cashDividend": round(cash_div, 3) if cash_div > 0 else 0.0,
            "stockDividend": round(stock_div, 3) if stock_div > 0 else 0.0,
            "price": price,
            "singleYieldPct": single_yield,
            "annualYieldPct": st.get("yield", 0.0),
        })
    calendar.sort(key=lambda x: (x["exDate"], x["code"]))
    print(f"[OK] Ex-dividend calendar entries: {len(calendar)}")
    return calendar


def fetch_risk_warnings(session):
    """Fetch official attention, disposition, and TWSE full-cash (TWT85U **) lists."""
    notice_codes = set()
    punish_map = {}
    full_cash = set()

    with ThreadPoolExecutor(max_workers=5) as pool:
        f1 = pool.submit(fetch_json_payload, session, "https://openapi.twse.com.tw/v1/announcement/notice", "TWSE Notice")
        f2 = pool.submit(fetch_json_payload, session, "https://openapi.twse.com.tw/v1/announcement/punish", "TWSE Punish")
        f3 = pool.submit(fetch_json_payload, session, "https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information", "TPEx Notice")
        f4 = pool.submit(fetch_json_payload, session, "https://www.tpex.org.tw/openapi/v1/tpex_disposal_information", "TPEx Punish")
        f5 = pool.submit(fetch_json_payload, session, "https://openapi.twse.com.tw/v1/exchangeReport/TWT85U", "TWSE TWT85U full-cash")
        twse_notice = f1.result() or []
        twse_punish = f2.result() or []
        tpex_notice = f3.result() or []
        tpex_punish = f4.result() or []
        twt85 = f5.result() or []

    for row in twse_notice:
        c = str(row.get("Code", "")).strip()
        if c:
            notice_codes.add(c)

    for row in twse_punish:
        c = str(row.get("Code", "")).strip()
        if c:
            punish_map[c] = str(row.get("DispositionMeasures", "處置股")).strip() or "處置股"
            detail = " ".join(str(row.get(key) or "") for key in ("DispositionMeasures", "Detail", "ReasonsOfDisposition"))
            if "全額" in detail:
                full_cash.add(c)

    for row in tpex_notice:
        c = str(row.get("SecuritiesCompanyCode", "")).strip()
        if c:
            notice_codes.add(c)

    for row in tpex_punish:
        c = str(row.get("SecuritiesCompanyCode", "")).strip()
        if c:
            punish_map[c] = "處置股"
            detail = " ".join(str(row.get(key) or "") for key in ("DispositionReasons", "DisposalCondition"))
            if "全額" in detail:
                full_cash.add(c)

    if isinstance(twt85, list):
        for row in twt85:
            code = str(row.get("Code", "")).strip()
            mark = str(row.get("PeriodicCallAuctionTrading") or "").strip()
            if code and mark == "**":
                full_cash.add(code)

    print(f"[OK] Official Risk Warnings: notice={len(notice_codes)}, punish={len(punish_map)}, fullCash={len(full_cash)}", flush=True)
    return notice_codes, punish_map, full_cash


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
    return s if s else "其他"


def fetch_global_us_and_taiex():
    """Batch-fetch 8 global indices + 7 US supply chain stocks + TWD=X FX + TAIEX 6mo candles."""
    batch_tickers = [g["symbol"] for g in GLOBAL_SYMBOLS] + [u["symbol"] for u in US_CHAIN_SYMBOLS] + ["TWD=X"]
    quotes = {}
    try:
        df = yf.download(
            batch_tickers,
            period="10d",
            interval="1d",
            group_by="ticker",
            threads=True,
            progress=False,
            auto_adjust=False,
        )
        multi = isinstance(df.columns, pd.MultiIndex)
        for sym in batch_tickers:
            try:
                sub = df[sym] if multi else df
                cl = sub["Close"].dropna()
                if len(cl) < 2:
                    continue
                c1, c0 = float(cl.iloc[-1]), float(cl.iloc[-2])
                chg = c1 - c0
                pct = (chg / c0 * 100.0) if c0 else 0.0
                quotes[sym] = {
                    "price": round(c1, 2),
                    "change": round(chg, 2),
                    "changePct": round(pct, 2),
                }
            except Exception:
                continue
    except Exception as e:
        print(f"[WARN] Global/US batch download error: {e}")

    global_data = []
    sox_pct = 0.0
    for g in GLOBAL_SYMBOLS:
        q = quotes.get(g["symbol"])
        if q:
            if g["symbol"] == "^SOX":
                sox_pct = q["changePct"]
            global_data.append({**g, **q})

    us_leaders = []
    for u in US_CHAIN_SYMBOLS:
        q = quotes.get(u["symbol"])
        if q:
            us_leaders.append({**u, **q})

    usd_twd = quotes.get("TWD=X", {"price": 32.5, "change": 0.0, "changePct": 0.0})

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

    print(f"[OK] Global={len(global_data)}, US Leaders={len(us_leaders)}, USD/TWD={usd_twd['price']}")
    return global_data, us_leaders, usd_twd, taiex, sox_pct


def _taiex_close(candle):
    try:
        return float((candle or {}).get("close") or 0)
    except (TypeError, ValueError):
        return 0.0


def recompute_taiex_moving_averages(candles, start_date=None):
    closes = [_taiex_close(x) for x in candles]
    for i, candle in enumerate(candles):
        if start_date and str(candle.get("time") or "") < start_date:
            continue
        for key, window in (("ma5", 5), ("ma20", 20), ("ma60", 60)):
            candle[key] = round(sum(closes[i + 1 - window:i + 1]) / window, 2) if i + 1 >= window else None
    return candles


def apply_taiex_change_from_previous_session(taiex):
    """Index change must use the previous trading day's close, not a gapped series."""
    candles = list((taiex or {}).get("candles") or [])
    if len(candles) < 2:
        return taiex
    try:
        price = float(taiex.get("price") or 0)
        last_close = _taiex_close(candles[-1])
        prev_close = _taiex_close(candles[-2])
        if price > 0 and prev_close > 0 and abs(price - last_close) < 0.01:
            taiex["change"] = round(price - prev_close, 2)
            taiex["changePct"] = round((price / prev_close - 1.0) * 100.0, 2)
    except (TypeError, ValueError):
        pass
    return taiex


def repair_taiex_candle_gaps(taiex, prev_taiex):
    """Keep already-published TAIEX sessions if Yahoo later blanks that day.

    Yahoo ^TWII daily bars sometimes leave a whole session empty (for example
    2026-12-22). dropna() then removes that date, the chart skips a day, moving
    averages shift, and after the close the change is measured against the
    session before the gap. Restore any previously published trading day that
    still falls inside the new series, rebuild later moving averages, and
    recompute the index change from the previous remaining session close.
    """
    candles = [dict(x) for x in ((taiex or {}).get("candles") or [])]
    if len(candles) < 2:
        return apply_taiex_change_from_previous_session(taiex)
    have = {str(x.get("time") or "") for x in candles}
    lo, hi = str(candles[0].get("time") or ""), str(candles[-1].get("time") or "")
    restored = []
    for old in (prev_taiex or {}).get("candles") or []:
        day = str(old.get("time") or "")
        if day and lo < day < hi and day not in have and _taiex_close(old) > 0:
            candles.append(dict(old))
            have.add(day)
            restored.append(day)
    candles.sort(key=lambda x: str(x.get("time") or ""))
    if restored:
        recompute_taiex_moving_averages(candles, start_date=min(restored))
        print(
            f"[REPAIR] taiex candles restored from published history: {', '.join(sorted(restored))}",
            flush=True,
        )
    taiex["candles"] = candles
    apply_taiex_change_from_previous_session(taiex)
    if restored:
        print(
            f"[REPAIR] taiex change {taiex.get('change')} ({taiex.get('changePct')}%)",
            flush=True,
        )
    return taiex


def sync_taiex_summary(taiex):
    """Make the headline index agree with the daily candle for the same session."""
    if not taiex or not taiex.get("candles"):
        return taiex
    bar = taiex["candles"][-1]
    def positive(value):
        try:
            number = float(value or 0)
            return number if math.isfinite(number) and number > 0 else None
        except (TypeError, ValueError):
            return None
    high_values = [positive(bar.get(k)) for k in ("high", "open", "close")]
    low_values = [positive(bar.get(k)) for k in ("low", "open", "close")]
    price, close = positive(taiex.get("price")), positive(bar.get("close"))
    if price and close and abs(price - close) < 0.01:
        high_values.append(price)
        low_values.append(price)
    highs = [v for v in high_values if v is not None]
    lows = [v for v in low_values if v is not None]
    if highs:
        bar["high"] = taiex["high"] = max(highs)
    if lows:
        bar["low"] = taiex["low"] = min(lows)
    volume = int(positive(bar.get("volume")) or 0)
    bar["volume"] = taiex["volume"] = volume
    return taiex


def retain_taiex_same_day_data(taiex, previous):
    """Preserve published volume and ranges when a later download omits them."""
    if not taiex or not previous:
        return taiex
    old = {str(c.get("time")): c for c in (previous.get("candles") or [])}
    for bar in taiex.get("candles") or []:
        prior = old.get(str(bar.get("time")))
        if not prior:
            continue
        try:
            if not float(bar.get("volume") or 0) and float(prior.get("volume") or 0) > 0:
                bar["volume"] = int(float(prior["volume"]))
        except (TypeError, ValueError):
            continue
    return taiex


def build_us_supply_chain(us_leaders, usd_twd, stock_by_code):
    leader_map = {u["symbol"]: u for u in us_leaders}
    tsm_q = leader_map.get("TSM", {"price": 0.0, "change": 0.0, "changePct": 0.0})
    tw2330 = stock_by_code.get("2330", {})
    tw2330_price = tw2330.get("price", 0.0)
    fx = usd_twd.get("price", 32.5)
    # 1 TSM ADR = 5 shares of 2330.TW
    tw_equiv = round((tsm_q["price"] * fx) / 5.0, 2) if (tsm_q["price"] > 0 and fx > 0) else 0.0
    premium_pct = round(((tw_equiv / tw2330_price) - 1.0) * 100.0, 2) if (tw_equiv > 0 and tw2330_price > 0) else 0.0

    tsm_adr = {
        "usdPrice": tsm_q["price"],
        "change": tsm_q["change"],
        "changePct": tsm_q["changePct"],
        "usdTwd": fx,
        "usdTwdChangePct": usd_twd.get("changePct", 0.0),
        "twEquivPrice": tw_equiv,
        "tw2330Price": tw2330_price,
        "tw2330ChangePct": tw2330.get("changePct", 0.0),
        "premiumPct": premium_pct,
    }

    themes = []
    for th in SUPPLY_CHAIN_THEMES:
        driver_pcts = [leader_map[d]["changePct"] for d in th["drivers"] if d in leader_map]
        us_avg = round(sum(driver_pcts) / max(len(driver_pcts), 1), 2) if driver_pcts else 0.0
        if us_avg >= 2.0:
            direction = "強勢順風"
        elif us_avg >= 0.4:
            direction = "溫和偏多"
        elif us_avg <= -1.5:
            direction = "逆風承壓"
        else:
            direction = "中性震盪"

        tw_items = []
        for code in th["codes"]:
            st = stock_by_code.get(code)
            if st:
                tw_items.append({
                    "code": st["code"],
                    "name": st["name"],
                    "price": st["price"],
                    "changePct": st["changePct"],
                    "totalScore": st["totalScore"],
                    "revYoY": st["revYoY"],
                })
        themes.append({
            "name": th["name"],
            "desc": th["desc"],
            "drivers": [
                {"symbol": d, "changePct": leader_map[d]["changePct"]}
                for d in th["drivers"]
                if d in leader_map
            ],
            "usAvgPct": us_avg,
            "direction": direction,
            "stocks": tw_items,
        })

    themes.sort(key=lambda x: x["usAvgPct"], reverse=True)
    return {
        "usdTwd": usd_twd,
        "tsmAdr": tsm_adr,
        "usLeaders": us_leaders,
        "themes": themes,
    }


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
    rev_yoy = item.get("revYoY", 0.0) or 0.0
    # 盤中從快取補回的股票有時沒有這兩欄。缺了就當 0，不能讓整次更新中止。
    cum_yoy = item.get("cumRevYoY", 0.0) or 0.0
    rev_mom = item.get("revMoM", 0.0) or 0.0
    sector = item["sector"]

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

    if item.get("instNetLots", 0) > 100:
        mom += 4
    elif item.get("instNetLots", 0) < -300:
        mom -= 3

    mom_score = round(max(15.0, min(98.0, mom)), 1)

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

    def fmt_p(val):
        return f"{val:.2f}" if price < 100 else f"{val:.1f}"

    def r_price(val):
        return round(val, 2) if price < 100 else round(val, 1)

    # Defensive Fair Value & Margin-of-Safety Entry Calculation
    if is_etf:
        fair_mult = 1.02 if div_yield >= 5.5 else (1.00 if div_yield >= 3.0 else 0.99)
        fair_value = r_price(price * fair_mult)
        mos_pct = 0.045 if div_yield >= 5.0 else 0.055
    else:
        anchors = []
        if pe > 0:
            fair_pe = 14.0
            if rev_yoy >= 30:
                fair_pe += 5.0
            elif rev_yoy >= 15:
                fair_pe += 3.0
            elif rev_yoy >= 5:
                fair_pe += 1.5
            elif rev_yoy <= -15:
                fair_pe -= 3.0
            fair_pe = max(10.0, min(22.0, fair_pe))
            pe_fair = price * max(0.72, min(1.30, fair_pe / pe))
            anchors.append(pe_fair)
        if div_yield >= 3.5:
            yld_fair = price * max(0.85, min(1.25, div_yield / 5.0))
            anchors.append(yld_fair)
        if pb > 0:
            pb_target = 1.8 if rev_yoy >= 15 else 1.4
            pb_fair = price * max(0.78, min(1.22, pb_target / pb))
            anchors.append(pb_fair)
        if anchors:
            fair_value = r_price(sum(anchors) / len(anchors))
        else:
            fair_value = r_price(price * (0.98 if rev_yoy < 0 else 1.02))

        # Safety margin discount (5% ~ 9% depending on valuation & defense)
        mos_pct = 0.05 if div_score >= 76 else (0.065 if total >= 72 else 0.085)
        if pe > 35:
            mos_pct = min(0.10, mos_pct + 0.02)

    if price <= fair_value * 0.96:
        val_status = "低估具安全邊際"
    elif price <= fair_value * 1.05:
        val_status = "合理估值區間"
    else:
        val_status = "偏高宜等回檔"

    def_anchor = min(price, fair_value)
    def_high = r_price(min(price * 0.995, def_anchor * (1.0 - mos_pct * 0.35)))
    def_low = r_price(def_anchor * (1.0 - mos_pct))
    if def_low >= def_high:
        def_low = r_price(def_high * 0.955)
    t1_price = def_high
    t2_price = r_price((def_high + def_low) / 2.0)
    t3_price = def_low

    buy_low = def_low
    buy_high = def_high
    upside = 1.18 if total >= 82 else (1.14 if total >= 74 else 1.10)
    target_price = r_price(max(fair_value * 1.08, price * upside))
    stop_loss = r_price(min(def_low * 0.955, price * 0.91))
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
        "fairValue": fair_value,
        "valStatus": val_status,
        "mosPct": round(mos_pct * 100.0, 1),
        "defensiveZone": f"{fmt_p(def_low)}~{fmt_p(def_high)}",
        "tranches": [t1_price, t2_price, t3_price],
        "buyZone": f"{fmt_p(buy_low)}~{fmt_p(buy_high)}",
        "targetPrice": target_price,
        "stopLoss": stop_loss,
        "rrRatio": rr_ratio,
    }


def build_smart_money_and_ignition(normal_stocks, tdcc_date):
    """
    1) Smart Money Radar (Top 30 low-base ret20d <= 10% whale/inst accumulation).
    2) Intraday Ignition Scanner (volRatio >= 2.5x & changePct >= 3.5% breakout stocks).
    Both share ONE batch yf.download call for speed.
    """
    pre_pool = []
    for s in normal_stocks:
        if s["volLots"] < 200 or s["price"] < 12:
            continue
        inst_lots = s.get("instNetLots", 0)
        inst_ratio = s.get("instVolRatio", 0.0)
        margin_diff = s.get("marginDiff", 0)
        m400 = s.get("major400Pct", 0.0)
        m1000 = s.get("major1000Pct", 0.0)

        has_inst_acc = inst_lots >= 50 and inst_ratio >= 5.0
        has_clean_chips = margin_diff <= -15 and inst_lots >= 0
        has_whale_lock = m400 >= 58.0 and (inst_lots >= 20 or margin_diff < 0)
        if not (has_inst_acc or has_clean_chips or has_whale_lock):
            continue

        pre_score = (
            min(35.0, max(0.0, inst_ratio * 1.4))
            + (18.0 if margin_diff < 0 else (-6.0 if margin_diff > 200 else 0.0))
            + min(25.0, m400 * 0.32)
            + (8.0 if m1000 >= 45.0 else 0.0)
            + (8.0 if s.get("foreignNetLots", 0) > 0 and s.get("trustNetLots", 0) > 0 else 0.0)
            + (s["totalScore"] * 0.15)
        )
        pre_pool.append((pre_score, s))

    pre_pool.sort(key=lambda x: x[0], reverse=True)
    shortlist = [s for _, s in pre_pool[:90]]

    # Also add top surging liquid stocks for Intraday Ignition (volRatio > 2.5 & changePct >= 3.5%)
    surge_candidates = sorted(
        [s for s in normal_stocks if s["changePct"] >= 3.5 and s["volLots"] >= 1000 and s["price"] >= 15],
        key=lambda x: (x["changePct"], x["tradeValue"]),
        reverse=True,
    )[:25]

    combined_map = {}
    for s in shortlist + surge_candidates:
        suffix = ".TWO" if s["exchange"] == "上櫃" else ".TW"
        combined_map[f"{s['code']}{suffix}"] = s

    print(f"[INFO] Batch-fetching 2mo history for {len(combined_map)} Smart Money + Ignition candidates...")
    hist_metrics = {}
    if combined_map:
        try:
            df = yf.download(
                list(combined_map.keys()),
                period="2mo",
                interval="1d",
                group_by="ticker",
                threads=True,
                progress=False,
                auto_adjust=False,
            )
            multi = isinstance(df.columns, pd.MultiIndex)
            for sym, st in combined_map.items():
                try:
                    sub = df[sym] if multi else df
                    closes = sub["Close"].dropna()
                    highs = sub["High"].dropna()
                    lows = sub["Low"].dropna()
                    vols = sub["Volume"].dropna()
                    if len(closes) < 15:
                        continue
                    c_now = float(closes.iloc[-1])
                    idx_20 = max(0, len(closes) - 21)
                    c_20 = float(closes.iloc[idx_20])
                    ret20 = ((c_now - c_20) / c_20 * 100.0) if c_20 > 0 else 0.0
                    ma20 = float(closes.tail(20).mean())
                    hi20 = float(highs.tail(20).max())
                    lo20 = float(lows.tail(20).min())
                    pos20 = ((c_now - lo20) / (hi20 - lo20) * 100.0) if hi20 > lo20 else 50.0
                    # Volume ratio: latest day vs prior 5-day average
                    if len(vols) >= 6:
                        prev5_avg = float(vols.iloc[-6:-1].mean())
                        vol_ratio = round(float(vols.iloc[-1]) / prev5_avg, 2) if prev5_avg > 0 else 1.0
                    else:
                        vol_ratio = 1.0
                    hist_metrics[st["code"]] = {
                        "ret20d": round(ret20, 2),
                        "ma20": round(ma20, 2),
                        "pos20Pct": round(pos20, 1),
                        "low20": round(lo20, 2),
                        "high20": round(hi20, 2),
                        "volRatio": vol_ratio,
                    }
                except Exception:
                    continue
        except Exception as e:
            print(f"[WARN] Batch yf.download failed: {e}")

    # Build Smart Money Picks
    picks = []
    for s in shortlist:
        hm = hist_metrics.get(s["code"])
        if not hm:
            continue
        ret20 = hm["ret20d"]
        pos20 = hm["pos20Pct"]
        ma20 = hm["ma20"]
        if ret20 > 10.0 or ret20 < -15.0:
            continue

        inst_lots = s["instNetLots"]
        inst_ratio = s["instVolRatio"]
        margin_diff = s["marginDiff"]
        m400 = s["major400Pct"]
        m1000 = s["major1000Pct"]
        holders = s["shareholders"]
        price = s["price"]

        sm = 42.0
        if inst_ratio >= 20.0:
            sm += 22
        elif inst_ratio >= 12.0:
            sm += 17
        elif inst_ratio >= 6.0:
            sm += 11
        elif inst_lots > 0:
            sm += 5
        if s["foreignNetLots"] > 0 and s["trustNetLots"] > 0:
            sm += 7
        if margin_diff <= -100:
            sm += 14
        elif margin_diff <= -20:
            sm += 10
        elif margin_diff < 0:
            sm += 6
        elif margin_diff > 150:
            sm -= 8
        if m400 >= 75.0:
            sm += 14
        elif m400 >= 60.0:
            sm += 10
        elif m400 >= 48.0:
            sm += 5
        if m1000 >= 55.0:
            sm += 5
        if 0 < holders <= 20000:
            sm += 4
        if -4.0 <= ret20 <= 7.0:
            sm += 7
        elif 7.0 < ret20 <= 10.0:
            sm += 3
        if pos20 <= 65.0:
            sm += 4
        if s["revYoY"] >= 15.0:
            sm += 5
        elif s["revYoY"] > 0:
            sm += 2

        sm_score = round(max(45.0, min(98.0, sm)), 1)

        signals = []
        if inst_ratio >= 8.0 and inst_lots >= 50:
            signals.append("法人偷偷吃貨")
        if margin_diff < 0 and inst_lots >= 0:
            signals.append("散戶退場籌碼乾淨")
        if m400 >= 60.0 or m1000 >= 45.0:
            signals.append("大戶集中")
        if m1000 >= 55.0:
            signals.append("千張大戶鎖碼")
        if s["foreignNetLots"] > 0 and s["trustNetLots"] > 0:
            signals.append("土洋同步買超")
        if -5.0 <= ret20 <= 8.0 and s["changePct"] >= 0:
            signals.append("低檔剛轉強")
        if not signals:
            signals.append("主力低檔卡位")

        if ret20 <= 0 and pos20 <= 45:
            stage = "低位階築底"
        elif ret20 <= 5.0:
            stage = "整理區蓄勢"
        else:
            stage = "剛突破起漲"

        anchor = min(price, ma20) if ma20 > 0 else price
        e_low = round(max(hm["low20"] * 0.99, anchor * 0.985), 2)
        e_high = round(price * 1.01, 2)
        if e_low > e_high:
            e_low = round(price * 0.975, 2)
        entry_zone = f"{e_low:.2f}~{e_high:.2f}" if price < 100 else f"{e_low:.1f}~{e_high:.1f}"

        s["chipSignals"] = signals[:3]
        s["ret20d"] = ret20

        pick_obj = dict(s)
        pick_obj.update({
            "smartMoneyScore": sm_score,
            "ret20d": ret20,
            "pos20Pct": pos20,
            "ma20": ma20,
            "volRatio": hm["volRatio"],
            "stage": stage,
            "entryZone": entry_zone,
            "chipSignals": signals[:4],
        })
        picks.append(pick_obj)

    picks.sort(key=lambda x: (x["smartMoneyScore"], x["instVolRatio"], x["major400Pct"]), reverse=True)
    top30 = picks[:30]

    # Build Intraday Ignition Picks (volRatio > 2.5 & changePct >= 3.5%)
    ignition_picks = []
    for s in surge_candidates:
        hm = hist_metrics.get(s["code"])
        if not hm:
            continue
        if hm["volRatio"] >= 2.5 and s["changePct"] >= 3.5:
            ig = dict(s)
            ig["volRatio"] = hm["volRatio"]
            ig["ret20d"] = hm["ret20d"]
            ignition_picks.append(ig)
    ignition_picks.sort(key=lambda x: (x["volRatio"], x["changePct"]), reverse=True)
    ignition_picks = ignition_picks[:10]

    stats = {
        "tdccDate": tdcc_date,
        "scannedCount": len(normal_stocks),
        "qualifiedCount": len(picks),
        "topCount": len(top30),
        "instAccumCount": sum(1 for x in top30 if "法人偷偷吃貨" in x["chipSignals"]),
        "retailExitCount": sum(1 for x in top30 if x["marginDiff"] < 0),
        "avgMajor400Pct": round(sum(x["major400Pct"] for x in top30) / max(len(top30), 1), 1),
        "ignitionCount": len(ignition_picks),
    }
    print(f"[OK] Smart Money={len(top30)} (qualified {len(picks)}), Ignition(>2.5x vol & >=3.5%)={len(ignition_picks)}")
    return top30, stats, ignition_picks


def overlay_intraday_mis_quotes(taiex, all_stocks, stock_by_code, sox_pct=0.0, current_trade_roc=""):
    """Keep ALL ~2,300+ listed/OTC/ETF stocks synchronized to today's trading session on weekdays:
    Runs during intraday (09:00-14:30) OR post-close (14:30-23:59) whenever TWSE STOCK_DAY_ALL
    is still lagging behind today's date, guaranteeing TWSE, TPEx, ETF & TAIEX match the same date."""
    now_tw = datetime.now(TW_TZ)
    hm = now_tw.hour * 100 + now_tw.minute
    today_iso = now_tw.strftime("%Y-%m-%d")
    today_roc = f"{now_tw.year - 1911}{now_tw.strftime('%m%d')}"
    is_intraday_win = now_tw.weekday() < 5 and (900 <= hm <= 1430)
    is_stale_postclose = now_tw.weekday() < 5 and hm > 1430 and bool(current_trade_roc) and current_trade_roc < today_roc
    if not (is_intraday_win or is_stale_postclose):
        return "", 0

    synced_codes = set()
    prev_close_ref = {s["code"]: float(s.get("price") or 0.0) for s in all_stocks}

    # --- Stage 1: Full-Market Bulk Sync (Yahoo Finance, chunks of 400) ---
    # Runs after 09:14 (intraday or stale post-close) when Yahoo bars for today_iso are published
    if hm >= 914:
        sym_to_code = {}
        syms = []
        for s in all_stocks:
            suffix = "TWO" if s.get("exchange") == "上櫃" else "TW"
            sym = f"{s['code']}.{suffix}"
            sym_to_code[sym] = s["code"]
            syms.append(sym)

        yf_updated = 0
        chunk_size = 400
        for start in range(0, len(syms), chunk_size):
            batch = syms[start:start + chunk_size]
            try:
                df = yf.download(
                    batch,
                    period="5d",
                    interval="1d",
                    group_by="ticker",
                    threads=True,
                    progress=False,
                    auto_adjust=False,
                )
                if df is None or df.empty:
                    continue
                for sym in batch:
                    code = sym_to_code[sym]
                    try:
                        sub = df[sym] if len(batch) > 1 else df
                        sub = sub.dropna(subset=["Close"])
                        if sub.empty:
                            continue
                        last_dt = str(sub.index[-1])[:10]
                        if last_dt != today_iso:
                            continue
                        close_p = safe_float(sub["Close"].iloc[-1])
                        if close_p <= 0:
                            continue
                        open_p = safe_float(sub["Open"].iloc[-1], close_p) or close_p
                        high_p = safe_float(sub["High"].iloc[-1], close_p) or close_p
                        low_p = safe_float(sub["Low"].iloc[-1], close_p) or close_p
                        vol_sh = safe_float(sub["Volume"].iloc[-1], 0.0)
                        prev_c = safe_float(sub["Close"].iloc[-2]) if len(sub) >= 2 else prev_close_ref.get(code, close_p)
                        if prev_c <= 0:
                            prev_c = prev_close_ref.get(code, close_p) or close_p

                        chg = round(close_p - prev_c, 2)
                        chg_pct = round((chg / prev_c) * 100.0, 2) if prev_c > 0 else 0.0
                        if abs(chg_pct) > 15:
                            # Guard against corporate action / split distortion
                            continue
                        st = stock_by_code[code]
                        st["price"] = round(close_p, 2)
                        st["open"] = round(open_p, 2)
                        st["high"] = round(max(high_p, close_p), 2)
                        st["low"] = round(min(low_p, close_p), 2)
                        st["change"] = chg
                        st["changePct"] = chg_pct
                        if vol_sh > 0:
                            st["volLots"] = int(round(vol_sh / 1000.0))
                        synced_codes.add(code)
                        yf_updated += 1
                    except Exception:
                        continue
            except Exception as e:
                print(f"[WARN] Intraday Yahoo chunk {start}-{start+len(batch)} failed: {e}", flush=True)
        print(f"[OK] Stage 1 Full-Market Yahoo Intraday sync: {yf_updated}/{len(all_stocks)} securities updated to {today_iso}", flush=True)

    # --- Stage 2: Zero-Delay Official TWSE MIS Overlay (TAIEX + Top 74 Leaders & OTC) ---
    priority_codes = []
    seen = set()
    core = [
        "2330", "2317", "2454", "2308", "2382", "6669", "2881", "2882", "2891",
        "0050", "0056", "00878", "00919", "00929", "6488", "8069", "5274", "3293",
    ]
    for c in core:
        if c in stock_by_code and c not in seen:
            seen.add(c)
            priority_codes.append(c)
    for s in sorted(all_stocks, key=lambda x: x.get("tradeValue", 0), reverse=True)[:35]:
        c = s["code"]
        if c not in seen:
            seen.add(c)
            priority_codes.append(c)
    for s in sorted(all_stocks, key=lambda x: x.get("totalScore", 0), reverse=True)[:35]:
        c = s["code"]
        if c not in seen and len(priority_codes) < 74:
            seen.add(c)
            priority_codes.append(c)

    channels = ["tse_t00.tw"]
    for c in priority_codes:
        ex = stock_by_code[c].get("exchange", "上市")
        prefix = "otc" if ex == "上櫃" else "tse"
        channels.append(f"{prefix}_{c}.tw")

    def parse_mis_num(v):
        if v is None:
            return None
        s = str(v).strip().replace(",", "")
        if not s or s in ("-", "--", "N/A"):
            return None
        try:
            f = float(s)
            return f if f > 0 and not math.isnan(f) else None
        except Exception:
            return None

    def first_book(book_str):
        if not book_str:
            return None
        for p in str(book_str).split("_"):
            v = parse_mis_num(p)
            if v is not None:
                return v
        return None

    def fetch_batch(batch_ch):
        url = f"https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch={'|'.join(batch_ch)}&json=1&delay=0"
        try:
            resp = requests.get(
                url,
                headers={**HTTP_HEADERS, "Referer": "https://mis.twse.com.tw/stock/fibest.jsp"},
                timeout=(5, 10),
                verify=False,
            )
            resp.raise_for_status()
            return resp.json().get("msgArray", [])
        except Exception as e:
            print(f"[WARN] Intraday MIS batch failed: {e}", flush=True)
            return []

    chunks = [channels[i:i + 25] for i in range(0, len(channels), 25)]
    rows = []
    for idx, ch in enumerate(chunks):
        rows.extend(fetch_batch(ch))
        if idx < len(chunks) - 1:
            time.sleep(0.35)

    mis_updated = 0
    mis_date_roc = ""
    for row in rows:
        code = str(row.get("c", "")).strip()
        if not code:
            continue
        prev_c = parse_mis_num(row.get("y"))
        price = (
            parse_mis_num(row.get("z"))
            or first_book(row.get("b"))
            or first_book(row.get("a"))
            or parse_mis_num(row.get("o"))
        )
        if not price:
            continue
        base_prev = prev_c or price
        chg = round(price - base_prev, 2)
        chg_pct = round((chg / base_prev) * 100.0, 2) if base_prev > 0 else 0.0
        d_str = str(row.get("d", "")).strip()
        if len(d_str) == 8 and not mis_date_roc:
            roc_y = int(d_str[:4]) - 1911
            mis_date_roc = f"{roc_y}{d_str[4:8]}"

        if code == "t00":
            taiex["price"] = round(price, 2)
            taiex["change"] = chg
            taiex["changePct"] = chg_pct
            if len(d_str) == 8 and taiex.get("candles"):
                iso_d = f"{d_str[:4]}-{d_str[4:6]}-{d_str[6:8]}"
                last_c = taiex["candles"][-1]
                same_c = last_c if iso_d == str(last_c.get("time")) else {}
                open_price = parse_mis_num(row.get("o")) or parse_mis_num(same_c.get("open")) or price
                high_values = [price, open_price, parse_mis_num(row.get("h")), parse_mis_num(same_c.get("high"))]
                low_values = [price, open_price, parse_mis_num(row.get("l")), parse_mis_num(same_c.get("low"))]
                index_volume = parse_mis_num(row.get("m")) or parse_mis_num(row.get("v"))
                bar = {
                    "time": iso_d,
                    "open": round(open_price, 2),
                    "high": round(max(v for v in high_values if v), 2),
                    "low": round(min(v for v in low_values if v), 2),
                    "close": round(price, 2),
                    "volume": int(max(parse_mis_num(same_c.get("volume")) or 0, index_volume or 0)),
                    "ma5": last_c.get("ma5"),
                    "ma20": last_c.get("ma20"),
                    "ma60": last_c.get("ma60"),
                }
                if iso_d > last_c["time"]:
                    taiex["candles"].append(bar)
                elif iso_d == last_c["time"]:
                    taiex["candles"][-1].update(bar)
        elif code in stock_by_code:
            st = stock_by_code[code]
            st["price"] = round(price, 2)
            st["open"] = round(parse_mis_num(row.get("o")) or st.get("open", price), 2)
            st["high"] = round(max(parse_mis_num(row.get("h")) or price, price), 2)
            st["low"] = round(min(parse_mis_num(row.get("l")) or price, price), 2)
            st["change"] = chg
            st["changePct"] = chg_pct
            v_lots = int(round(safe_float(row.get("v"), 0)))
            if v_lots > 0:
                st["volLots"] = v_lots
            synced_codes.add(code)
            mis_updated += 1

    # Recompute valuation bands & scores for synced securities so all fields stay strictly consistent
    for code in synced_codes:
        st = stock_by_code.get(code)
        if st:
            st.update(score_security(st, sox_pct))

    sync_taiex_summary(taiex)
    final_roc = mis_date_roc or (today_roc if synced_codes else "")
    print(
        f"[OK] Stage 2 TWSE MIS overlay: TAIEX={taiex.get('price')} ({taiex.get('changePct'):+.2f}%), "
        f"mis={mis_updated}, totalIntradaySynced={len(synced_codes)}/{len(all_stocks)}",
        flush=True,
    )
    return final_roc, len(synced_codes)


def month_key(raw):
    text = re.sub(r"\D", "", str(raw or ""))
    if len(text) == 5:
        return f"{int(text[:3]) + 1911}-{text[3:5]}"
    if len(text) == 6:
        return f"{text[:4]}-{text[4:6]}"
    return ""


def annotate_screen(stocks, history):
    for stock in stocks:
        if stock.get("market") == "ETF":
            stock["screenPassed"] = []
            stock["screenTags"] = []
            continue
        result = evaluate_screen(stock, metrics_for(history, stock.get("code"), stock.get("price")))
        stock["screenPassed"] = result["passed"]
        stock["screenTags"] = result["tags"]


def screen_public(stocks, history, revenue_month, tdcc_date, fund_quarter):
    info = history_coverage(history)
    notes = []
    if info["priceDays"] < 61:
        notes.append(f"價格歷史 {info['priceDays']} 個交易日，趨勢向上需要 61 個交易日才能同時看 20 日、60 日均線與 60 日均線是否上升。")
    if not info["revenueMonths"]:
        notes.append("月營收歷史還沒有寫入。營收連續成長要連續 3 個月 YoY 都大於 0，缺少的月份不會算通過。")
    elif len(info["revenueMonths"]) < 3:
        notes.append(f"月營收目前有 {'、'.join(info['revenueMonths'])}。還不到連續 3 個月，這項先不會算通過。")
    if not info["fundQuarters"]:
        notes.append("季報還沒有寫入。獲利品質要有相鄰兩季的 EPS 與毛利率、且沒有變差。")
    elif len(info["fundQuarters"]) < 2:
        notes.append(f"獲利品質目前只有 {'、'.join(info['fundQuarters'])}。還缺前一季，這項先不會算通過。")
    if info["roeAvailable"]:
        notes.append("ROE 是單季歸屬母公司淨利除以當季期末歸屬母公司權益。單季淨利與毛利只由官方累計數相減，沒有估算。")
    else:
        notes.append("ROE 還沒有同時取得淨利與權益的官方數字，這項先不算。")
    notes.append("毛利率是單季營業毛利除以單季營業收入。沒有毛利欄的產業不會通過獲利品質。")
    notes.append(f"排除地雷股含全額交割、處置股、注意股，以及 20 日均量低於 {MIN_AVG_VOLUME_LOTS} 張。")

    def slim(stock):
        keys = ("code", "name", "market", "exchange", "sector", "price", "changePct", "volLots", "pe", "yield",
                "revYoY", "totalScore", "rating", "tags", "riskFlags", "screenPassed", "screenTags", "fairValue",
                "defensiveZone", "buyZone", "tranches", "stopLoss", "targetPrice", "valStatus")
        return {key: stock.get(key) for key in keys}

    def preset(name):
        needed = PRESETS[name]
        rows = [s for s in stocks if s.get("market") != "ETF" and all(key in (s.get("screenPassed") or []) for key in needed)]
        rows.sort(key=lambda s: (s.get("totalScore") or 0, s.get("tradeValue") or 0), reverse=True)
        return [slim(s) for s in rows[:40]], len(rows)

    potential, potential_count = preset("potential")
    quality, quality_count = preset("quality")
    return {
        "minAvgVolumeLots": MIN_AVG_VOLUME_LOTS,
        "chaseGapPct": 15,
        "revenueMonthsRequired": 3,
        "instDaysRequired": 3,
        "priceDays": info["priceDays"],
        "instDays": info["instDays"],
        "revenueMonths": info["revenueMonths"],
        "fundQuarters": info["fundQuarters"],
        "roeAvailable": info["roeAvailable"],
        "revenueMonth": revenue_month,
        "tdccDate": tdcc_date,
        "fundamentalQuarter": fund_quarter,
        "latestPriceDate": info["latestPriceDate"],
        "potentialCount": potential_count,
        "qualityCount": quality_count,
        "potential": potential,
        "quality": quality,
        "notes": notes,
    }


def curate_lists(normal_stocks, etf_stocks):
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

    etf_by_cat = defaultdict(list)
    for e in etf_stocks:
        etf_by_cat[e.get("etfCategory", "主題型")].append(e)
    for cat in etf_by_cat:
        etf_by_cat[cat].sort(key=lambda x: (x["tradeValue"], x["volLots"]), reverse=True)

    hot_etfs_map = {}
    for cat, quota in (("市值型", 7), ("高股息", 9), ("科技半導體", 7), ("債券型", 7)):
        for e in etf_by_cat.get(cat, [])[:quota]:
            hot_etfs_map[e["code"]] = e
    for e in sorted(etf_stocks, key=lambda x: (x["tradeValue"], x["volLots"]), reverse=True):
        if len(hot_etfs_map) >= 30:
            break
        hot_etfs_map.setdefault(e["code"], e)
    hot_etfs = sorted(hot_etfs_map.values(), key=lambda x: (x["tradeValue"], x["volLots"]), reverse=True)[:30]
    return alpha_buy, hidden_gems, dividend_vault, hot_etfs


def main():
    print("=== AlphaTW Pro Max Ultimate Full-Market Pipeline ===")
    session = requests.Session()
    prev_summary, prev_stocks_by_code = load_previous_cache()
    prev_health_sources = (prev_summary.get("dataHealth") or {}).get("sources") or {}

    # 1. Global, US Supply Chain, USD/TWD, TAIEX (with previous-cache fallback)
    global_data, us_leaders, usd_twd, taiex, sox_pct = fetch_global_us_and_taiex()
    used_cache = {}
    if len(global_data) < 4 and prev_summary.get("globalMarkets"):
        global_data = prev_summary["globalMarkets"]
        used_cache["globalIndices"] = True
        print("[FALLBACK] globalMarkets restored from previous cache.")
    if len(taiex.get("candles", [])) < 20 and (prev_summary.get("taiex") or {}).get("candles"):
        taiex = prev_summary["taiex"]
        used_cache["taiexCandles"] = True
        print("[FALLBACK] taiex candles restored from previous cache.")
    # 2026-12-15：Yahoo 的加權指數日K在隔天早上常把前一交易日那根留成空白，去掉空白後最後一根會退回更早一天，
    # 盤前更新就會把首頁加權指數換成舊收盤。若抓到的最後一根比上次發布的還舊，就沿用上次發布的加權指數。
    prev_taiex = prev_summary.get("taiex") or {}
    prev_candles = prev_taiex.get("candles") or []
    new_candles = taiex.get("candles") or []
    if prev_candles and new_candles and str(new_candles[-1].get("time", "")) < str(prev_candles[-1].get("time", "")):
        print(
            f"[FALLBACK] taiex last candle {new_candles[-1].get('time')} older than published {prev_candles[-1].get('time')}; keeping published TAIEX.",
            flush=True,
        )
        taiex = prev_taiex
        # 沿用的是已經發布、比較新的那串日K，不是抓取失敗。不要把它記成「改用快取」而讓來源顯示失敗。
    if not us_leaders and (prev_summary.get("usSupplyChain") or {}).get("usLeaders"):
        us_leaders = prev_summary["usSupplyChain"]["usLeaders"]
        usd_twd = prev_summary["usSupplyChain"].get("usdTwd", usd_twd)

    # 2 & 3. Fetch TWSE, TPEx, TDCC, 3-Inst, Margin, and Risk Warnings concurrently
    with ThreadPoolExecutor(max_workers=8) as pool:
        f_twse_day = pool.submit(fetch_twse_daily_quotes, session)
        f_twse_pe = pool.submit(fetch_json_payload, session, "https://openapi.twse.com.tw/v1/exchangeReport/BWIBBU_ALL", "TWSE BWIBBU_ALL")
        f_twse_rev = pool.submit(fetch_json_payload, session, "https://openapi.twse.com.tw/v1/opendata/t187ap05_L", "TWSE Monthly Revenue")
        f_twse_ind = pool.submit(fetch_json_payload, session, "https://openapi.twse.com.tw/v1/opendata/t187ap03_L", "TWSE Industry Info")
        f_tpex_day = pool.submit(fetch_tpex_daily_quotes, session)
        f_tpex_pe = pool.submit(fetch_json_payload, session, "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_peratio_analysis", "TPEx PE/Yield/PB", (15, 60), 4)
        f_tpex_rev = pool.submit(fetch_json_payload, session, "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O", "TPEx Monthly Revenue", (15, 60), 4)
        f_tpex_ind = pool.submit(fetch_json_payload, session, "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O", "TPEx Industry Info", (15, 60), 4)
        f_tdcc = pool.submit(fetch_tdcc_dispersion, session)
        f_inst = pool.submit(fetch_institutional_and_margin, session)
        f_risk = pool.submit(fetch_risk_warnings, session)

        twse_day = f_twse_day.result() or []
        twse_pe = f_twse_pe.result() or []
        twse_rev = f_twse_rev.result() or []
        twse_ind = f_twse_ind.result() or []
        tpex_day = f_tpex_day.result() or []
        tpex_pe = f_tpex_pe.result() or []
        tpex_rev = f_tpex_rev.result() or []
        tpex_ind = f_tpex_ind.result() or []
        tdcc_map, tdcc_date = f_tdcc.result()
        inst_map, margin_map, inst_meta = f_inst.result()
        notice_codes, punish_map, full_cash = f_risk.result()

    inst_meta = inst_meta or {}
    if (
        not inst_meta.get("twseOk")
        or not inst_meta.get("tpexOk")
        or not inst_meta.get("twseMarginOk")
        or not inst_meta.get("tpexMarginOk")
    ):
        print("[RETRY] Chip data incomplete after concurrent fetch; retrying after other sources finished...", flush=True)
        retry_map, retry_margin, retry_meta = fetch_institutional_and_margin(session)
        if retry_map:
            inst_map.update(retry_map)
        for side in ("twse", "tpex"):
            if retry_meta.get(f"{side}Ok"):
                inst_meta[f"{side}Ok"] = True
                inst_meta[f"{side}Date"] = retry_meta.get(f"{side}Date")
                inst_meta[f"{side}Count"] = retry_meta.get(f"{side}Count")
            if retry_meta.get(f"{side}MarginOk"):
                inst_meta[f"{side}MarginOk"] = True
        if retry_margin:
            margin_map.update(retry_margin)

    # Fallback protection for TDCC / Inst / Margin / Valuation / Revenue from previous cache if API fails
    if not tdcc_map and prev_stocks_by_code:
        used_cache["tdccDispersion"] = True
        tdcc_date = (prev_summary.get("dataHealth") or {}).get("tdccDate", "")
        for c, ps in prev_stocks_by_code.items():
            tdcc_map[c] = {
                "major400Pct": ps.get("major400Pct", 0.0),
                "major1000Pct": ps.get("major1000Pct", 0.0),
                "shareholders": ps.get("shareholders", 0),
            }
        print("[FALLBACK] TDCC dispersion restored from previous cache.")
    inst_meta = inst_meta or {}
    if prev_stocks_by_code and not inst_meta.get("twseOk"):
        filled = fill_inst_from_cache(inst_map, prev_stocks_by_code, "上市")
        if filled:
            used_cache["instFlow"] = True
            print(f"[FALLBACK] TWSE institutional flow restored from previous cache ({filled} codes).")
    if prev_stocks_by_code and not inst_meta.get("tpexOk"):
        filled = fill_inst_from_cache(inst_map, prev_stocks_by_code, "上櫃")
        if filled:
            used_cache["instFlow"] = True
            print(f"[FALLBACK] TPEx institutional flow restored from previous cache ({filled} codes).")
    if not inst_map and prev_stocks_by_code:
        used_cache["instFlow"] = True
        fill_inst_from_cache(inst_map, prev_stocks_by_code, "上市")
        fill_inst_from_cache(inst_map, prev_stocks_by_code, "上櫃")
        print("[FALLBACK] Institutional flow restored from previous cache.")
    if prev_stocks_by_code and not inst_meta.get("twseMarginOk"):
        filled = fill_margin_from_cache(margin_map, prev_stocks_by_code, "上市")
        if filled:
            used_cache["marginBalance"] = True
            print(f"[FALLBACK] TWSE margin restored from previous cache ({filled} codes).")
    if prev_stocks_by_code and not inst_meta.get("tpexMarginOk"):
        filled = fill_margin_from_cache(margin_map, prev_stocks_by_code, "上櫃")
        if filled:
            used_cache["marginBalance"] = True
            print(f"[FALLBACK] TPEx margin restored from previous cache ({filled} codes).")
    if not margin_map and prev_stocks_by_code:
        used_cache["marginBalance"] = True
        fill_margin_from_cache(margin_map, prev_stocks_by_code, "上市")
        fill_margin_from_cache(margin_map, prev_stocks_by_code, "上櫃")
        print("[FALLBACK] Margin balance restored from previous cache.")
    if not notice_codes and not punish_map and prev_stocks_by_code:
        prev_risk_cnt = ((prev_health_sources.get("riskWarnings") or {}).get("count")) or 0
        if prev_risk_cnt > 0:
            used_cache["riskWarnings"] = True
            for c, ps in prev_stocks_by_code.items():
                rf = ps.get("riskFlags") or []
                if "🚨 處置股" in rf:
                    punish_map[c] = ps.get("riskDetail") or "處置股（分盤撮合／預收款券／暫停當沖）"
                if "⚠️ 注意股" in rf:
                    notice_codes.add(c)
            print(f"[FALLBACK] Risk warnings restored from previous cache (notice={len(notice_codes)}, punish={len(punish_map)}).")

    val_map = {}
    if prev_stocks_by_code and (not twse_pe or not tpex_pe):
        if not twse_pe:
            used_cache["twseValuation"] = True
        if not tpex_pe:
            used_cache["tpexValuation"] = True
        for c, ps in prev_stocks_by_code.items():
            val_map[c] = {
                "pe": safe_round(ps.get("pe"), 2),
                "yield": safe_round(ps.get("yield"), 2),
                "pb": safe_round(ps.get("pb"), 2),
                "dps": 0.0,
            }
        print("[FALLBACK] Valuation map seeded from previous cache.", flush=True)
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
    revenue_month = ""
    if prev_stocks_by_code and (not twse_rev or not tpex_rev):
        if not twse_rev:
            used_cache["twseRevenue"] = True
        if not tpex_rev:
            used_cache["tpexRevenue"] = True
        for c, ps in prev_stocks_by_code.items():
            if ps.get("sector") and ps.get("sector") != "其他":
                sector_map[c] = ps["sector"]
            rev_map[c] = {
                "revYoY": safe_round(ps.get("revYoY"), 2),
                "revMoM": safe_round(ps.get("revMoM"), 2),
                "revenueLastYear": ps.get("revenueLastYear"),
                "cumRevYoY": 0.0,
            }
        print("[FALLBACK] Revenue & sector map seeded from previous cache.", flush=True)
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
            "revenueLastYear": safe_round(row.get("營業收入-去年當月營收"), 0) or None,
            "cumRevYoY": safe_round(row.get("累計營業收入-前期比較增減(%)"), 2),
        }
        if not revenue_month:
            revenue_month = month_key(row.get("資料年月") or row.get("YearMonth") or row.get("年月"))

    for row in twse_ind:
        code = str(row.get("公司代號", "")).strip()
        if code and code not in sector_map:
            sector_map[code] = normalize_sector(row.get("產業別", ""))

    for row in tpex_ind:
        code = str(row.get("SecuritiesCompanyCode", "")).strip()
        if code and code not in sector_map:
            sector_map[code] = normalize_sector(row.get("SecuritiesIndustryCode", ""))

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
        change_pct = round((change_val / prev_close) * 100.0, 2) if prev_close > 0 else 0.0
        if abs(change_pct) > 100:
            change_pct = 0.0

        vol_lots = int(round(shares / 1000.0))
        val = val_map.get(code, {})
        rev = rev_map.get(code, {})
        tdcc = tdcc_map.get(code, {})
        inst = inst_map.get(code, {})
        mrg = margin_map.get(code, {})

        etf_cat = infer_etf_category(code, name) if is_etf else ""
        etf_group, etf_trait, etf_audience = get_etf_profile(code, name, etf_cat) if is_etf else ("", "", "")
        sector = "ETF" if is_etf else sector_map.get(code, "其他")

        prev_tdcc_date = (prev_summary.get("dataHealth") or {}).get("tdccDate", "")
        prev_st = prev_stocks_by_code.get(code, {})
        cur_m400 = tdcc.get("major400Pct", 0.0)
        cur_holders = tdcc.get("shareholders", 0)
        if tdcc_date and prev_tdcc_date and tdcc_date != prev_tdcc_date and prev_st:
            m400_delta = round(cur_m400 - safe_float(prev_st.get("major400Pct"), cur_m400), 2)
            holders_delta = int(cur_holders - int(safe_float(prev_st.get("shareholders"), cur_holders)))
        else:
            m400_delta = round(safe_float(prev_st.get("major400Delta"), 0.0), 2)
            holders_delta = int(safe_float(prev_st.get("shareholdersDelta"), 0))

        div_yield = val.get("yield", 0.0)
        if is_etf and div_yield <= 0 and code in ETF_META_MAP:
            div_yield = ETF_META_MAP[code]["yield"]

        inst_net = inst.get("instNetLots", 0)
        inst_vol_ratio = round((inst_net / max(vol_lots, 1)) * 100.0, 1) if vol_lots > 0 else 0.0

        # Risk Radar Flags & Concrete Trading Restriction Details (Notice/Punish/Volatility)
        risk_flags = []
        risk_details = []
        if code in full_cash:
            risk_flags.append("🚫 全額交割")
            risk_details.append("證交所變更交易方法且標記全額交割（TWT85U **），須預收全額款券")
        if code in punish_map:
            risk_flags.append("🚨 處置股")
            raw_measure = str(punish_map.get(code) or "").strip()
            if raw_measure and raw_measure != "處置股":
                risk_details.append(f"處置交易限制：{raw_measure}（分盤撮合、多數須預收款券且無法當沖）")
            else:
                risk_details.append("處置交易限制：採人工管制分盤撮合（每 5 或 20 分鐘），多數須預收款券且暫停當沖")
        if code in notice_codes:
            risk_flags.append("⚠️ 注意股")
            risk_details.append("證交所／櫃買注意股：短線價量或週轉率異常，留意劇烈波動及進入處置風險")
        if not is_etf:
            if rev.get("revYoY", 0.0) <= -25.0:
                risk_flags.append("🚨 營收衰退警示")
                risk_details.append(f"基本面警訊：最新月營收年減 {rev.get('revYoY', 0.0):.1f}%，慎防基本面下修")
            if abs(change_pct) >= 7.5:
                risk_flags.append("⚠️ 高波動注意" if change_pct < 0 else "⚠️ 追高注意")
                risk_details.append(f"短期波動偏大（單日 {change_pct:+.1f}%），請勿單筆重壓並嚴守停損")
            if val.get("pe", 0.0) >= 65.0:
                risk_flags.append("⚠️ 高估值風險")
                risk_details.append(f"本益比偏高（{val.get('pe', 0.0):.1f}x），市場預期已高須留意回檔")

        base_item = {
            "code": code,
            "name": name,
            "market": market,
            "exchange": market_origin,
            "sector": sector,
            "etfCategory": etf_cat,
            "etfGroup": etf_group,
            "etfTrait": etf_trait,
            "etfAudience": etf_audience,
            "price": round(close_p, 2),
            "open": round(open_p if open_p > 0 else close_p, 2),
            "high": round(high_p if high_p > 0 else close_p, 2),
            "low": round(low_p if low_p > 0 else close_p, 2),
            "change": round(change_val, 2),
            "changePct": change_pct,
            "volLots": vol_lots,
            "tradeValue": round(trade_value / 1e8, 3),
            "pe": val.get("pe", 0.0),
            "pb": val.get("pb", 0.0),
            "yield": round(div_yield, 2),
            "dps": val.get("dps", 0.0),
            "revYoY": rev.get("revYoY", 0.0),
            "revMoM": rev.get("revMoM", 0.0),
            "revenueLastYear": rev.get("revenueLastYear"),
            "cumRevYoY": rev.get("cumRevYoY", 0.0),
            "major400Pct": cur_m400,
            "major1000Pct": tdcc.get("major1000Pct", 0.0),
            "major400Delta": m400_delta,
            "shareholders": cur_holders,
            "shareholdersDelta": holders_delta,
            "instNetLots": inst_net,
            "foreignNetLots": inst.get("foreignNetLots", 0),
            "trustNetLots": inst.get("trustNetLots", 0),
            "instVolRatio": inst_vol_ratio,
            "marginDiff": mrg.get("marginDiff", 0),
            "shortDiff": mrg.get("shortDiff", 0),
            "chipSignals": [],
            "riskFlags": risk_flags[:3],
            "riskDetail": "；".join(risk_details[:2]),
            "nextExDiv": None,
        }

        scored = score_security(base_item, sox_pct)
        base_item.update(scored)
        base_item.pop("dps", None)
        all_stocks.append(base_item)

    today = datetime.now(TW_TZ).date()
    twse_dates = [market_trade_date(row.get("Date")) for row in twse_day]
    twse_quote_date = max((stamp for stamp in twse_dates if stamp and stamp <= today), default=None)
    prev_twse_date = market_trade_date((prev_health_sources.get("twseQuotes") or {}).get("sourceTradeDate"))
    if twse_quote_date and prev_twse_date and twse_quote_date < prev_twse_date and prev_stocks_by_code:
        print(
            f"[FALLBACK] TWSE quotes {twse_quote_date} older than published {prev_twse_date}; keeping previous listed quotes.",
            flush=True,
        )
        twse_day = []
        twse_quote_date = None
        trade_date_roc = ""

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

    tpex_dates = [(market_trade_date(row.get("Date")), row) for row in tpex_day]
    tpex_date = max((stamp for stamp, _ in tpex_dates if stamp and stamp <= today), default=None)
    tpex_day = [row for stamp, row in tpex_dates if tpex_date and stamp == tpex_date]
    prev_tpex_date = market_trade_date((prev_health_sources.get("tpexQuotes") or {}).get("sourceTradeDate"))
    if tpex_date and prev_tpex_date and tpex_date < prev_tpex_date and prev_stocks_by_code:
        print(
            f"[FALLBACK] TPEx quotes {tpex_date} older than published {prev_tpex_date}; keeping previous OTC quotes.",
            flush=True,
        )
        tpex_day = []
        tpex_date = None
    if tpex_date and twse_quote_date and tpex_date < twse_quote_date and prev_stocks_by_code:
        print(
            f"[FALLBACK] TPEx quotes {tpex_date} older than TWSE {twse_quote_date}; keeping previous OTC quotes.",
            flush=True,
        )
        tpex_day = []
        tpex_date = None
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

    # Exchange-level cache fallback if TWSE or TPEx quotes temporarily timed out
    if not twse_day and prev_stocks_by_code:
        used_cache["twseQuotes"] = True
        for ps in prev_stocks_by_code.values():
            if ps.get("exchange") == "上市" and ps["code"] not in seen_codes:
                seen_codes.add(ps["code"])
                all_stocks.append(dict(ps))
        if not trade_date_roc:
            trade_date_roc = str(prev_summary.get("tradeDateRoc") or "")
        print("[FALLBACK] TWSE quotes restored from previous cache.")
    if not tpex_day and prev_stocks_by_code:
        used_cache["tpexQuotes"] = True
        for ps in prev_stocks_by_code.values():
            if ps.get("exchange") == "上櫃" and ps["code"] not in seen_codes:
                seen_codes.add(ps["code"])
                all_stocks.append(dict(ps))
        print("[FALLBACK] TPEx quotes restored from previous cache.")

    print(f"[OK] Total merged Taiwan securities: {len(all_stocks)}")
    stock_by_code = {s["code"]: s for s in all_stocks}

    # 3.5 Full-market same-day sync (intraday OR when TWSE OpenAPI lags behind today's date)
    twse_date = market_trade_date(trade_date_roc)
    official_iso = twse_date.isoformat() if twse_date and tpex_date and tpex_date == twse_date else ""
    quotes_fresh = bool(official_iso) and not used_cache.get("twseQuotes") and not used_cache.get("tpexQuotes")
    history = load_screen_history()
    if revenue_month and not used_cache.get("twseRevenue"):
        record_revenue(history, revenue_month, [{"code": code, "market": "上市", "revYoY": row.get("revYoY")} for code, row in rev_map.items()])
    if quotes_fresh:
        record_prices(history, official_iso, all_stocks)
        if not used_cache.get("instFlow"):
            record_institutional(history, official_iso, all_stocks)
    fund_quarter = ""
    n_eps = n_gm = n_otc = 0
    try:
        synced = sync_statement_history(history, datetime.now(TW_TZ).date())
        print(f"[OK] Fundamentals single-quarter through {synced or '--'}")
    except Exception as exc:
        print(f"[WARN] Fundamentals unavailable ({type(exc).__name__})")
    fund_quarter, n_eps, n_gm, n_otc = fundamental_counts(history)
    print(f"[OK] Fundamentals quarter={fund_quarter or '--'} eps={n_eps} margin={n_gm}")
    save_screen_history(history)
    close_board = None
    if quotes_fresh:
        close_stocks = [copy.deepcopy(stock) for stock in all_stocks]
        annotate_screen(close_stocks, history)
        close_normal = [stock for stock in close_stocks if stock["market"] != "ETF"]
        close_etf = [stock for stock in close_stocks if stock["market"] == "ETF"]
        close_alpha, close_gems, close_div, close_etfs = curate_lists(close_normal, close_etf)
        close_smart, _close_stats, close_ignition = build_smart_money_and_ignition(close_normal, tdcc_date)
        close_board = {
            "tradeDate": official_iso,
            "intradaySyncedCount": 0,
            "picks": {"alphaBuy": close_alpha, "hiddenGems": close_gems, "dividendVault": close_div, "hotEtfs": close_etfs},
            "smartMoneyPicks": close_smart,
            "ignitionPicks": close_ignition,
        }
    mis_date_roc, intraday_synced_count = overlay_intraday_mis_quotes(taiex, all_stocks, stock_by_code, sox_pct, trade_date_roc)
    if mis_date_roc:
        trade_date_roc = mis_date_roc

    # 盤中同步若已把今天的 K 棒補上，這串日K就是有效的，不要再標成快取失敗。
    last_candle = str(((taiex.get("candles") or [{}])[-1]).get("time") or "")
    today_iso = datetime.now(TW_TZ).date().isoformat()
    if len(taiex.get("candles") or []) >= 60 and last_candle >= today_iso:
        used_cache.pop("taiexCandles", None)

    # Do not write any market files or advance timestamps on stale/undated input.
    try:
        check_market_publication(trade_date_roc, prev_summary, datetime.now(TW_TZ).date())
    except ValueError as exc:
        old = market_trade_date((prev_summary.get("dataHealth") or {}).get("tradeDate") or prev_summary.get("tradeDateRoc"))
        new = market_trade_date(trade_date_roc)
        if old and new and new < old:
            print(f"[SKIP] 這次行情日 {new} 比已發布的 {old} 舊，不覆蓋。", flush=True)
            return
        raise

    normal_stocks = [s for s in all_stocks if s["market"] != "ETF"]
    etf_stocks = [s for s in all_stocks if s["market"] == "ETF"]

    # 4. US-TW Supply Chain & TSM ADR Premium
    us_supply_chain = build_us_supply_chain(us_leaders, usd_twd, stock_by_code)

    # 5. Ex-Dividend Calendar (TWT48U_ALL with cache fallback)
    ex_dividend_calendar = fetch_ex_dividend_calendar(session, stock_by_code)
    if not ex_dividend_calendar and prev_summary.get("exDividendCalendar"):
        ex_dividend_calendar = prev_summary["exDividendCalendar"]
        used_cache["exDividend"] = True
        print("[FALLBACK] Ex-dividend calendar restored from previous cache.")
    for ev in ex_dividend_calendar:
        st = stock_by_code.get(ev.get("code"))
        if st and not st.get("nextExDiv"):
            st["nextExDiv"] = {
                "exDate": ev.get("exDate", ""),
                "exType": ev.get("exType", "息"),
                "cashDividend": ev.get("cashDividend", 0.0),
                "stockDividend": ev.get("stockDividend", 0.0),
                "singleYieldPct": ev.get("singleYieldPct", 0.0),
            }

    # 6. Smart Money Radar & Intraday Ignition
    annotate_screen(all_stocks, history)
    normal_stocks = [s for s in all_stocks if s["market"] != "ETF"]
    etf_stocks = [s for s in all_stocks if s["market"] == "ETF"]
    smart_money_picks, smart_money_stats, ignition_picks = build_smart_money_and_ignition(normal_stocks, tdcc_date)
    if not smart_money_picks and close_board and close_board.get("smartMoneyPicks"):
        smart_money_picks = close_board["smartMoneyPicks"]
        ignition_picks = close_board.get("ignitionPicks") or ignition_picks
        smart_money_stats = {"tdccDate": tdcc_date, "topCount": len(smart_money_picks), "qualifiedCount": len(smart_money_picks)}
        print("[WARN] Live smart-money history was empty; kept the close-board list")

    # 7. Market Breadth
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

    # 8. Sector Heatmap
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

    # 9. Four Curated Lists
    alpha_buy, hidden_gems, dividend_vault, hot_etfs = curate_lists(normal_stocks, etf_stocks)

    all_stocks.sort(key=lambda x: (x["totalScore"], x["tradeValue"]), reverse=True)
    updated_at = datetime.now(TW_TZ).strftime("%Y-%m-%d %H:%M:%S (台灣時間)")
    all_sectors = sorted({s["sector"] for s in all_stocks if s["sector"]})

    # Build comprehensive Data Health telemetry with per-source lastSuccessAt & cache fallback status
    def make_src(key, label, count, min_ok):
        cached = bool(used_cache.get(key))
        ok = (count >= min_ok) and not cached
        prev_ts = (prev_health_sources.get(key) or {}).get("lastSuccessAt", "")
        last_ok = updated_at if ok else (prev_ts or updated_at)
        return {
            "label": label,
            "count": count,
            "ok": ok,
            "usedCache": cached,
            "lastSuccessAt": last_ok,
        }

    health_sources = {
        "twseQuotes": make_src("twseQuotes", "TWSE 上市收盤行情", len(twse_day), 500),
        "twseValuation": make_src("twseValuation", "TWSE 本益比/殖利率", len(twse_pe), 500),
        "twseRevenue": make_src("twseRevenue", "TWSE 上市月營收", len(twse_rev), 500),
        "tpexQuotes": make_src("tpexQuotes", "TPEx 上櫃收盤行情", len(tpex_day), 500),
        "tpexValuation": make_src("tpexValuation", "TPEx 上櫃估值", len(tpex_pe), 300),
        "tpexRevenue": make_src("tpexRevenue", "TPEx 上櫃月營收", len(tpex_rev), 300),
        "tdccDispersion": make_src("tdccDispersion", "TDCC 集保股權分散", len(tdcc_map), 500),
        "instFlow": make_src("instFlow", "三大法人買賣超", len(inst_map), 500),
        "marginBalance": make_src("marginBalance", "融資融券餘額", len(margin_map), 500),
        "exDividend": make_src("exDividend", "除權息預告表", len(ex_dividend_calendar), 0),
        "riskWarnings": make_src("riskWarnings", "注意與處置股公告", len(notice_codes) + len(punish_map), 0),
        "globalIndices": make_src("globalIndices", "全球 8 大總經指標", len(global_data), 6),
        "taiexCandles": make_src("taiexCandles", "加權指數歷史日K", len(taiex.get("candles", [])), 60),
        "fundamentals": make_src("fundamentals", "季報 EPS／毛利率", n_eps, 500),
    }
    for key, stamp in (("twseQuotes", twse_date), ("tpexQuotes", tpex_date)):
        health_sources[key]["sourceTradeDate"] = stamp.isoformat() if stamp else None
        health_sources[key]["dataDate"] = health_sources[key]["sourceTradeDate"]
    # 2026-12-15：交易所收盤檔落後、但盤後同步已把幾乎全市場價格補到較新的交易日時，
    # 把該邊的資料日改記成補到的交易日（來源檔本身的日期仍留在 sourceTradeDate），避免首頁誤報「資料過期」。
    synced_iso = roc_to_iso(trade_date_roc) if trade_date_roc else ""
    if (
        mis_date_roc
        and synced_iso
        and all_stocks
        and intraday_synced_count >= math.ceil(len(all_stocks) * 0.9)
    ):
        for key in ("twseQuotes", "tpexQuotes"):
            src = health_sources[key]
            if not src.get("usedCache") and src.get("dataDate") and src["dataDate"] < synced_iso:
                src["dataDate"] = synced_iso
                src["syncedFromOverlay"] = True
    health_sources["tdccDispersion"]["dataDate"] = tdcc_date or None
    health_sources["twseRevenue"]["dataDate"] = revenue_month or None
    health_sources["tpexRevenue"]["dataDate"] = revenue_month or None
    health_sources["instFlow"]["dataDate"] = resolve_inst_flow_date(
        bool(inst_meta.get("twseOk")),
        bool(inst_meta.get("tpexOk")),
        inst_meta.get("twseDate"),
        inst_meta.get("tpexDate"),
        bool(used_cache.get("instFlow")),
        prev_health_sources,
    )
    health_sources["instFlow"]["twseDate"] = inst_meta.get("twseDate")
    health_sources["instFlow"]["tpexDate"] = inst_meta.get("tpexDate")
    health_sources["fundamentals"]["dataDate"] = fund_quarter or None
    preserve_cached_data_dates(health_sources, prev_health_sources)
    if history_coverage(history).get("roeAvailable"):
        health_sources["fundamentals"]["note"] = "單季數字由官方年初累計數相減。ROE 是單季歸屬母公司淨利除以當季期末權益。"
    else:
        health_sources["fundamentals"]["note"] = "單季數字由官方年初累計數相減。ROE 還沒有同時取得淨利與權益。"
    health_warnings = []
    if twse_date and tpex_date and twse_date != tpex_date:
        health_warnings.append(f"交易所行情日期不同：上市 {twse_date}／上櫃 {tpex_date}")
    inst_twse_date = inst_meta.get("twseDate")
    inst_tpex_date = inst_meta.get("tpexDate")
    if inst_twse_date and inst_tpex_date and inst_twse_date != inst_tpex_date:
        health_warnings.append(f"三大法人日期不同：上市 {inst_twse_date}／上櫃 {inst_tpex_date}")
    for v in health_sources.values():
        if not v["ok"]:
            cnt = v["count"]
            reason = "改用前次快取" if v["usedCache"] else f"筆數異常（{cnt} 筆）"
            health_warnings.append(f"{v['label']} {reason}")
    data_health = {
        "status": "healthy" if not health_warnings else "degraded",
        "updatedAt": updated_at,
        "tradeDate": roc_to_iso(trade_date_roc or prev_summary.get("tradeDateRoc", "")),
        "tdccDate": tdcc_date,
        "totalSecurities": len(all_stocks),
        "intradaySyncedCount": intraday_synced_count,
        "sourceLabels": ["TWSE 證交所", "TPEx 櫃買中心", "TDCC 集保", "Yahoo Finance"],
        "sources": health_sources,
        "warnings": health_warnings,
        "nanSanitizedCount": 0,
    }

    try:
        # Yahoo may blank a previously published session; keep that day and
        # measure the index change against the previous trading day's close.
        taiex = repair_taiex_candle_gaps(taiex, prev_taiex)
    except Exception as exc:
        print(f"[WARN] taiex candle gap repair failed: {exc}", flush=True)

    taiex = sync_taiex_summary(retain_taiex_same_day_data(taiex, prev_taiex))

    market_regime = compute_market_regime(taiex, global_data, breadth)

    # Build Unified 4-Pillar Deep Research Architecture (shared across Website & 08:00 Telegram Briefing)
    # Pillar 1: 【提早布局潛力股】— fundamental/revenue momentum + reasonable valuation + NOT yet overheated
    early_pool = [
        s for s in normal_stocks
        if s["revYoY"] >= 12.0
        and 6.0 <= s["pe"] <= 24.0
        and -5.0 <= s["changePct"] <= 6.5
        and s["volLots"] >= 150
        and s["price"] >= 15.0
        and "*" not in s["name"]
        and "🚨 處置股" not in (s.get("riskFlags") or [])
    ]
    if len(early_pool) < 10:
        early_pool = [
            s for s in normal_stocks
            if s["revYoY"] > 5.0 and 5.0 <= s["pe"] <= 30.0 and s["changePct"] <= 7.0 and s["volLots"] >= 100 and "*" not in s["name"]
        ]
    early_positioning = []
    for s in sorted(
        early_pool,
        key=lambda x: (x["valueGrowthScore"] * 0.55 + x["totalScore"] * 0.45, x["revYoY"]),
        reverse=True,
    )[:12]:
        hl = [f"營收YoY {s['revYoY']:+.0f}%", f"PE {s['pe']:.1f}x"]
        if s["yield"] >= 3.5:
            hl.append(f"殖利率 {s['yield']:.1f}%")
        elif s["pb"] > 0:
            hl.append(f"PB {s['pb']:.2f}x")
        item = dict(s)
        item["researchHighlight"] = " / ".join(hl[:3])
        early_positioning.append(item)

    # Pillar 2: 【穩健存股標的】— sustainable cash yield (4.8%-10.5%), reasonable PE, solid liquidity & defense
    steady_div_pool = [
        s for s in normal_stocks
        if 4.8 <= s["yield"] <= 10.5
        and 6.0 <= s["pe"] <= 18.0
        and s["revYoY"] >= -10.0
        and s["volLots"] >= 300
        and s["price"] >= 15.0
        and "*" not in s["name"]
        and "-KY" not in s["name"]
        and "🚨 處置股" not in (s.get("riskFlags") or [])
    ]
    if len(steady_div_pool) < 10:
        steady_div_pool = [
            s for s in normal_stocks
            if 4.5 <= s["yield"] <= 12.0 and 5.0 <= s["pe"] < 20.0 and s["volLots"] >= 150 and "*" not in s["name"]
        ]
    steady_dividend = []
    for s in sorted(
        steady_div_pool,
        key=lambda x: (x["dividendScore"] * 0.55 + x["totalScore"] * 0.30 + min(x["major400Pct"], 80) * 0.15, x["yield"]),
        reverse=True,
    )[:12]:
        hl = [f"殖利率 {s['yield']:.1f}%", f"PE {s['pe']:.1f}x"]
        if s.get("estDividend", 0) > 0:
            hl.append(f"預估年配 {s['estDividend']:.2f}元")
        if s.get("major400Pct", 0) >= 55:
            hl.append(f"大戶 {s['major400Pct']:.0f}%")
        item = dict(s)
        item["researchHighlight"] = " / ".join(hl[:3])
        item["accumulateTip"] = f"建議於 {s.get('defensiveZone', '--')} 分 2~3 批逢回承接，長抱領息不追高"
        steady_dividend.append(item)

    # Pillar 3: 【精選 ETF 觀察】— clearly separated Market-Cap vs High-Dividend / Strategy ETFs
    mc_etfs = sorted(
        [e for e in etf_stocks if e.get("etfCategory") == "市值型" and e["volLots"] >= 100],
        key=lambda x: (x["code"] in ("0050", "006208", "00692", "00850", "00922", "00923"), x["tradeValue"], x["volLots"]),
        reverse=True,
    )[:6]
    hd_etfs = sorted(
        [e for e in etf_stocks if e.get("etfCategory") in ("高股息", "科技半導體", "債券型") and e["volLots"] >= 200],
        key=lambda x: (x["code"] in ("00878", "0056", "00919", "00713", "00929", "00881", "00937B", "00679B"), x["tradeValue"], x["yield"]),
        reverse=True,
    )[:8]

    # Pillar 4: 【大戶提前佈局雷達】— TDCC weekly dispersion + T86/TPEx 3-Inst + Margin concentration
    sm_radar_items = []
    for s in smart_money_picks[:12]:
        item = dict(s)
        m400_d = item.get("major400Delta", 0.0)
        h_d = item.get("shareholdersDelta", 0)
        chip_notes = [f"400張大戶 {item.get('major400Pct', 0):.1f}%"]
        if item.get("major1000Pct", 0) > 0:
            chip_notes.append(f"千張 {item['major1000Pct']:.1f}%")
        if m400_d != 0:
            chip_notes.append(f"週變動 {m400_d:+.2f}%")
        if item.get("instNetLots", 0) != 0:
            chip_notes.append(f"法人 {item['instNetLots']:+,}張")
        if item.get("marginDiff", 0) != 0:
            chip_notes.append(f"融資 {item['marginDiff']:+,}張")
        item["chipSummary"] = "｜".join(chip_notes[:4])
        sm_radar_items.append(item)

    research_pillars = {
        "updatedAt": updated_at,
        "earlyPositioning": early_positioning,
        "steadyDividend": steady_dividend,
        "curatedEtfs": {
            "marketCap": mc_etfs,
            "highDivStrategy": hd_etfs,
        },
        "smartMoneyRadar": {
            "tdccDate": tdcc_date,
            "updateNote": "集保股權分散表（TDCC 400張/1,000張大戶與股東人數）為每週定期更新，三大法人與融資融券為每日盤後結算，均非盤中即時跳動數據。",
            "items": sm_radar_items,
        },
    }

    market_summary = {
        "updatedAt": updated_at,
        "tradeDateRoc": trade_date_roc or prev_summary.get("tradeDateRoc", ""),
        "dataHealth": data_health,
        "marketRegime": market_regime,
        "taiex": taiex,
        "globalMarkets": global_data,
        "usSupplyChain": us_supply_chain,
        "exDividendCalendar": ex_dividend_calendar,
        "breadth": breadth,
        "sectorHeatmap": sector_heatmap,
        "sectors": all_sectors,
        "smartMoneyStats": smart_money_stats,
        "smartMoneyPicks": smart_money_picks,
        "ignitionPicks": ignition_picks,
        "researchPillars": research_pillars,
        "picks": {
            "alphaBuy": alpha_buy,
            "hiddenGems": hidden_gems,
            "dividendVault": dividend_vault,
            "hotEtfs": hot_etfs,
        },
        "closeBoard": close_board or {},
        "screen": screen_public(all_stocks, history, revenue_month, tdcc_date, fund_quarter),
    }

    compact_stocks = [
        {
            "code": s["code"],
            "name": s["name"],
            "market": s["market"],
            "exchange": s["exchange"],
            "sector": s["sector"],
            "etfCategory": s["etfCategory"],
            "etfGroup": s.get("etfGroup", ""),
            "etfTrait": s.get("etfTrait", ""),
            "etfAudience": s.get("etfAudience", ""),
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
            "revenueLastYear": s.get("revenueLastYear"),
            "totalScore": s["totalScore"],
            "valueGrowthScore": s["valueGrowthScore"],
            "dividendScore": s["dividendScore"],
            "momentumScore": s["momentumScore"],
            "rating": s["rating"],
            "tags": s["tags"],
            "major400Pct": s["major400Pct"],
            "major1000Pct": s["major1000Pct"],
            "major400Delta": s.get("major400Delta", 0.0),
            "shareholders": s["shareholders"],
            "shareholdersDelta": s.get("shareholdersDelta", 0),
            "instNetLots": s["instNetLots"],
            "foreignNetLots": s["foreignNetLots"],
            "trustNetLots": s["trustNetLots"],
            "instVolRatio": s["instVolRatio"],
            "marginDiff": s["marginDiff"],
            "shortDiff": s["shortDiff"],
            "chipSignals": s["chipSignals"],
            "riskFlags": s.get("riskFlags", []),
            "riskDetail": s.get("riskDetail", ""),
            "screenPassed": s.get("screenPassed") or [],
            "screenTags": s.get("screenTags") or [],
            "nextExDiv": s.get("nextExDiv"),
            "fairValue": s.get("fairValue", s["price"]),
            "valStatus": s.get("valStatus", "合理估值區間"),
            "mosPct": s.get("mosPct", 6.0),
            "defensiveZone": s.get("defensiveZone", s.get("buyZone", "")),
            "tranches": s.get("tranches", []),
            "stopLoss": s.get("stopLoss", 0.0),
            "targetPrice": s.get("targetPrice", 0.0),
        }
        for s in all_stocks
    ]

    os.makedirs("data", exist_ok=True)
    nan_counter = [0]
    clean_summary = sanitize_json(market_summary, nan_counter)
    clean_all_payload = sanitize_json(
        {
            "updatedAt": updated_at,
            "tradeDateRoc": trade_date_roc or prev_summary.get("tradeDateRoc", ""),
            "count": len(compact_stocks),
            "dataHealth": {
                "status": data_health["status"],
                "updatedAt": updated_at,
                "tradeDate": data_health["tradeDate"],
                "intradaySyncedCount": intraday_synced_count,
                "warnings": health_warnings,
                "nanSanitizedCount": nan_counter[0],
            },
            "stocks": compact_stocks,
        },
        nan_counter,
    )
    clean_summary["dataHealth"]["nanSanitizedCount"] = nan_counter[0]
    clean_all_payload["dataHealth"]["nanSanitizedCount"] = nan_counter[0]

    with open("data/market_summary.json", "w", encoding="utf-8") as f:
        json.dump(clean_summary, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    with open("data/all_stocks.json", "w", encoding="utf-8") as f:
        json.dump(clean_all_payload, f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    index_keys = ("code", "name", "market", "exchange", "sector", "etfCategory", "price", "changePct", "tradeValue")
    with open("data/search_index.json", "w", encoding="utf-8") as f:
        json.dump({"stocks": [{k: stock.get(k) for k in index_keys} for stock in clean_all_payload["stocks"]]},
                  f, ensure_ascii=False, separators=(",", ":"), allow_nan=False)

    summary_kb = os.path.getsize("data/market_summary.json") / 1024
    all_kb = os.path.getsize("data/all_stocks.json") / 1024
    risk_flagged_cnt = sum(1 for s in all_stocks if s.get("riskFlags"))
    print(f"[DONE] data/market_summary.json ({summary_kb:.1f} KB) | updatedAt={updated_at}")
    print(f"[DONE] data/all_stocks.json ({all_kb:.1f} KB, {len(compact_stocks)} stocks, riskFlagged={risk_flagged_cnt}) | updatedAt={updated_at}")
    print(f"[HEALTH] status={data_health['status']}, warnings={len(health_warnings)}, nanSanitized={nan_counter[0]}, intradaySynced={intraday_synced_count}/{len(all_stocks)}, sourcesOk={sum(1 for v in health_sources.values() if v['ok'])}/{len(health_sources)}")
    print("=== LIVE QUOTE AUDIT (100% TWSE/TPEx/Yahoo Official Data) ===")
    g_map = {g["symbol"]: g for g in global_data}
    print(f"  ^TWII (加權指數): {taiex['price']:,.2f} ({taiex['changePct']:+.2f}%) | TradeDateROC={trade_date_roc}")
    if "^GSPC" in g_map:
        print(f"  ^GSPC (S&P 500): {g_map['^GSPC']['price']:,.2f} ({g_map['^GSPC']['changePct']:+.2f}%)")
    for chk in ("2330", "2454", "2317", "0050", "00878", "6488", "8069", "2539"):
        st = stock_by_code.get(chk)
        if st:
            print(f"  {st['code']} {st['name']} [{st['market']}]: {st['price']} ({st['changePct']:+.2f}%) | PE={st['pe']} | Yield={st['yield']}% | YoY={st['revYoY']}%")
    problem = quote_update_error(data_health)
    if problem:
        print(f"[FAIL] market data update is missing or stale: {problem}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
