"""Rule-based screens. Thresholds are constants; missing inputs never become a pass."""

MIN_AVG_VOLUME_LOTS = 500
CHASE_ABOVE_MA20 = 0.15
REVENUE_MONTHS = 3
INST_DAYS = 3
MA_FAST = 20
MA_SLOW = 60

FILTERS = (
    "excludeLandmines",
    "revenueGrowth",
    "trendUp",
    "noChase",
    "instStreak",
    "profitQuality",
)
PRESETS = {
    "potential": ("excludeLandmines", "revenueGrowth", "trendUp", "noChase", "instStreak"),
    "quality": ("excludeLandmines", "revenueGrowth", "trendUp", "noChase", "profitQuality"),
}
LABELS = {
    "excludeLandmines": "排除地雷股",
    "revenueGrowth": "營收連續成長",
    "trendUp": "趨勢向上",
    "noChase": "不追高",
    "instStreak": "法人連續買超",
    "profitQuality": "獲利品質",
    "potential": "潛力股",
    "quality": "優質好股",
}


def _mean(values):
    return sum(values) / len(values) if values else None


def moving_average(closes, window):
    if len(closes) < window or any(v is None or v <= 0 for v in closes[-window:]):
        return None
    return _mean(closes[-window:])


def consecutive_positive(values, need):
    if len(values) < need:
        return False
    return all(v is not None and v > 0 for v in values[-need:])


def months_consecutive(months):
    if len(months) < 2:
        return len(months) == 1
    year, month = (int(part) for part in months[0].split("-"))
    for item in months[1:]:
        nxt_year, nxt_month = (int(part) for part in item.split("-"))
        expect = (year + 1, 1) if month == 12 else (year, month + 1)
        if (nxt_year, nxt_month) != expect:
            return False
        year, month = nxt_year, nxt_month
    return True


def quarters_adjacent(older, newer):
    year, quarter = int(older[:4]), int(older[-1])
    nxt_year, nxt_quarter = int(newer[:4]), int(newer[-1])
    if quarter < 4:
        return nxt_year == year and nxt_quarter == quarter + 1
    return nxt_year == year + 1 and nxt_quarter == 1


def non_decreasing(values, need):
    if len(values) < need:
        return False
    window = values[-need:]
    if any(v is None for v in window):
        return False
    return all(window[i] <= window[i + 1] for i in range(len(window) - 1))


def landmine_reasons(stock, avg_volume):
    flags = stock.get("riskFlags") or []
    reasons = []
    if stock.get("fullCashDelivery") or any("全額交割" in flag for flag in flags):
        reasons.append("全額交割股")
    if any("處置" in flag for flag in flags):
        reasons.append("處置股")
    if any("注意股" in flag for flag in flags):
        reasons.append("注意股")
    if avg_volume is None:
        reasons.append("成交量歷史不足")
    elif avg_volume < MIN_AVG_VOLUME_LOTS:
        reasons.append("流動性不足")
    return reasons


def evaluate(stock, metrics):
    """Return which filters this stock passes. Unavailable inputs do not pass."""
    if stock.get("market") == "ETF":
        return {"passed": [], "tags": [], "blocked": ["ETF不納入個股濾網"], "buyablePresets": []}
    closes = [v for v in (metrics.get("closes") or []) if v is not None and v > 0]
    price = metrics.get("price")
    if price is None or price <= 0:
        price = stock.get("price") or 0
    ma20 = moving_average(closes, MA_FAST)
    ma60 = moving_average(closes, MA_SLOW)
    ma60_prev = moving_average(closes[:-1], MA_SLOW) if len(closes) > MA_SLOW else None
    volumes = [v for v in (metrics.get("volumes") or []) if v is not None]
    avg_volume = _mean(volumes[-MA_FAST:]) if len(volumes) >= MA_FAST else None
    revenue = metrics.get("revenueYoy") or []
    foreign = metrics.get("foreignNet") or []
    trust = metrics.get("trustNet") or []
    eps = metrics.get("eps") or []
    margin = metrics.get("grossMargin") or []
    roe = metrics.get("roe") or []

    passed = []
    blocked = landmine_reasons(stock, avg_volume)
    if not blocked:
        passed.append("excludeLandmines")

    revenue_months = metrics.get("revenueMonths") or []
    revenue_span = len(revenue_months) < REVENUE_MONTHS or months_consecutive(revenue_months[-REVENUE_MONTHS:])
    if revenue_span and consecutive_positive(revenue, REVENUE_MONTHS):
        passed.append("revenueGrowth")
    elif len(revenue) < REVENUE_MONTHS or not revenue_span:
        blocked.append("月營收月份不足")

    trend_ok = (
        ma20 is not None and ma60 is not None and ma60_prev is not None
        and price > ma20 and price > ma60 and ma60 > ma60_prev
    )
    if trend_ok:
        passed.append("trendUp")
    elif ma60_prev is None:
        blocked.append("均線歷史不足")

    tags = []
    if ma20 is None:
        blocked.append("無法判斷是否追高")
    elif price > ma20 * (1 + CHASE_ABOVE_MA20):
        tags.append("等拉回")
        blocked.append("等拉回")
    else:
        passed.append("noChase")

    inst_ok = consecutive_positive(foreign, INST_DAYS) or consecutive_positive(trust, INST_DAYS)
    if inst_ok:
        passed.append("instStreak")
    elif len(foreign) < INST_DAYS and len(trust) < INST_DAYS:
        blocked.append("法人買賣歷史不足")

    quarters = metrics.get("fundQuarters") or []
    adjacent = len(quarters) < 2 or quarters_adjacent(quarters[-2], quarters[-1])
    quality_ok = adjacent and non_decreasing(eps, 2) and non_decreasing(margin, 2)
    if quality_ok and len([v for v in roe if v is not None]) >= 2:
        quality_ok = non_decreasing(roe, 2)
    if quality_ok:
        passed.append("profitQuality")
    elif len(eps) < 2 or len(margin) < 2:
        blocked.append("獲利季度不足")

    preset_hits = [name for name, keys in PRESETS.items() if all(key in passed for key in keys)]
    return {
        "passed": passed,
        "tags": tags,
        "blocked": blocked,
        "buyablePresets": preset_hits,
        "ma20": None if ma20 is None else round(ma20, 4),
        "ma60": None if ma60 is None else round(ma60, 4),
        "avgVolumeLots": None if avg_volume is None else round(avg_volume, 2),
    }
