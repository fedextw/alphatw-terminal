import unittest

from scripts.market_publication import quote_update_error
from scripts.mops_history import apply_statement_snapshots, single_quarter_metrics, statement_gap
from scripts.screen_filters import evaluate, months_consecutive, quarters_adjacent
from scripts.screen_history import (
    empty, fill_fundamentals, fill_institutional, metrics_for, record_fundamentals, record_institutional,
    record_prices, record_revenue,
)


def stock():
    return {"code": "2330", "name": "台積電", "market": "上市", "price": 100, "riskFlags": [], "riskDetail": ""}


def rising_closes(n=70, start=50):
    return [start + i for i in range(n)]


class ScreenFilterTests(unittest.TestCase):
    def test_potential_passes_only_with_real_history(self):
        closes = rising_closes()
        metrics = {
            "closes": closes,
            "volumes": [800] * 20,
            "price": closes[-1],
            "foreignNet": [10, 12, 8],
            "trustNet": [-1, -1, -1],
            "revenueYoy": [1.2, 3.0, 4.5],
            "eps": [1.0, 1.2],
            "grossMargin": [40.0, 41.0],
            "roe": [],
        }
        result = evaluate(stock(), metrics)
        self.assertIn("excludeLandmines", result["passed"])
        self.assertIn("revenueGrowth", result["passed"])
        self.assertIn("trendUp", result["passed"])
        self.assertIn("noChase", result["passed"])
        self.assertIn("instStreak", result["passed"])
        self.assertIn("potential", result["buyablePresets"])
        self.assertIn("profitQuality", result["passed"])
        self.assertIn("quality", result["buyablePresets"])

    def test_landmine_chase_and_missing_quality_do_not_pass(self):
        closes = rising_closes()
        extended = dict(stock(), price=closes[-1] * 2, riskFlags=["🚨 處置股"])
        result = evaluate(extended, {
            "closes": closes, "volumes": [100] * 20, "price": extended["price"],
            "foreignNet": [1], "trustNet": [1], "revenueYoy": [5], "eps": [1], "grossMargin": [10], "roe": [],
        })
        self.assertNotIn("excludeLandmines", result["passed"])
        self.assertIn("等拉回", result["tags"])
        self.assertNotIn("noChase", result["passed"])
        self.assertNotIn("profitQuality", result["passed"])
        self.assertEqual(result["buyablePresets"], [])

    def test_quality_needs_two_non_falling_quarters_and_ignores_missing_roe(self):
        closes = rising_closes()
        metrics = {
            "closes": closes, "volumes": [900] * 20, "price": closes[-1],
            "foreignNet": [1, 1, 1], "trustNet": [0, 0, 0],
            "revenueYoy": [2, 2, 2], "eps": [1.5, 1.5], "grossMargin": [30, 31], "roe": [None, None],
        }
        result = evaluate(stock(), metrics)
        self.assertIn("profitQuality", result["passed"])
        self.assertIn("quality", result["buyablePresets"])

    def test_history_appends_once_and_does_not_rewrite(self):
        data = empty()
        rows = [{"code": "2330", "market": "上市", "price": 100, "volLots": 500,
                 "foreignNetLots": 3, "trustNetLots": -1, "revYoY": 8}]
        self.assertTrue(record_prices(data, "2026-12-08", rows))
        self.assertFalse(record_prices(data, "2026-12-08", [{"code": "2330", "market": "上市", "price": 999, "volLots": 1}]))
        self.assertEqual(data["close"]["2330"], [100])
        self.assertTrue(record_institutional(data, "2026-12-08", rows))
        self.assertTrue(record_revenue(data, "2026-10", rows))
        self.assertTrue(record_fundamentals(data, "2026Q3", [{"code": "2330", "eps": 2, "grossMargin": 50, "roe": None}]))
        view = metrics_for(data, "2330", price=100)
        self.assertEqual(view["closes"], [100])
        self.assertEqual(view["revenueYoy"], [8])
        self.assertEqual(view["eps"], [2])
        self.assertIsNone(view["roe"][0])

    def test_quote_failure_is_loud_and_cached_tdcc_is_not(self):
        fresh = {"tradeDate": "2026-12-09", "sources": {
            "twseQuotes": {"ok": True, "usedCache": False},
            "tpexQuotes": {"ok": True, "usedCache": False},
            "tdccDispersion": {"ok": False, "usedCache": True},
        }}
        self.assertIsNone(quote_update_error(fresh))
        stale = {"tradeDate": "2026-12-09", "sources": {
            "twseQuotes": {"ok": False, "usedCache": True},
            "tpexQuotes": {"ok": True, "usedCache": False},
        }}
        self.assertIn("上市", quote_update_error(stale))
        self.assertIn("沒有行情交易日", quote_update_error({"tradeDate": "", "sources": {}}))

    def test_cumulative_statements_become_single_quarters(self):
        snapshots = [
            ("2025Q1", {"2330": {"eps": 10, "rev": 100, "gp": 40, "ni": 20, "equity": 200}}),
            ("2025Q2", {"2330": {"eps": 25, "rev": 260, "gp": 104, "ni": 50, "equity": 210}}),
        ]
        quarters, derived = single_quarter_metrics(snapshots)
        self.assertEqual(quarters, ["2025Q1", "2025Q2"])
        q1, q2 = derived["2330"]
        self.assertEqual(q1[0], 10)
        self.assertEqual(q2[0], 15)
        self.assertEqual(q2[1], 40)
        self.assertAlmostEqual(q2[2], 30 / 210 * 100, places=4)
        self.assertTrue(months_consecutive(["2026-08", "2026-09", "2026-10"]))
        self.assertFalse(months_consecutive(["2026-08", "2026-10"]))
        self.assertTrue(quarters_adjacent("2025Q4", "2026Q1"))

    def test_otc_institutional_fill_does_not_replace_listed_prints(self):
        data = empty()
        record_institutional(data, "2026-12-09", [{"code": "2330", "market": "上市", "foreignNetLots": 5, "trustNetLots": 1}])
        filled = fill_institutional(data, "2026-12-09", [
            {"code": "2330", "market": "上市", "foreignNetLots": 99, "trustNetLots": 99},
            {"code": "6488", "market": "上櫃", "foreignNetLots": -3, "trustNetLots": 4},
        ])
        self.assertEqual(filled, 1)
        self.assertEqual(data["foreignNet"]["2330"], [5])
        self.assertEqual(data["trustNet"]["6488"], [4])

    def test_new_quarter_is_stored_as_single_quarter_without_replacing_old_numbers(self):
        data = empty()
        record_fundamentals(data, "2026Q1", [{"code": "2330", "eps": 1, "grossMargin": 40, "roe": 5}])
        record_fundamentals(data, "2026Q2", [
            {"code": "2330", "eps": 9, "grossMargin": None, "roe": None},
            {"code": "3105", "eps": None, "grossMargin": None, "roe": None},
        ])
        self.assertTrue(statement_gap(data, "2026Q3"))
        company = {"eps": 1, "rev": 100, "gp": 40, "ni": 10, "equity": 200}
        later = {"eps": 3, "rev": 220, "gp": 88, "ni": 25, "equity": 210}
        newest = {"eps": 6, "rev": 400, "gp": 160, "ni": 40, "equity": 220}
        apply_statement_snapshots(data, [
            ("2026Q1", {"2330": company, "3105": company}),
            ("2026Q2", {"2330": later, "3105": later}),
            ("2026Q3", {"2330": newest, "3105": newest}),
        ])
        self.assertEqual(data["eps"]["2330"][1], 9)
        self.assertEqual(data["eps"]["3105"][1], 2)
        self.assertEqual(data["fundQuarters"][-1], "2026Q3")
        self.assertEqual(data["eps"]["3105"][-1], 3)
        self.assertEqual(data["grossMargin"]["2330"][1], 40)
        self.assertEqual(fill_fundamentals(data, "2026Q2", [{"code": "2330", "eps": 2, "grossMargin": 40, "roe": 1}]), 0)
        self.assertEqual(data["eps"]["2330"][1], 9)


if __name__ == "__main__":
    unittest.main()
