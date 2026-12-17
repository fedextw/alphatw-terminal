"""Simulated 300,000 TWD book. No broker, no live orders. Fills use the site's own closes."""

import json
import os
import re
import tempfile
from collections import defaultdict
from copy import deepcopy
from datetime import date, datetime
from decimal import Decimal, ROUND_FLOOR, ROUND_HALF_UP
from pathlib import Path
from zoneinfo import ZoneInfo

try:
    from .screen_filters import (
        consecutive_positive,
        landmine_reasons,
        months_consecutive,
        moving_average,
        quarters_adjacent,
    )
    from .screen_history import load as load_history
    from .screen_history import metrics_for
except ImportError:
    from screen_filters import (
        consecutive_positive,
        landmine_reasons,
        months_consecutive,
        moving_average,
        quarters_adjacent,
    )
    from screen_history import load as load_history
    from screen_history import metrics_for

TAIPEI = ZoneInfo("Asia/Taipei")
ROOT = Path(__file__).resolve().parents[1]
BOOK_PATH = ROOT / "data" / "ai_team_book.json"
SUMMARY_PATH = ROOT / "data" / "market_summary.json"
STOCKS_PATH = ROOT / "data" / "all_stocks.json"
HISTORY_PATH = ROOT / "data" / "screen_history.json"

START_CASH = 300_000
START_DATE = date(2026, 12, 11)
END_DATE = date(2027, 6, 11)
TOTAL_DAYS = (END_DATE - START_DATE).days
FEE_RATE = Decimal("0.001425")
TAX_RATE = Decimal("0.003")
MIN_NAMES = 6
MAX_NAMES = 10
TARGET_NAMES = 8
MAX_NAME = 0.20
MAX_SECTOR = 0.40
CASH_FLOOR = 0.10
MIN_AVG_LOTS = 500
MIN_TRADE_YI = 0.2
MIN_UPSIDE = 0.08
STOP_GAP = 0.08
MAX_LOSS = 0.15
REPLACE_GAP = 8
WEEKLY_REPLACEMENTS = 2
SHADOW_START = date(2026, 12, 17)
SHADOW_CHASE = 1.25
SHADOW_DRAWDOWN = 0.10
SHADOW_REVIEW_GAP = 5
SHADOW_MAX_PER_INDUSTRY = 3
SHADOW_WEIGHTS = {"六十日": 0.30, "高點": 0.25, "營收": 0.15, "獲利": 0.15, "籌碼": 0.15}
SHADOW_NOTE = (
    "影子帳本從 2026-12-17 以 30 萬元另記，不改正式帳本，也不會真的下單。"
    "拿掉合理價至少要高 8% 的門檻，收盤高於月線 25% 以內才買。"
    "分數以 60 日漲幅、以及接近目前收盤歷史的最高價為主，再看月營收年增、獲利品質、法人籌碼。"
    "同一產業最多 3 檔；標成「其他」的股票不視為同一產業。"
    "組合從高點回吐 10% 就全部賣出，等加權指數站回月線再買。"
    "檢討至少隔 5 個交易日。每筆都記原因、目標價、停損價。"
)
WEIGHTS = {"營收": 0.25, "獲利": 0.25, "估值": 0.20, "趨勢": 0.15, "籌碼": 0.10, "流動性": 0.05}
HOLD_PLAN = "到目標價或停損價就賣。每個新的一週檢討一次，條件變差，或分數落後其他候選 8 分以上才換，一週最多換 2 檔。沒有賣出的話，最長抱到 2027-06-11。"
RULES = (
    "這是模擬。起始資金 300,000 元，從 2026-12-11 算到 2027-06-11，一共 182 天。沒有連接券商，也不會真的下單。買賣都用網站當天的收盤價。",
    "股票池是網站資料裡的上市與上櫃普通股，不限潛力股或優質好股。指數股票型基金不買。全額交割、處置股、注意股不買。",
    "流動性：近 20 個交易日平均成交量至少 500 張，而且當天成交金額至少 2,000 萬元。成交量歷史不到 20 天的不買。",
    "營收：要有最近連續 3 個月、月份接得起來的營收年增率。少一個月就不買，不補估。三個月都大於 0 會拿高分；出現衰退就依中位數扣分，不另編數字。",
    "獲利：要有相鄰兩季的每股盈餘和毛利率，最新一季每股盈餘要大於 0。兩項同時變差會把獲利分降到 45，不是直接剔除。股東權益報酬率只有在淨利和權益都有官方數字時才計入，沒有就不估。",
    "趨勢：均線歷史不夠就不買。收盤至少要站上 20 日均線或 60 日均線，兩條都站不上的不買。同時站上兩條、且 60 日均線往上，趨勢分 100；站上兩條但季線還沒轉上給 70；只站上季線給 55；只站上月線給 45。收盤高於月線 15% 以上不買。價格歷史若還沒寫到今天，只用今天這筆收盤價接在既有收盤後面計算，不回寫、不改舊資料。",
    "合理價用三個錨點平均，有哪個算哪個。本益比錨：合理本益比從 14 倍起跳，營收年增 30% 以上加 5 倍、15% 以上加 3 倍、5% 以上加 1.5 倍、年增 −15% 以下減 3 倍，結果限制在 10 到 22 倍。錨點價＝股價×（合理本益比÷實際本益比），倍數限制在 0.72 到 1.30。殖利率 3.5% 以上才加殖利率錨：以 5% 為中性，錨點價＝股價×（殖利率÷5），倍數限制在 0.85 到 1.25。股價淨值比大於 0 才加淨值錨：營收年增 15% 以上對照 1.8 倍，否則對照 1.4 倍，倍數限制在 0.78 到 1.22。目標價就是這個合理價，再往下對齊到該價位的最小跳動單位，所以不會比算出來的更高。合理價沒有比買價至少高 8% 的，不買。",
    "停損價原則放在買價的 92%，也就是下跌 8% 就出場。若近 20 日最低收盤比這個價更低，而且仍高於買價的 85%，停損改放在那個最低收盤。近 20 日最低收盤已經低於買價 15% 的，波動太大，不買。停損價同樣往下對齊到最小跳動單位。",
    "綜合評分滿分 100。營收占 25%：看最近三個月年增率的中位數，0% 給 55 分、20% 給 100 分，中間按比例；中位數超過 80% 改給 70 分，避免基期太低。獲利占 25%：盈餘、毛利率、股東權益報酬率近兩季都沒變差給 100；沒有報酬率資料給 85；報酬率變差給 70；盈餘或毛利率有一項變差給 45。估值占 20%：合理價比股價高 8% 給 60 分、高 20% 給 100 分；本益比超過 25 倍扣 10 分，本益比在 8 到 18 倍加 5 分。趨勢占 15%：依上面的 100、70、55、45 給分；股價比月線高 8% 以上時，趨勢分再降到 80 以下；收盤落在近 20 日區間最上緣則最高 75。籌碼占 10%：外資或投信連續 3 日買超給 100，只有當天法人合計買超給 70，否則 40。流動性占 5%：近 20 日均量 3000 張以上 100、1000 張以上 80、其餘 60。若同一檔也在潛力股或優質好股名單，各加 2 分，總分不超過 100。這 2 分不是入場條件。",
    "分散：目標 8 檔，最少 6 檔、最多 10 檔。單檔市值不超過總值 20%，同一產業不超過 40%，現金至少留總值的 10%。可以買零股。以這個預算買不起 1 股的，不買。合格股票不夠 6 檔時，不為了湊數放寬條件。",
    "費用：買和賣的手續費都是成交金額的 0.1425%，四捨五入到 1 元，不打折，也不另收 20 元最低手續費。賣出再收證券交易稅 0.3%，同樣四捨五入到 1 元。成交金額也四捨五入到 1 元。",
    "賣出：收盤價觸及或超過目標價就賣；收盤價跌到停損價或更低就賣。每個新的一週再檢查一次。硬性條件不再符合的，當週賣出。分數還在，但已經落後其他合格股票 8 分以上的，一週最多再換 2 檔。當天剛賣出的股票，同一天不再買回。持股若少於 6 檔，當天就補回，不必等到下週。同一天的收盤只處理一次。台北時間 14:30 起才依收盤價交易，14:30 以前不交易，避免用到盤中價。",
    "總值＝現金＋持股市值。走勢把總值和加權指數都從 100 起算。加權指數用網站同一份收盤資料；某天沒有指數時，沿用前一個已記錄的點，不另編。",
)


def money(value):
    return int(Decimal(str(value)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def fee_on(gross):
    return int((Decimal(int(gross)) * FEE_RATE).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def tax_on(gross):
    return int((Decimal(int(gross)) * TAX_RATE).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def gross_amount(shares, price):
    return money(Decimal(int(shares)) * Decimal(str(price)))


def settle(shares, price, sell=False):
    gross = gross_amount(shares, price)
    fee = fee_on(gross)
    tax = tax_on(gross) if sell else 0
    return gross, fee, tax


def affordable_shares(budget, price):
    if price is None or price <= 0 or budget < price:
        return 0
    upper = int(Decimal(str(budget)) / Decimal(str(price)))
    best = 0
    low = 1
    while low <= upper:
        mid = (low + upper) // 2
        gross, fee, _tax = settle(mid, price, False)
        if gross + fee <= budget:
            best = mid
            low = mid + 1
        else:
            upper = mid - 1
    return best


def price_step(price):
    amount = Decimal(str(price))
    if amount < 10:
        return Decimal("0.01")
    if amount < 50:
        return Decimal("0.05")
    if amount < 100:
        return Decimal("0.1")
    if amount < 500:
        return Decimal("0.5")
    if amount < 1000:
        return Decimal("1")
    return Decimal("5")


def floor_tick(price):
    step = price_step(price)
    units = (Decimal(str(price)) / step).to_integral_value(rounding=ROUND_FLOOR)
    return float(units * step)


def fmt_price(price):
    step = price_step(price)
    places = max(0, -step.as_tuple().exponent)
    return f"{price:.{places}f}"


def number(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if parsed != parsed or parsed in (float("inf"), float("-inf")):
        return None
    return parsed


def median(values):
    ordered = sorted(values)
    mid = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[mid]
    return (ordered[mid - 1] + ordered[mid]) / 2


def clamp(score, low=0, high=100):
    return max(low, min(high, score))


def week_key(day):
    iso = day.isocalendar()
    return f"{iso.year}-W{iso.week:02d}"


def day_number(as_of):
    if as_of < START_DATE:
        return 0
    return min(TOTAL_DAYS, (as_of - START_DATE).days + 1)


def session_closed(trade_date, now):
    """14:30 以前的快照可能仍是盤中價，不拿來成交。14:30 整起算收盤。"""
    if not isinstance(now, datetime):
        return False
    local = now.astimezone(TAIPEI)
    if trade_date < local.date():
        return True
    if trade_date > local.date():
        return False
    return (local.hour, local.minute) >= (14, 30)


def fair_value(price, pe, pb, yield_pct, rev_yoy):
    """Return (fair, note). fair is None when no anchor exists."""
    anchors = []
    bits = []
    growth = rev_yoy if rev_yoy is not None else 0.0
    if pe is not None and pe > 0:
        fair_pe = 14.0
        if growth >= 30:
            fair_pe += 5
        elif growth >= 15:
            fair_pe += 3
        elif growth >= 5:
            fair_pe += 1.5
        elif growth <= -15:
            fair_pe -= 3
        fair_pe = max(10.0, min(22.0, fair_pe))
        ratio = max(0.72, min(1.30, fair_pe / pe))
        anchor = price * ratio
        anchors.append(anchor)
        bits.append(
            f"本益比錨 {anchor:.2f} 元（合理本益比 {fair_pe:.1f} 倍，實際 {pe:.2f} 倍，"
            f"依最新營收年增 {growth:.1f}% 調整，倍數限制在 0.72 到 1.30）"
        )
    if yield_pct is not None and yield_pct >= 3.5:
        ratio = max(0.85, min(1.25, yield_pct / 5.0))
        anchor = price * ratio
        anchors.append(anchor)
        bits.append(f"殖利率錨 {anchor:.2f} 元（殖利率 {yield_pct:.2f}%，以 5% 為中性）")
    if pb is not None and pb > 0:
        target_pb = 1.8 if growth >= 15 else 1.4
        ratio = max(0.78, min(1.22, target_pb / pb))
        anchor = price * ratio
        anchors.append(anchor)
        bits.append(
            f"淨值比錨 {anchor:.2f} 元（股價淨值比 {pb:.2f} 倍，營收年增 {growth:.1f}% 所以對照 {target_pb:.1f} 倍）"
        )
    if not anchors:
        return None, "沒有本益比或股價淨值比，無法計算合理價"
    fair = sum(anchors) / len(anchors)
    return fair, "合理價是錨點平均：" + "；".join(bits)


def _with_today(metrics, price, volume):
    closes = [item for item in (metrics.get("closes") or []) if item is not None and item > 0]
    volumes = list(metrics.get("volumes") or [])
    if price and price > 0 and (not closes or abs(closes[-1] - price) > 0.0001):
        closes = closes + [price]
        volumes = volumes + [volume]
    return closes, volumes


def _revenue_gate(metrics):
    months = list(metrics.get("revenueMonths") or [])
    series = list(metrics.get("revenueYoy") or [])
    if len(series) < 3 or len(months) < 3:
        return None, "月營收歷史不足 3 個月"
    window = series[-3:]
    labels = months[-3:]
    if any(item is None for item in window) or not months_consecutive(labels):
        return None, "最近三個月營收年增率沒有接齊"
    return window, None


def _profit_gate(metrics):
    """Compare the newest adjacent quarters that both have EPS and gross margin.

    A newer empty slot is not the quarter to score. Cumulative figures are not
    compared here; callers store single-quarter numbers.
    """
    quarters = [str(item) for item in (metrics.get("fundQuarters") or [])]
    eps = list(metrics.get("eps") or [])
    margin = list(metrics.get("grossMargin") or [])
    roe = list(metrics.get("roe") or [])
    width = min(len(quarters), len(eps), len(margin))
    if width < 2:
        return None, "獲利季度不足，沒有相鄰兩季的每股盈餘和毛利率"
    chosen = None
    for index in range(width - 1, 0, -1):
        if None in (eps[index], eps[index - 1], margin[index], margin[index - 1]):
            continue
        if not quarters_adjacent(quarters[index - 1], quarters[index]):
            continue
        chosen = index
        break
    if chosen is None:
        if not quarters_adjacent(quarters[-2], quarters[-1]):
            return None, "最近兩季的財報不是相鄰季度"
        return None, "最近兩季的每股盈餘或毛利率缺資料"
    if eps[chosen] <= 0:
        return None, "最新一季每股盈餘不是正數"
    roe_pair = [
        roe[chosen - 1] if chosen - 1 < len(roe) else None,
        roe[chosen] if chosen < len(roe) else None,
    ]
    return {
        "eps": [eps[chosen - 1], eps[chosen]],
        "margin": [margin[chosen - 1], margin[chosen]],
        "roe": roe_pair,
        "quarters": [quarters[chosen - 1], quarters[chosen]],
    }, None


def _score_parts(price, closes, ma20, ma60, ma60_prev, revenue, profit, upside, pe, foreign, trust, inst_today, avg_lots):
    med = median(revenue)
    if med > 80:
        rev_score, rev_note = 70, f"最近三個月營收年增率中位數 {med:.1f}%，超過 80%，分數給 70，避免基期太低"
    else:
        rev_score = clamp(55 + med * 45 / 20)
        direction = "都大於 0" if all(item > 0 for item in revenue) else "並非三個月都成長"
        rev_note = f"最近三個月營收年增率中位數 {med:.1f}%，{direction}"
    eps_up = profit["eps"][1] >= profit["eps"][0]
    margin_up = profit["margin"][1] >= profit["margin"][0]
    roe = profit["roe"]
    roe_known = len(roe) >= 2 and roe[-1] is not None and roe[-2] is not None
    roe_up = roe_known and roe[-1] >= roe[-2]
    quarter_label = ""
    if profit.get("quarters"):
        quarter_label = f"{profit['quarters'][0]} 對 {profit['quarters'][1]}，"
    if eps_up and margin_up and roe_up:
        profit_score, profit_note = 100, f"{quarter_label}每股盈餘、毛利率、股東權益報酬率這兩季都沒有變差"
    elif eps_up and margin_up and not roe_known:
        profit_score, profit_note = 85, f"{quarter_label}每股盈餘和毛利率這兩季沒有變差；沒有股東權益報酬率，這項不估"
    elif eps_up and margin_up:
        profit_score, profit_note = 70, f"{quarter_label}每股盈餘和毛利率沒有變差，但股東權益報酬率變差"
    else:
        profit_score, profit_note = 45, f"{quarter_label}每股盈餘或毛利率有一項變差"
    value_score = 60 + min(40, max(0, upside - MIN_UPSIDE) * 40 / 0.12)
    value_note = f"合理價比股價高 {upside * 100:.1f}%"
    if pe is not None and pe > 25:
        value_score -= 10
        value_note += "，本益比超過 25 倍，扣 10 分"
    elif pe is not None and 8 <= pe <= 18:
        value_score += 5
        value_note += "，本益比在 8 到 18 倍，加 5 分"
    value_score = clamp(value_score)
    if price > ma20 and price > ma60 and ma60 > ma60_prev:
        trend_score, trend_note = 100, "收盤站上月線和季線，季線往上"
    elif price > ma20 and price > ma60:
        trend_score, trend_note = 70, "收盤站上月線和季線，但季線還沒有往上"
    elif price > ma60:
        trend_score, trend_note = 55, "收盤站上季線，但還在月線下方"
    elif price > ma20:
        trend_score, trend_note = 45, "收盤站上月線，但仍在季線下方"
    else:
        trend_score, trend_note = 25, "收盤在月線和季線下方"
    if ma20 and price > ma20 * 1.08:
        trend_score = min(trend_score, 80)
        trend_note += "；股價比月線高出 8% 以上，趨勢分不高於 80"
    window = closes[-20:]
    high, low = max(window), min(window)
    if high > low and (price - low) / (high - low) >= 0.9:
        trend_score = min(trend_score, 75)
        trend_note += "；收盤在近 20 日區間最上緣，趨勢分最高 75"
    if consecutive_positive(foreign, 3) or consecutive_positive(trust, 3):
        chip_score, chip_note = 100, "外資或投信連續 3 個交易日買超"
    elif inst_today is not None and inst_today > 0:
        chip_score, chip_note = 70, "當天三大法人合計買超"
    else:
        chip_score, chip_note = 40, "沒有連續買超，籌碼分給 40"
    if avg_lots >= 3000:
        liq_score, liq_note = 100, "近 20 日均量 3000 張以上"
    elif avg_lots >= 1000:
        liq_score, liq_note = 80, "近 20 日均量 1000 張以上"
    else:
        liq_score, liq_note = 60, "近 20 日均量至少 500 張"
    parts = {
        "營收": round(rev_score, 1),
        "獲利": profit_score,
        "估值": round(value_score, 1),
        "趨勢": trend_score,
        "籌碼": chip_score,
        "流動性": liq_score,
    }
    notes = {
        "營收": rev_note,
        "獲利": profit_note,
        "估值": value_note,
        "趨勢": trend_note,
        "籌碼": chip_note,
        "流動性": liq_note,
    }
    return parts, notes


def _stop(price, closes):
    if len(closes) < 20:
        return None, "沒有近 20 日收盤，無法設定停損"
    band = min(closes[-20:])
    structural = price * (1 - STOP_GAP)
    floor = price * (1 - MAX_LOSS)
    if band < floor:
        return None, f"近 20 日最低收盤 {fmt_price(band)} 元，離買價超過 15%，這次不買"
    if band < structural:
        raw = band
        note = f"停損放在近 20 日最低收盤 {fmt_price(band)} 元。這個價低於買價的 92%，而且仍在 15% 以內。"
    else:
        raw = structural
        note = f"停損放在買價的 92%（下跌 8%）。近 20 日最低收盤 {fmt_price(band)} 元沒有更低，用 8% 這條，避免正常波動就賣掉。"
    stop = floor_tick(raw)
    if not (0 < stop < price):
        return None, "停損價對齊跳動單位後沒有低於買價"
    if (price - stop) / price > MAX_LOSS + 0.002:
        return None, "停損距離超過 15%，這次不買"
    return stop, note + f"對齊最小跳動後是 {fmt_price(stop)} 元。"


def _shadow_industry(stock):
    """「其他」是官方的雜項桶，裡面是不同產業，影子帳本不把它們算成同一類。"""
    sector = (stock.get("sector") or "").strip()
    if sector in ("", "其他"):
        return f"未分類:{stock.get('code')}"
    return sector


def _shadow_score_parts(price, closes, revenue, profit, foreign, trust, inst_today, avg_lots):
    parts, notes = _score_parts(
        price, closes, price, price, price, revenue, profit, 0.1, None, foreign, trust, inst_today, avg_lots,
    )
    base = closes[-61] if len(closes) >= 61 else closes[0]
    change = (price / base - 1) if base else 0
    sixty = round(clamp((change + 0.20) / 0.60 * 100), 1)
    high = max(closes) if closes else price
    gap = 0 if not high else 1 - (price / high)
    near = round(clamp((0.25 - gap) / 0.25 * 100), 1)
    window = len(closes)
    return {
        "六十日": sixty,
        "高點": near,
        "營收": parts["營收"],
        "獲利": parts["獲利"],
        "籌碼": parts["籌碼"],
    }, {
        "六十日": f"近 60 個交易日漲幅 {change * 100:.1f}%",
        "高點": f"收盤距這 {window} 個交易日最高價 {gap * 100:.1f}%。價格歷史還沒滿 52 週，先用這段最高收盤",
        "營收": notes["營收"],
        "獲利": notes["獲利"],
        "籌碼": notes["籌碼"],
    }


def judge(stock, metrics, potential=(), quality=(), profile="official"):
    code = str(stock.get("code") or "")
    name = stock.get("name") or ""
    base = {"code": code, "name": name, "passed": False, "score": None, "tradeValue": number(stock.get("tradeValue")) or 0}
    if stock.get("market") == "ETF":
        return {**base, "reason": "指數股票型基金不買"}
    if stock.get("market") not in ("上市", "上櫃"):
        return {**base, "reason": "不是上市或上櫃普通股"}
    sector = stock.get("sector") or ""
    if not sector:
        return {**base, "reason": "沒有產業分類，無法控管集中度"}
    price = number(metrics.get("price"))
    if price is None or price <= 0:
        price = number(stock.get("price"))
    if price is None or price <= 0:
        return {**base, "sector": sector, "reason": "沒有收盤價"}
    closes, volumes = _with_today(metrics, price, number(stock.get("volLots")))
    known_volumes = [item for item in volumes if item is not None]
    avg_lots = sum(known_volumes[-20:]) / 20 if len(known_volumes) >= 20 else None
    blocked = landmine_reasons(stock, avg_lots)
    if blocked:
        return {**base, "sector": sector, "price": price, "reason": "、".join(blocked)}
    trade_value = number(stock.get("tradeValue"))
    if trade_value is None:
        return {**base, "sector": sector, "price": price, "reason": "沒有當天成交金額"}
    if trade_value < MIN_TRADE_YI:
        return {**base, "sector": sector, "price": price, "reason": "當天成交金額不到 2,000 萬元"}
    revenue, revenue_error = _revenue_gate(metrics)
    if revenue_error:
        return {**base, "sector": sector, "price": price, "reason": revenue_error}
    profit, profit_error = _profit_gate(metrics)
    if profit_error:
        return {**base, "sector": sector, "price": price, "reason": profit_error}
    ma20 = moving_average(closes, 20)
    ma60 = moving_average(closes, 60)
    ma60_prev = moving_average(closes[:-1], 60) if len(closes) > 60 else None
    if ma20 is None or ma60 is None or ma60_prev is None:
        return {**base, "sector": sector, "price": price, "reason": "均線歷史不足"}
    if not (price > ma20 or price > ma60):
        return {**base, "sector": sector, "price": price, "reason": "收盤在月線和季線下方，這次不買"}
    chase_limit = SHADOW_CHASE if profile == "shadow" else 1.15
    if price > ma20 * chase_limit:
        gap_pct = 25 if profile == "shadow" else 15
        return {**base, "sector": sector, "price": price, "reason": f"收盤高於月線 {gap_pct}% 以上，不追高"}
    pe = number(stock.get("pe"))
    pb = number(stock.get("pb"))
    yield_pct = number(stock.get("yield"))
    rev_yoy = number(stock.get("revYoY"))
    if rev_yoy is None:
        rev_yoy = revenue[-1]
    fair, fair_note = fair_value(price, pe, pb, yield_pct, rev_yoy)
    if fair is None:
        return {**base, "sector": sector, "price": price, "reason": fair_note}
    upside = fair / price - 1
    if profile != "shadow" and upside < MIN_UPSIDE:
        return {**base, "sector": sector, "price": price, "reason": f"合理價只比股價高 {upside * 100:.1f}%，不到 8%"}
    target = floor_tick(fair)
    if target <= price:
        return {**base, "sector": sector, "price": price, "reason": "目標價對齊跳動單位後沒有高於買價"}
    stop, stop_note = _stop(price, closes)
    if stop is None:
        return {**base, "sector": sector, "price": price, "reason": stop_note}
    foreign = metrics.get("foreignNet") or []
    trust = metrics.get("trustNet") or []
    inst_today = number(stock.get("instNetLots"))
    if profile == "shadow":
        parts, part_notes = _shadow_score_parts(
            price, closes, revenue, profit, foreign, trust, inst_today, avg_lots,
        )
        weights = SHADOW_WEIGHTS
    else:
        parts, part_notes = _score_parts(
            price, closes, ma20, ma60, ma60_prev, revenue, profit, upside, pe, foreign, trust, inst_today, avg_lots,
        )
        weights = WEIGHTS
    score = sum(parts[key] * weights[key] for key in weights)
    presets = []
    if profile != "shadow":
        if code in potential:
            presets.append("潛力股")
            score += 2
        if code in quality:
            presets.append("優質好股")
            score += 2
    score = round(min(100, score), 1)
    part_text = "、".join(f"{key} {parts[key]:.0f}" for key in weights)
    if profile == "shadow":
        reason = f"影子評分 {score:.1f}（{part_text}）。" + "。".join(part_notes[key] for key in weights) + "。"
    else:
        preset_text = f"同時出現在{'、'.join(presets)}。" if presets else "不是靠潛力股或優質好股名單才入選。"
        reason = (
            f"綜合評分 {score:.1f}（{part_text}）。"
            f"{part_notes['營收']}。{part_notes['獲利']}。{part_notes['趨勢']}。{part_notes['籌碼']}。"
            f"{preset_text}"
        )
    target_note = f"目標價 {fmt_price(target)} 元就是合理價 {fair:.2f} 元往下對齊跳動單位。{fair_note}。"
    return {
        "passed": True,
        "code": code,
        "name": name,
        "sector": sector,
        "industry": _shadow_industry(stock) if profile == "shadow" else sector,
        "price": price,
        "score": score,
        "scoreParts": parts,
        "reason": reason,
        "targetPrice": target,
        "stopPrice": stop,
        "targetNote": target_note,
        "stopNote": stop_note,
        "holdPlan": HOLD_PLAN,
        "presets": presets,
        "upside": round(upside, 4),
        "tradeValue": trade_value,
        "avgLots": round(avg_lots, 1),
    }


def _rank(rows):
    passed = [row for row in rows if row.get("passed") and row.get("score") is not None]
    return sorted(passed, key=lambda row: (-row["score"], -row["upside"], -row["tradeValue"], row["code"]))


def _allocation_fits(chosen, holdings, cash):
    equity = cash + sum(item["marketValue"] for item in holdings)
    invested = sum(item["marketValue"] for item in holdings)
    room_total = max(0, (1 - CASH_FLOOR) * equity - invested)
    slot = min(MAX_NAME * equity, room_total / len(chosen))
    slot = int(Decimal(str(slot)).to_integral_value(rounding=ROUND_FLOOR))
    if slot <= 0:
        return False, 0
    sector_now = defaultdict(float)
    for item in holdings:
        sector_now[item["sector"]] += item["marketValue"]
    counts = defaultdict(int)
    for row in chosen:
        counts[row["sector"]] += 1
    for sector, count in counts.items():
        if sector_now[sector] + count * slot > MAX_SECTOR * equity + 1:
            return False, slot
    if any(affordable_shares(slot, row["price"]) < 1 for row in chosen):
        return False, slot
    return True, slot


def plan_buys(candidates, holdings, cash, banned=()):
    """Pick highest scores first, then look again so a name skipped at a small book can fit once the slot is smaller."""
    held = {item["code"] for item in holdings} | set(banned)
    ranked = _rank([row for row in candidates if row.get("passed") and row["code"] not in held])
    chosen = []
    while len(holdings) + len(chosen) < TARGET_NAMES:
        added = None
        already = {row["code"] for row in chosen}
        for row in ranked:
            if row["code"] in already:
                continue
            if _allocation_fits(chosen + [row], holdings, cash)[0]:
                added = row
                break
        if added is None:
            break
        chosen.append(added)
    if not chosen:
        return []
    _ok, slot = _allocation_fits(chosen, holdings, cash)
    return [(row, affordable_shares(slot, row["price"])) for row in chosen]


def _trade(day, side, row, shares, gross, fee, tax, reason):
    return {
        "date": day.isoformat(),
        "side": side,
        "code": row["code"],
        "name": row["name"],
        "price": row["price"] if side == "買進" else row.get("fillPrice", row["price"]),
        "shares": shares,
        "amount": gross,
        "fee": fee,
        "tax": tax,
        "reason": reason,
    }


def _buy(book, row, shares, day):
    gross, fee, _tax = settle(shares, row["price"], False)
    book["cash"] -= gross + fee
    book["trades"].append(_trade(day, "買進", row, shares, gross, fee, 0, row["reason"]))
    book["holdings"].append({
        "code": row["code"],
        "name": row["name"],
        "sector": row["sector"],
        "industry": row.get("industry") or row["sector"],
        "buyDate": day.isoformat(),
        "buyPrice": row["price"],
        "shares": shares,
        "cost": gross + fee,
        "price": row["price"],
        "marketValue": gross,
        "pnl": gross - (gross + fee),
        "pnlPct": round((gross - (gross + fee)) / (gross + fee) * 100, 2),
        "score": row["score"],
        "scoreParts": row["scoreParts"],
        "reason": row["reason"],
        "targetPrice": row["targetPrice"],
        "stopPrice": row["stopPrice"],
        "targetNote": row["targetNote"],
        "stopNote": row["stopNote"],
        "holdPlan": row["holdPlan"],
        "presets": row["presets"],
    })


def _sell(book, holding, price, day, reason):
    gross, fee, tax = settle(holding["shares"], price, True)
    proceeds = gross - fee - tax
    book["cash"] += proceeds
    book["trades"].append({
        "date": day.isoformat(),
        "side": "賣出",
        "code": holding["code"],
        "name": holding["name"],
        "price": price,
        "shares": holding["shares"],
        "amount": gross,
        "fee": fee,
        "tax": tax,
        "realizedPnl": proceeds - int(holding.get("cost") or 0),
        "targetPrice": holding.get("targetPrice"),
        "stopPrice": holding.get("stopPrice"),
        "reason": reason,
    })
    book["holdings"] = [item for item in book["holdings"] if item["code"] != holding["code"]]


def _mark(book, quotes):
    for holding in book["holdings"]:
        price = quotes.get(holding["code"])
        if price is None or price <= 0:
            holding["stalePrice"] = True
            continue
        holding.pop("stalePrice", None)
        holding["price"] = price
        holding["marketValue"] = gross_amount(holding["shares"], price)
        holding["pnl"] = holding["marketValue"] - holding["cost"]
        holding["pnlPct"] = round(holding["pnl"] / holding["cost"] * 100, 2) if holding["cost"] else None


def _totals(book, as_of):
    book["marketValue"] = sum(item["marketValue"] for item in book["holdings"])
    book["equity"] = book["cash"] + book["marketValue"]
    book["returnPct"] = round((book["equity"] / START_CASH - 1) * 100, 2)
    base = book.get("taiexBase") or 0
    book["taiexReturnPct"] = round((book["taiex"] / base - 1) * 100, 2) if base else None
    book["asOf"] = as_of.isoformat()
    book["dayNumber"] = day_number(as_of)
    book["dayLabel"] = f"第 {book['dayNumber']} 天／共 {TOTAL_DAYS} 天"
    book["holdings"].sort(key=lambda item: (-(item.get("score") or 0), item["code"]))


def _snapshot(book, as_of, carried):
    base = book["taiexBase"]
    point = {
        "date": as_of.isoformat(),
        "equity": book["equity"],
        "cash": book["cash"],
        "marketValue": book["marketValue"],
        "index": round(book["equity"] / START_CASH * 100, 2),
        "taiex": book["taiex"],
        "taiexIndex": round(book["taiex"] / base * 100, 2) if base else None,
    }
    if carried:
        point["taiexCarried"] = True
    history = [item for item in book["navHistory"] if item["date"] != as_of.isoformat()]
    history.append(point)
    book["navHistory"] = history


def new_book(taiex):
    return {
        "schemaVersion": 1,
        "title": "AI 團隊 30 萬實戰",
        "disclaimer": "這是模擬。沒有連接任何券商，也不會真的下單。",
        "startDate": START_DATE.isoformat(),
        "endDate": END_DATE.isoformat(),
        "totalDays": TOTAL_DAYS,
        "startCash": START_CASH,
        "cash": START_CASH,
        "marketValue": 0,
        "equity": START_CASH,
        "returnPct": 0,
        "taiexBase": taiex,
        "taiex": taiex,
        "taiexReturnPct": 0,
        "openedOn": None,
        "lastTradeDate": None,
        "lastReviewWeek": None,
        "asOf": None,
        "dayNumber": 0,
        "dayLabel": f"第 0 天／共 {TOTAL_DAYS} 天",
        "holdings": [],
        "trades": [],
        "navHistory": [],
        "notes": [],
        "skipSummary": [],
        "skipExamples": [],
        "rules": list(RULES),
        "feeRate": "0.1425%",
        "sellTaxRate": "0.3%",
    }


def _quotes(market):
    quotes = {}
    for stock in market["stocks"]:
        price = number(stock.get("price"))
        if price and price > 0:
            quotes[str(stock["code"])] = price
    return quotes


def _judge_all(market):
    potential = set(market.get("potential") or [])
    quality = set(market.get("quality") or [])
    judged = []
    for stock in market["stocks"]:
        metrics = market["metrics"](stock)
        judged.append(judge(stock, metrics, potential, quality))
    return judged


def _skip_bucket(reason):
    """Group skip lines that only differ by a price or a percent."""
    text = str(reason or "未通過")
    if re.match(r"^合理價只比股價高 .+%，不到 8%$", text):
        return "合理價沒有比股價至少高 8%"
    if re.match(r"^近 20 日最低收盤 .+元，離買價超過 15%，這次不買$", text):
        return "近 20 日最低收盤離買價超過 15%，這次不買"
    return text


def _skip_report(judged, chosen_codes):
    counts = defaultdict(int)
    examples = []
    for row in judged:
        if row.get("passed"):
            if row["code"] not in chosen_codes:
                counts["評分較後面，這次名額不夠"] += 1
            continue
        reason = _skip_bucket(row.get("reason"))
        counts[reason] += 1
        if reason not in ("指數股票型基金不買", "不是上市或上櫃普通股") and "成交量" not in reason and "成交金額" not in reason:
            examples.append(row)
    examples.sort(key=lambda row: (-row.get("tradeValue", 0), row["code"]))
    summary = [{"reason": reason, "count": count} for reason, count in sorted(counts.items(), key=lambda item: -item[1])]
    shown = [{"code": row["code"], "name": row["name"], "reason": row["reason"]} for row in examples[:8]]
    return summary[:12], shown


def _apply_buys(book, judged, day, refill, banned):
    if not refill:
        return
    buys = plan_buys(judged, book["holdings"], book["cash"], banned)
    for row, shares in buys:
        if shares < 1:
            continue
        _buy(book, row, shares, day)
    passed = [row for row in judged if row.get("passed")]
    if len(book["holdings"]) < MIN_NAMES:
        book["notes"] = [
            f"這次條件都過的股票，買完並守住分散上限後有 {len(book['holdings'])} 檔，沒有為了湊滿 6 檔而放寬條件。"
            f"合格候選共 {len(passed)} 檔。"
        ]
    else:
        book["notes"] = []
    chosen = {item["code"] for item in book["holdings"]}
    summary, examples = _skip_report(judged, chosen)
    book["skipSummary"] = summary
    book["skipExamples"] = examples


def mark_to_market(book, market, now):
    """盤中只更新現價、市值、損益和總值，不買賣、不改成交紀錄。每小時留一個總值點。"""
    if not book or not book.get("holdings") or not isinstance(now, datetime):
        return None
    local = now.astimezone(TAIPEI)
    if local.weekday() >= 5:
        return None
    minute = local.hour * 60 + local.minute
    if minute < 9 * 60 or minute > 14 * 60 + 5:
        return None
    trade_date = market.get("tradeDate")
    if trade_date != local.date():
        return None
    quotes = _quotes(market)
    if not any(quotes.get(item["code"]) for item in book["holdings"]):
        return None
    marked = deepcopy(book)
    _mark(marked, quotes)
    taiex = number(market.get("taiex"))
    if taiex and taiex > 0:
        marked["taiex"] = taiex
        base = marked.get("taiexBase") or 0
        marked["taiexReturnPct"] = round((marked["taiex"] / base - 1) * 100, 2) if base else None
    marked["marketValue"] = sum(item["marketValue"] for item in marked["holdings"])
    marked["equity"] = marked["cash"] + marked["marketValue"]
    marked["returnPct"] = round((marked["equity"] / START_CASH - 1) * 100, 2)
    marked["pricedAt"] = local.strftime("%Y-%m-%d %H:%M") + " (台灣時間)"
    hour = local.strftime("%Y-%m-%d %H:00")
    today = local.date().isoformat()
    hourly = [item for item in (marked.get("hourlyNav") or []) if str(item.get("time", "")).startswith(today)]
    if not any(item.get("time") == hour for item in hourly):
        base = marked.get("taiexBase") or 0
        hourly.append({
            "time": hour,
            "equity": marked["equity"],
            "cash": marked["cash"],
            "marketValue": marked["marketValue"],
            "index": round(marked["equity"] / START_CASH * 100, 2),
            "taiex": marked.get("taiex"),
            "taiexIndex": round(marked["taiex"] / base * 100, 2) if base else None,
        })
    marked["hourlyNav"] = hourly
    same_equity = marked["equity"] == book.get("equity") and marked.get("taiex") == book.get("taiex")
    same_hours = [item.get("time") for item in hourly] == [item.get("time") for item in (book.get("hourlyNav") or [])]
    if same_equity and same_hours and book.get("pricedAt") == marked["pricedAt"]:
        return book
    return marked


def advance(book, market, now):
    trade_date = market["tradeDate"]
    if not isinstance(trade_date, date):
        raise ValueError("沒有行情交易日")
    if not session_closed(trade_date, now):
        return book
    if book and book.get("lastTradeDate") == trade_date.isoformat():
        return book
    taiex = number(market.get("taiex"))
    if book is None:
        if not taiex or taiex <= 0:
            raise ValueError("沒有加權指數，不能建倉")
        book = new_book(taiex)
        opening = True
    else:
        book = deepcopy(book)
        opening = False
        if taiex and taiex > 0:
            book["taiex"] = taiex
        elif book.get("navHistory"):
            book["taiex"] = book["navHistory"][-1]["taiex"]
        else:
            raise ValueError("沒有加權指數，不能更新")
    judged = _judge_all(market)
    by_code = {row["code"]: row for row in judged}
    quotes = _quotes(market)
    _mark(book, quotes)
    sold_today = set()
    for holding in list(book["holdings"]):
        if holding.get("stalePrice"):
            continue
        price = holding["price"]
        if price >= holding["targetPrice"]:
            sold_today.add(holding["code"])
            _sell(book, holding, price, trade_date, f"收盤 {fmt_price(price)} 元，到達目標價 {fmt_price(holding['targetPrice'])} 元")
        elif price <= holding["stopPrice"]:
            sold_today.add(holding["code"])
            _sell(book, holding, price, trade_date, f"收盤 {fmt_price(price)} 元，跌到停損價 {fmt_price(holding['stopPrice'])} 元")
    review = (not opening) and book.get("lastReviewWeek") != week_key(trade_date)
    if review:
        for holding in list(book["holdings"]):
            current = by_code.get(holding["code"])
            if current is None or not current.get("passed"):
                if holding.get("stalePrice"):
                    continue
                why = current["reason"] if current else "今天的資料裡找不到這檔"
                sold_today.add(holding["code"])
                _sell(book, holding, holding["price"], trade_date, f"每週檢討：{why}")
        replaced = 0
        while replaced < WEEKLY_REPLACEMENTS and book["holdings"]:
            weakest = min(book["holdings"], key=lambda item: (by_code.get(item["code"], {}).get("score") or 0, item["code"]))
            weak_score = by_code.get(weakest["code"], {}).get("score") or 0
            held_codes = {item["code"] for item in book["holdings"]}
            challenger = next((row for row in _rank(judged) if row.get("passed") and row["code"] not in held_codes), None)
            if challenger is None or challenger["score"] < weak_score + REPLACE_GAP:
                break
            sold_today.add(weakest["code"])
            _sell(
                book, weakest, weakest["price"], trade_date,
                f"每週檢討：這檔今天 {weak_score:.1f} 分，{challenger['code']} {challenger['name']} 有 {challenger['score']:.1f} 分，落後超過 8 分",
            )
            replaced += 1
        book["lastReviewWeek"] = week_key(trade_date)
    refill = opening or review or len(book["holdings"]) < MIN_NAMES
    _apply_buys(book, judged, trade_date, refill, sold_today)
    if opening:
        book["openedOn"] = trade_date.isoformat()
        book["lastReviewWeek"] = week_key(trade_date)
    _totals(book, trade_date)
    carried = (not taiex or taiex <= 0) and not opening
    _snapshot(book, trade_date, carried)
    book["lastTradeDate"] = trade_date.isoformat()
    book["rules"] = list(RULES)
    return book


def book_problems(book):
    issues = []
    if book["cash"] + book["marketValue"] != book["equity"]:
        issues.append(f"現金 {book['cash']} 加市值 {book['marketValue']} 不等於總值 {book['equity']}")
    equity = book["equity"] or 1
    if book["cash"] / equity < CASH_FLOOR - 0.001 and book["holdings"]:
        issues.append("現金低於總值的 10%")
    sectors = defaultdict(int)
    seen = set()
    for holding in book["holdings"]:
        if holding["code"] in seen:
            issues.append(f"{holding['code']} 重複持有")
        seen.add(holding["code"])
        if holding["shares"] < 1:
            issues.append(f"{holding['code']} 股數不足 1")
        if holding["marketValue"] / equity > MAX_NAME + 0.001:
            issues.append(f"{holding['code']} 超過總值 20%")
        sectors[holding["sector"]] += holding["marketValue"]
        if not (holding["stopPrice"] < holding["buyPrice"] < holding["targetPrice"]):
            issues.append(f"{holding['code']} 目標價或停損價不合理")
        gross, fee, tax = settle(holding["shares"], holding["buyPrice"], False)
        if gross + fee != holding["cost"]:
            issues.append(f"{holding['code']} 買進成本不等於成交金額加手續費")
        if fee != fee_on(gross) or tax != 0:
            issues.append(f"{holding['code']} 買進費用不對")
    for sector, value in sectors.items():
        if value / equity > MAX_SECTOR + 0.001:
            issues.append(f"{sector} 超過總值 40%")
    if not MIN_NAMES <= len(book["holdings"]) <= MAX_NAMES and book["holdings"]:
        if len(book["holdings"]) > MAX_NAMES:
            issues.append("持股超過 10 檔")
    for trade in book["trades"]:
        gross, fee, tax = settle(trade["shares"], trade["price"], trade["side"] == "賣出")
        if trade["amount"] != gross or trade["fee"] != fee or trade["tax"] != tax:
            issues.append(f"{trade['date']} {trade['code']} 費用和成交金額對不上")
    return issues


def load_market(root=ROOT):
    with (root / "data" / "market_summary.json").open(encoding="utf-8") as handle:
        summary = json.load(handle)
    with (root / "data" / "all_stocks.json").open(encoding="utf-8") as handle:
        payload = json.load(handle)
    history = load_history(root / "data" / "screen_history.json")
    trade_date = date.fromisoformat(summary["dataHealth"]["tradeDate"])
    screen = summary.get("screen") or {}
    last_inst = history["instDates"][-1] if history.get("instDates") else None

    def metrics(stock):
        row = metrics_for(history, stock.get("code"), stock.get("price"))
        if last_inst is None or last_inst < trade_date.isoformat():
            foreign = stock.get("foreignNetLots")
            trust = stock.get("trustNetLots")
            if foreign is not None:
                row["foreignNet"] = list(row["foreignNet"]) + [int(foreign)]
            if trust is not None:
                row["trustNet"] = list(row["trustNet"]) + [int(trust)]
        return row

    return {
        "tradeDate": trade_date,
        "taiex": number((summary.get("taiex") or {}).get("price")),
        "stocks": payload["stocks"],
        "potential": {item["code"] for item in screen.get("potential") or []},
        "quality": {item["code"] for item in screen.get("quality") or []},
        "updatedAt": summary.get("updatedAt"),
        "metrics": metrics,
        "tradingDates": [str(item) for item in (history.get("priceDates") or [])],
        "taiexCloses": [
            price for price in (
                number(candle.get("close")) for candle in ((summary.get("taiex") or {}).get("candles") or [])
            ) if price and price > 0
        ],
    }


def load_book(path=BOOK_PATH):
    if not path.exists():
        return None
    with path.open(encoding="utf-8") as handle:
        return json.load(handle)


def save_book(book, path=BOOK_PATH):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, encoding="utf-8", delete=False) as tmp:
        json.dump(book, tmp, ensure_ascii=False, indent=2)
        tmp.write("\n")
        name = tmp.name
    os.replace(name, path)


def _sessions_since(dates, start, end):
    start_s = start if isinstance(start, str) else start.isoformat()
    end_s = end.isoformat()
    seen = set()
    count = 0
    for item in list(dates) + [end_s]:
        text = str(item)
        if text in seen:
            continue
        seen.add(text)
        if start_s < text <= end_s:
            count += 1
    return count


def _index_above_month(market):
    closes = [item for item in (market.get("taiexCloses") or []) if item and item > 0]
    price = number(market.get("taiex"))
    if price and price > 0 and (not closes or abs(closes[-1] - price) > 0.0001):
        closes = closes + [price]
    average = moving_average(closes, 20)
    if not price or average is None:
        return False
    return price > average


def _shadow_totals(book, as_of):
    book["marketValue"] = sum(item["marketValue"] for item in book["holdings"])
    book["equity"] = book["cash"] + book["marketValue"]
    book["returnPct"] = round((book["equity"] / book["startCash"] - 1) * 100, 2)
    base = book.get("taiexBase") or 0
    book["taiexReturnPct"] = round((book["taiex"] / base - 1) * 100, 2) if base else None
    book["asOf"] = as_of.isoformat()
    book["holdings"].sort(key=lambda item: (-(item.get("score") or 0), item["code"]))


def _shadow_snapshot(book, as_of, carried):
    base = book["taiexBase"]
    point = {
        "date": as_of.isoformat(),
        "equity": book["equity"],
        "cash": book["cash"],
        "marketValue": book["marketValue"],
        "index": round(book["equity"] / book["startCash"] * 100, 2),
        "taiex": book["taiex"],
        "taiexIndex": round(book["taiex"] / base * 100, 2) if base else None,
    }
    if carried:
        point["taiexCarried"] = True
    history = [item for item in book["navHistory"] if item["date"] != as_of.isoformat()]
    history.append(point)
    book["navHistory"] = history


def new_shadow(taiex, day):
    return {
        "title": "影子帳本",
        "disclaimer": "這是另一套模擬。不影響正式帳本，也不會真的下單。",
        "startDate": day.isoformat(),
        "startCash": START_CASH,
        "cash": START_CASH,
        "marketValue": 0,
        "equity": START_CASH,
        "returnPct": 0,
        "taiexBase": taiex,
        "taiex": taiex,
        "taiexReturnPct": 0,
        "peakEquity": START_CASH,
        "sidelined": False,
        "lastTradeDate": None,
        "lastReviewDate": None,
        "asOf": None,
        "holdings": [],
        "trades": [],
        "navHistory": [],
        "rulesNote": SHADOW_NOTE,
    }


def _judge_shadow(market):
    potential = set(market.get("potential") or [])
    quality = set(market.get("quality") or [])
    return [
        judge(stock, market["metrics"](stock), potential, quality, profile="shadow")
        for stock in market["stocks"]
    ]


def _shadow_allocation_fits(chosen, holdings, cash):
    equity = cash + sum(item["marketValue"] for item in holdings)
    invested = sum(item["marketValue"] for item in holdings)
    room_total = max(0, (1 - CASH_FLOOR) * equity - invested)
    if not chosen:
        return False, 0
    slot = min(MAX_NAME * equity, room_total / len(chosen))
    slot = int(Decimal(str(slot)).to_integral_value(rounding=ROUND_FLOOR))
    if slot <= 0:
        return False, slot
    counts = defaultdict(int)
    for item in list(holdings) + list(chosen):
        counts[item.get("industry") or item.get("sector")] += 1
    if any(count > SHADOW_MAX_PER_INDUSTRY for count in counts.values()):
        return False, slot
    if any(affordable_shares(slot, row["price"]) < 1 for row in chosen):
        return False, slot
    return True, slot


def plan_shadow_buys(candidates, holdings, cash, banned=()):
    held = {item["code"] for item in holdings} | set(banned)
    ranked = _rank([row for row in candidates if row.get("passed") and row["code"] not in held])
    chosen = []
    while len(holdings) + len(chosen) < TARGET_NAMES:
        added = None
        already = {row["code"] for row in chosen}
        for row in ranked:
            if row["code"] in already:
                continue
            if _shadow_allocation_fits(chosen + [row], holdings, cash)[0]:
                added = row
                break
        if added is None:
            break
        chosen.append(added)
    if not chosen:
        return []
    _ok, slot = _shadow_allocation_fits(chosen, holdings, cash)
    return [(row, affordable_shares(slot, row["price"])) for row in chosen]


def _apply_shadow_buys(book, judged, day, banned):
    for row, shares in plan_shadow_buys(judged, book["holdings"], book["cash"], banned):
        if shares >= 1:
            _buy(book, row, shares, day)


def advance_shadow(shadow, market, now):
    """Shadow ledger. Official holdings and rules are not touched."""
    trade_date = market.get("tradeDate")
    if not isinstance(trade_date, date) or trade_date < SHADOW_START:
        return shadow
    if not session_closed(trade_date, now):
        return shadow
    if shadow and shadow.get("lastTradeDate") == trade_date.isoformat():
        return shadow
    taiex = number(market.get("taiex"))
    opening = shadow is None
    if opening:
        if not taiex or taiex <= 0:
            return None
        shadow = new_shadow(taiex, trade_date)
    else:
        shadow = deepcopy(shadow)
        if taiex and taiex > 0:
            shadow["taiex"] = taiex
        elif shadow.get("navHistory"):
            shadow["taiex"] = shadow["navHistory"][-1]["taiex"]
        else:
            return shadow
    dates = [str(item) for item in (market.get("tradingDates") or [])]
    judged = _judge_shadow(market)
    by_code = {row["code"]: row for row in judged}
    _mark(shadow, _quotes(market))
    _shadow_totals(shadow, trade_date)
    peak = shadow.get("peakEquity") or shadow["startCash"]
    sold_today = set()
    reentered = False
    dropped = peak and (peak - shadow["equity"]) / peak >= SHADOW_DRAWDOWN
    if shadow.get("sidelined"):
        if not _index_above_month(market):
            _shadow_snapshot(shadow, trade_date, not taiex)
            shadow["lastTradeDate"] = trade_date.isoformat()
            return shadow
        shadow["sidelined"] = False
        reentered = True
    elif (not opening) and dropped:
        for holding in list(shadow["holdings"]):
            if holding.get("stalePrice"):
                continue
            _sell(shadow, holding, holding["price"], trade_date, "組合從高點回吐 10%，全部出場")
        shadow["sidelined"] = True
        shadow["peakEquity"] = peak
        _shadow_totals(shadow, trade_date)
        _shadow_snapshot(shadow, trade_date, not taiex)
        shadow["lastTradeDate"] = trade_date.isoformat()
        return shadow
    for holding in list(shadow["holdings"]):
        if holding.get("stalePrice"):
            continue
        price = holding["price"]
        if price >= holding["targetPrice"]:
            sold_today.add(holding["code"])
            _sell(shadow, holding, price, trade_date, f"收盤 {fmt_price(price)} 元，到達目標價 {fmt_price(holding['targetPrice'])} 元")
        elif price <= holding["stopPrice"]:
            sold_today.add(holding["code"])
            _sell(shadow, holding, price, trade_date, f"收盤 {fmt_price(price)} 元，跌到停損價 {fmt_price(holding['stopPrice'])} 元")
    review = (not opening) and _sessions_since(dates, shadow.get("lastReviewDate") or shadow["startDate"], trade_date) >= SHADOW_REVIEW_GAP
    if review:
        for holding in list(shadow["holdings"]):
            current = by_code.get(holding["code"])
            if current is None or not current.get("passed"):
                if holding.get("stalePrice"):
                    continue
                why = current["reason"] if current else "今天的資料裡找不到這檔"
                sold_today.add(holding["code"])
                _sell(shadow, holding, holding["price"], trade_date, f"定期檢討：{why}")
        replaced = 0
        while replaced < WEEKLY_REPLACEMENTS and shadow["holdings"]:
            weakest = min(shadow["holdings"], key=lambda item: (by_code.get(item["code"], {}).get("score") or 0, item["code"]))
            weak_score = by_code.get(weakest["code"], {}).get("score") or 0
            held_codes = {item["code"] for item in shadow["holdings"]}
            challenger = next((row for row in _rank(judged) if row.get("passed") and row["code"] not in held_codes), None)
            if challenger is None or challenger["score"] < weak_score + REPLACE_GAP:
                break
            sold_today.add(weakest["code"])
            _sell(
                shadow, weakest, weakest["price"], trade_date,
                f"定期檢討：這檔今天 {weak_score:.1f} 分，{challenger['code']} {challenger['name']} 有 {challenger['score']:.1f} 分，落後超過 8 分",
            )
            replaced += 1
        shadow["lastReviewDate"] = trade_date.isoformat()
    if opening:
        shadow["lastReviewDate"] = trade_date.isoformat()
    _apply_shadow_buys(shadow, judged, trade_date, sold_today)
    _shadow_totals(shadow, trade_date)
    # 出場後再買，高點從這次買回的總值重算，避免隔天又因舊高點立刻全部賣掉。
    shadow["peakEquity"] = shadow["equity"] if reentered or shadow["equity"] > peak else peak
    _shadow_snapshot(shadow, trade_date, (not taiex or taiex <= 0) and not opening)
    shadow["lastTradeDate"] = trade_date.isoformat()
    shadow["rulesNote"] = SHADOW_NOTE
    return shadow


def shadow_problems(shadow):
    if not shadow:
        return []
    issues = []
    if shadow["cash"] + shadow["marketValue"] != shadow["equity"]:
        issues.append("影子帳本現金加市值不等於總值")
    counts = defaultdict(int)
    equity = shadow["equity"] or 1
    for holding in shadow["holdings"]:
        key = holding.get("industry") or holding.get("sector")
        counts[key] += 1
        if holding["marketValue"] / equity > MAX_NAME + 0.001:
            issues.append(f"{holding['code']} 超過總值 20%")
        if not (holding["stopPrice"] < holding["buyPrice"] < holding["targetPrice"]):
            issues.append(f"{holding['code']} 目標價或停損價不合理")
    for key, count in counts.items():
        if count > SHADOW_MAX_PER_INDUSTRY:
            issues.append(f"{key} 超過 3 檔")
    if shadow.get("sidelined") and shadow["holdings"]:
        issues.append("出場後還留著持股")
    return issues


def complete_trade_records(book):
    """Fill realized P&L on older sells from the matching buy. Do not invent a missing target or stop."""
    if not book:
        return False
    changed = False
    lots = {}
    for trade in book.get("trades") or []:
        if trade.get("side") == "買進":
            lots[trade.get("code")] = trade
            continue
        if trade.get("side") != "賣出":
            continue
        buy = lots.get(trade.get("code"))
        if trade.get("realizedPnl") is None and buy and buy.get("shares") == trade.get("shares"):
            cost = int(buy.get("amount") or 0) + int(buy.get("fee") or 0)
            proceeds = int(trade.get("amount") or 0) - int(trade.get("fee") or 0) - int(trade.get("tax") or 0)
            trade["realizedPnl"] = proceeds - cost
            changed = True
        if buy:
            for key in ("targetPrice", "stopPrice"):
                if trade.get(key) is None and buy.get(key) is not None:
                    trade[key] = buy[key]
                    changed = True
    return changed


def _attach_shadow(book, market, now):
    if book is None:
        return False
    changed = False
    shadow = advance_shadow(book.get("shadow"), market, now)
    if shadow is not book.get("shadow"):
        issues = shadow_problems(shadow)
        if issues:
            for issue in issues:
                print(f"[AI團隊] 影子帳本沒寫入：{issue}")
        else:
            book["shadow"] = shadow
            changed = True
    if complete_trade_records(book):
        changed = True
    if book.get("rules") != list(RULES):
        book["rules"] = list(RULES)
        changed = True
    return changed


def main():
    market = load_market()
    now = datetime.now(TAIPEI)
    existing = load_book()
    updated = advance(existing, market, now)
    if updated is None or updated is existing:
        marked = mark_to_market(existing, market, now)
        base = marked if marked is not None and marked is not existing else existing
        if base is None:
            print("[AI團隊] 這個交易日不需更新（非盤中，或報價沒有變）。")
            return 0
        if marked is not None and marked is not existing:
            if marked["cash"] + marked["marketValue"] != marked["equity"]:
                print("[AI團隊] 盤中估價加總不對，沒有寫入。")
                return 1
            if marked.get("trades") != (existing or {}).get("trades") or marked.get("lastTradeDate") != (existing or {}).get("lastTradeDate"):
                print("[AI團隊] 盤中估價不該改到成交紀錄。")
                return 1
        side = _attach_shadow(base, market, now)
        if (marked is None or marked is existing) and not side:
            print("[AI團隊] 這個交易日不需更新（非盤中，或報價沒有變）。")
            return 0
        save_book(base)
        if marked is not None and marked is not existing:
            print(
                f"[AI團隊] 盤中估價 {marked['pricedAt']} 總值 {marked['equity']} "
                f"現金 {marked['cash']} 報酬 {marked['returnPct']}%"
            )
        else:
            print("[AI團隊] 已補上收盤紀錄或影子帳本。")
        return 0
    if not _attach_shadow(updated, market, now) and updated.get("rules") != list(RULES):
        updated["rules"] = list(RULES)
    issues = book_problems(updated)
    if issues:
        for issue in issues:
            print(f"[AI團隊] 檢查沒過：{issue}")
        return 1
    save_book(updated)
    print(
        f"[AI團隊] {updated['asOf']} {updated['dayLabel']} 總值 {updated['equity']} "
        f"現金 {updated['cash']} 報酬 {updated['returnPct']}% 持股 {len(updated['holdings'])} 檔"
    )
    shadow = updated.get("shadow") or {}
    if shadow.get("asOf"):
        print(
            f"[AI團隊] 影子帳本 {shadow['asOf']} 總值 {shadow['equity']} "
            f"報酬 {shadow['returnPct']}% 持股 {len(shadow.get('holdings') or [])} 檔"
        )
    for holding in updated["holdings"]:
        print(
            f"  {holding['code']} {holding['name']} {holding['shares']}股 "
            f"買 {holding['buyPrice']} 目標 {holding['targetPrice']} 停損 {holding['stopPrice']} "
            f"分數 {holding['score']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
