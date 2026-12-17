import json
import unittest
from datetime import date, datetime, time

from scripts.ai_team_book import (
    RULES,
    _skip_report,
    advance,
    advance_shadow,
    book_problems,
    fair_value,
    fee_on,
    floor_tick,
    judge,
    load_book,
    load_market,
    mark_to_market,
    session_closed,
    settle,
    shadow_problems,
    tax_on,
)
from zoneinfo import ZoneInfo

TAIPEI = ZoneInfo("Asia/Taipei")
OPEN = datetime(2026, 12, 11, 15, 0, tzinfo=TAIPEI)


def closes_for(price=100):
    return [price - 2] * 70


def metrics_for(price=100, revenue=None):
    return {
        "closes": closes_for(price),
        "volumes": [1000] * 20,
        "price": price,
        "foreignNet": [5, 6, 7],
        "trustNet": [0, 0, 0],
        "revenueYoy": [6, 8, 12] if revenue is None else revenue,
        "revenueMonths": ["2026-09", "2026-10", "2026-11"],
        "eps": [1.0, 1.2],
        "grossMargin": [30.0, 32.0],
        "roe": [8.0, 9.0],
        "fundQuarters": ["2026Q1", "2026Q2"],
    }


def stock_for(code, sector, price=100, **extra):
    row = {
        "code": code,
        "name": f"測試{code}",
        "market": "上市",
        "sector": sector,
        "price": price,
        "pe": 10,
        "pb": 1,
        "yield": 5,
        "revYoY": 20,
        "tradeValue": 1.5,
        "volLots": 1000,
        "instNetLots": 10,
        "riskFlags": [],
    }
    row.update(extra)
    return row


def market_of(pairs, day=date(2026, 12, 11), taiex=18000):
    stocks = [pair[0] for pair in pairs]
    metrics = {pair[0]["code"]: pair[1] for pair in pairs}
    return {
        "tradeDate": day,
        "taiex": taiex,
        "stocks": stocks,
        "potential": set(),
        "quality": {"A1"},
        "metrics": lambda stock: metrics[stock["code"]],
    }


def eight_names():
    sectors = ["食品", "鋼鐵", "航運", "電機", "化學", "塑膠", "貿易", "通信"]
    pairs = []
    for index, sector in enumerate(sectors):
        price = 750 if index == 0 else 20 + index
        pairs.append((stock_for(f"A{index}", sector, price), metrics_for(price)))
    return pairs


class FeeTests(unittest.TestCase):
    def test_fee_and_tax_round_half_up(self):
        self.assertEqual(fee_on(10000), 14)
        self.assertEqual(tax_on(10000), 30)
        self.assertEqual(fee_on(14035), 20)
        gross, fee, tax = settle(10, 100, True)
        self.assertEqual(gross, 1000)
        self.assertEqual(fee, fee_on(1000))
        self.assertEqual(tax, tax_on(1000))

    def test_fair_value_uses_only_the_three_anchors(self):
        fair, note = fair_value(100, 10, 1, 5, 20)
        self.assertAlmostEqual(fair, (130 + 100 + 122) / 3)
        self.assertIn("本益比", note)
        self.assertIn("殖利率", note)
        self.assertIn("淨值比", note)
        self.assertEqual(floor_tick(fair), 117.0)

    def test_session_uses_the_close_not_the_intraday_print(self):
        day = date(2026, 12, 11)
        self.assertFalse(session_closed(day, datetime(2026, 12, 11, 14, 29, tzinfo=TAIPEI)))
        self.assertTrue(session_closed(day, datetime(2026, 12, 11, 14, 30, tzinfo=TAIPEI)))
        self.assertTrue(session_closed(day, datetime(2026, 12, 11, 14, 31, tzinfo=TAIPEI)))
        self.assertTrue(session_closed(day, datetime(2026, 12, 12, 9, 0, tzinfo=TAIPEI)))


class BookRuleTests(unittest.TestCase):
    def test_cash_plus_market_value_and_position_limits(self):
        book = advance(None, market_of(eight_names()), OPEN)
        self.assertEqual(book_problems(book), [])
        self.assertEqual(book["cash"] + book["marketValue"], book["equity"])
        self.assertGreaterEqual(len(book["holdings"]), 6)
        self.assertLessEqual(len(book["holdings"]), 10)
        self.assertGreaterEqual(book["cash"] / book["equity"], 0.10)
        odd = next(item for item in book["holdings"] if item["code"] == "A0")
        self.assertNotEqual(odd["shares"] % 1000, 0)
        self.assertLessEqual(odd["marketValue"] / book["equity"], 0.20)
        for holding in book["holdings"]:
            gross, fee, tax = settle(holding["shares"], holding["buyPrice"], False)
            self.assertEqual(holding["cost"], gross + fee)
            self.assertEqual(tax, 0)
            self.assertGreater(holding["targetPrice"], holding["buyPrice"])
            self.assertLess(holding["stopPrice"], holding["buyPrice"])

    def test_missing_revenue_landmine_and_chase_are_not_bought(self):
        pairs = eight_names()
        missing = stock_for("MISS", "食品", 30)
        missing_metrics = metrics_for(30, revenue=[])
        landmine = stock_for("BOOM", "鋼鐵", 30, riskFlags=["處置股"])
        chased = stock_for("HIGH", "航運", 100)
        chased_metrics = metrics_for(100)
        chased_metrics["closes"] = [86] * 70
        pairs.extend([(missing, missing_metrics), (landmine, metrics_for(30)), (chased, chased_metrics)])
        book = advance(None, market_of(pairs), OPEN)
        codes = {item["code"] for item in book["holdings"]}
        self.assertNotIn("MISS", codes)
        self.assertNotIn("BOOM", codes)
        self.assertNotIn("HIGH", codes)
        self.assertIn("月營收", judge(missing, missing_metrics)["reason"])

    def test_same_sector_stays_within_40_percent(self):
        pairs = [(stock_for(f"S{i}", "航運業", 20), metrics_for(20)) for i in range(6)]
        pairs += [(stock_for(f"Z{i}", f"產業{i}", 20), metrics_for(20)) for i in range(4)]
        book = advance(None, market_of(pairs), OPEN)
        self.assertEqual(book_problems(book), [])
        shipping = sum(item["marketValue"] for item in book["holdings"] if item["sector"] == "航運業")
        self.assertLessEqual(shipping / book["equity"], 0.40)
        self.assertGreaterEqual(len(book["holdings"]), 6)

    def test_intraday_mark_updates_value_without_trading(self):
        market = market_of(eight_names())
        book = advance(None, market, OPEN)
        trades = json.loads(json.dumps(book["trades"]))
        held = book["holdings"][0]
        for stock in market["stocks"]:
            if stock["code"] == held["code"]:
                stock["price"] = round(stock["price"] * 1.04, 2)
        now = datetime(2026, 12, 11, 10, 15, tzinfo=TAIPEI)
        marked = mark_to_market(book, market, now)
        self.assertEqual(marked["trades"], trades)
        self.assertEqual(marked["lastTradeDate"], book["lastTradeDate"])
        self.assertEqual({item["code"] for item in marked["holdings"]}, {item["code"] for item in book["holdings"]})
        changed = next(item for item in marked["holdings"] if item["code"] == held["code"])
        self.assertNotEqual(changed["price"], held["price"])
        self.assertEqual(marked["cash"] + marked["marketValue"], marked["equity"])
        self.assertEqual(len(marked["hourlyNav"]), 1)
        self.assertEqual(marked["hourlyNav"][0]["time"], "2026-12-11 10:00")
        again = mark_to_market(marked, market, now.replace(minute=40))
        self.assertEqual(len(again["hourlyNav"]), 1)
        later = mark_to_market(marked, market, datetime(2026, 12, 11, 11, 5, tzinfo=TAIPEI))
        self.assertEqual(len(later["hourlyNav"]), 2)
        self.assertIsNone(mark_to_market(book, market, datetime(2026, 12, 11, 15, 10, tzinfo=TAIPEI)))
        self.assertIsNone(advance(None, market, now))

    def test_intraday_does_not_trade_and_same_close_is_not_repeated(self):
        market = market_of(eight_names())
        self.assertIsNone(advance(None, market, datetime(2026, 12, 11, 10, 0, tzinfo=TAIPEI)))
        book = advance(None, market, OPEN)
        again = advance(book, market, OPEN)
        self.assertIs(again, book)
        self.assertEqual(len(book["trades"]), len(book["holdings"]))

    def test_stop_sells_at_the_close_and_charges_tax(self):
        pairs = eight_names()
        book = advance(None, market_of(pairs), OPEN)
        target = book["holdings"][0]
        stop = target["stopPrice"]
        for stock, metrics in pairs:
            if stock["code"] == target["code"]:
                stock["price"] = stop
                metrics["price"] = stop
                metrics["closes"] = [stop] * 70
        sold = advance(book, market_of(pairs, day=date(2026, 12, 14), taiex=18100), datetime(2026, 12, 14, 15, 0, tzinfo=TAIPEI))
        trade = next(item for item in sold["trades"] if item["code"] == target["code"] and item["side"] == "賣出")
        gross, fee, tax = settle(trade["shares"], stop, True)
        self.assertEqual(trade["amount"], gross)
        self.assertEqual(trade["fee"], fee)
        self.assertEqual(trade["tax"], tax)
        self.assertGreater(tax, 0)
        self.assertEqual(trade["realizedPnl"], gross - fee - tax - target["cost"])
        self.assertEqual(trade["targetPrice"], target["targetPrice"])
        self.assertEqual(trade["stopPrice"], target["stopPrice"])
        self.assertNotIn(target["code"], {item["code"] for item in sold["holdings"]})
        self.assertEqual(sold["cash"] + sold["marketValue"], sold["equity"])
        self.assertEqual(book_problems(sold), [])

    def test_rules_text_states_the_weights_and_fees(self):
        text = "\n".join(RULES)
        self.assertIn("25%", text)
        self.assertIn("0.1425%", text)
        self.assertIn("0.3%", text)
        self.assertIn("40%", text)
        self.assertIn("20%", text)


class LiveBookTests(unittest.TestCase):
    def test_committed_opening_book_matches_the_engine(self):
        market = load_market()
        saved = load_book()
        self.assertEqual(book_problems(saved), [])
        self.assertGreaterEqual(len(saved["holdings"]), 6)
        self.assertEqual(saved["cash"] + saved["marketValue"], saved["equity"])
        self.assertEqual(saved["rules"], list(RULES))
        self.assertGreaterEqual(len(saved["navHistory"]), 1)
        self.assertEqual(saved["navHistory"][0]["index"], round(saved["navHistory"][0]["equity"] / 300000 * 100, 2))
        # 同一個收盤日不再重選，避免下午報價變動把早上的建倉蓋掉。
        closed_day = date.fromisoformat(saved["lastTradeDate"])
        held = dict(market, tradeDate=closed_day)
        same_close = datetime.combine(closed_day, time(15, 0), tzinfo=TAIPEI)
        self.assertIs(advance(saved, held, same_close), saved)
        fresh_now = datetime.combine(market["tradeDate"], time(15, 0), tzinfo=TAIPEI)
        fresh = advance(None, market, fresh_now)
        self.assertEqual(book_problems(fresh), [])
        self.assertGreaterEqual(len(fresh["holdings"]), 6)
        self.assertLessEqual(len(fresh["holdings"]), 10)


def shadow_market(pairs, day, taiex=18000, dates=(), closes=()):
    market = market_of(pairs, day=day, taiex=taiex)
    market["tradingDates"] = list(dates)
    market["taiexCloses"] = list(closes) or [taiex] * 20
    return market


def at_close(day):
    return datetime.combine(day, time(14, 30), tzinfo=TAIPEI)


class RecordTests(unittest.TestCase):
    def test_skip_summary_groups_reasons_that_differ_only_by_numbers(self):
        rows = [
            {"passed": False, "code": "A", "name": "甲", "reason": "合理價只比股價高 3.2%，不到 8%", "tradeValue": 2},
            {"passed": False, "code": "B", "name": "乙", "reason": "合理價只比股價高 -4.0%，不到 8%", "tradeValue": 1},
            {"passed": False, "code": "C", "name": "丙", "reason": "近 20 日最低收盤 10.5 元，離買價超過 15%，這次不買", "tradeValue": 1},
            {"passed": False, "code": "D", "name": "丁", "reason": "近 20 日最低收盤 22 元，離買價超過 15%，這次不買", "tradeValue": 1},
        ]
        summary, examples = _skip_report(rows, set())
        reasons = {item["reason"]: item["count"] for item in summary}
        self.assertEqual(reasons["合理價沒有比股價至少高 8%"], 2)
        self.assertEqual(reasons["近 20 日最低收盤離買價超過 15%，這次不買"], 2)
        self.assertEqual(len(summary), 2)
        self.assertIn("3.2%", examples[0]["reason"])

    def test_profit_score_uses_the_latest_adjacent_quarters(self):
        metrics = metrics_for(100)
        metrics["fundQuarters"] = ["2026Q1", "2026Q2", "2026Q3"]
        metrics["eps"] = [1.0, 1.1, 1.4]
        metrics["grossMargin"] = [30.0, 31.0, 33.0]
        metrics["roe"] = [8.0, 8.5, 9.0]
        row = judge(stock_for("3105", "半導體業", 100), metrics)
        self.assertTrue(row["passed"])
        self.assertIn("2026Q2 對 2026Q3", row["reason"])
        self.assertNotIn("2026Q1 對 2026Q2", row["reason"])
        metrics["eps"] = [1.0, 1.1, None]
        metrics["grossMargin"] = [30.0, 31.0, None]
        fallback = judge(stock_for("3105", "半導體業", 100), metrics)
        self.assertTrue(fallback["passed"])
        self.assertIn("2026Q1 對 2026Q2", fallback["reason"])
        metrics["fundQuarters"] = ["2026Q1", "2026Q3"]
        metrics["eps"] = [1.0, 1.4]
        metrics["grossMargin"] = [30.0, 33.0]
        skipped = judge(stock_for("3105", "半導體業", 100), metrics)
        self.assertFalse(skipped["passed"])
        self.assertIn("不是相鄰", skipped["reason"])


class ShadowBookTests(unittest.TestCase):
    def test_shadow_drops_the_eight_percent_gate_and_widens_the_chase_limit(self):
        cheap = stock_for("LOW", "食品", 100, pe=13.5, pb=1.4, revYoY=5)
        cheap["yield"] = 5
        metrics = metrics_for(100, revenue=[5, 6, 7])
        official = judge(cheap, metrics)
        shadow = judge(cheap, metrics, profile="shadow")
        self.assertFalse(official["passed"])
        self.assertIn("不到 8%", official["reason"])
        self.assertTrue(shadow["passed"])
        chased = stock_for("HIGH", "航運", 100)
        chased_metrics = metrics_for(100)
        chased_metrics["closes"] = [86] * 70
        self.assertFalse(judge(chased, chased_metrics)["passed"])
        self.assertTrue(judge(chased, chased_metrics, profile="shadow")["passed"])
        chased_metrics["price"] = 112
        too_high = stock_for("HIGHER", "航運", 112)
        blocked = judge(too_high, chased_metrics, profile="shadow")
        self.assertFalse(blocked["passed"])
        self.assertIn("25%", blocked["reason"])

    def test_other_sector_does_not_share_one_industry_cap(self):
        pairs = [(stock_for(f"O{i}", "其他", 20 + i, tradeValue=5), metrics_for(20 + i)) for i in range(4)]
        pairs += [(stock_for(f"Z{i}", f"產業{i}", 20, tradeValue=1), metrics_for(20)) for i in range(4)]
        day = date(2026, 12, 17)
        shadow = advance_shadow(None, shadow_market(pairs, day), at_close(day))
        self.assertEqual(shadow_problems(shadow), [])
        others = [item for item in shadow["holdings"] if item["sector"] == "其他"]
        self.assertEqual(len(others), 4)
        self.assertEqual(len({item["industry"] for item in others}), 4)

    def test_drawdown_exits_everything_until_the_index_reclaims_its_month_average(self):
        day = date(2026, 12, 17)
        pairs = eight_names()
        shadow = advance_shadow(None, shadow_market(pairs, day), at_close(day))
        self.assertGreaterEqual(len(shadow["holdings"]), 6)
        self.assertNotIn("shadow", advance(None, market_of(pairs), OPEN))
        crashed = []
        for stock, metrics in pairs:
            price = round(stock["price"] * 0.8, 2)
            crashed.append((stock_for(stock["code"], stock["sector"], price), metrics_for(price)))
        day2 = date(2026, 12, 18)
        flat = advance_shadow(shadow, shadow_market(crashed, day2, taiex=17000, closes=[18000] * 20), at_close(day2))
        self.assertEqual(flat["holdings"], [])
        self.assertTrue(flat["sidelined"])
        self.assertTrue(all("回吐 10%" in item["reason"] for item in flat["trades"] if item["side"] == "賣出"))
        self.assertTrue(all(item.get("realizedPnl") is not None and item.get("targetPrice") and item.get("stopPrice") for item in flat["trades"] if item["side"] == "賣出"))
        day3 = date(2026, 12, 21)
        back = advance_shadow(
            flat,
            shadow_market(pairs, day3, taiex=19000, dates=["2026-12-18", "2026-12-21"], closes=[18000] * 20),
            at_close(day3),
        )
        self.assertFalse(back["sidelined"])
        self.assertGreaterEqual(len(back["holdings"]), 6)
        self.assertEqual(shadow_problems(back), [])

    def test_review_waits_five_trading_days(self):
        day = date(2026, 12, 17)
        pairs = eight_names()
        shadow = advance_shadow(None, shadow_market(pairs, day), at_close(day))
        held = shadow["holdings"][0]
        weak = []
        for stock, metrics in pairs:
            price = stock["price"]
            row_metrics = metrics_for(price)
            if stock["code"] == held["code"]:
                price = round(held["stopPrice"] * 1.01, 2)
                row_metrics = metrics_for(price)
                row_metrics["closes"] = [price * 1.08] * 70
                row_metrics["price"] = price
            weak.append((stock_for(stock["code"], stock["sector"], price), row_metrics))
        day2 = date(2026, 12, 18)
        held_still = advance_shadow(shadow, shadow_market(weak, day2, dates=["2026-12-18"]), at_close(day2))
        self.assertIn(held["code"], {item["code"] for item in held_still["holdings"]})
        day5 = date(2026, 12, 24)
        dates = ["2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]
        reviewed = advance_shadow(held_still, shadow_market(weak, day5, dates=dates), at_close(day5))
        self.assertNotIn(held["code"], {item["code"] for item in reviewed["holdings"]})
        sold = next(item for item in reviewed["trades"] if item["code"] == held["code"] and item["side"] == "賣出")
        self.assertIn("定期檢討", sold["reason"])
        self.assertEqual(shadow_problems(reviewed), [])


if __name__ == "__main__":
    unittest.main()
