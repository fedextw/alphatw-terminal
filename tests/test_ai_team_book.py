import json
import unittest
from datetime import date, datetime

from scripts.ai_team_book import (
    RULES,
    advance,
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
        self.assertFalse(session_closed(day, datetime(2026, 12, 11, 14, 30, tzinfo=TAIPEI)))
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
        self.assertIs(advance(saved, market, OPEN), saved)
        fresh = advance(None, market, OPEN)
        self.assertEqual(book_problems(fresh), [])
        self.assertGreaterEqual(len(fresh["holdings"]), 6)
        self.assertLessEqual(len(fresh["holdings"]), 10)


if __name__ == "__main__":
    unittest.main()
