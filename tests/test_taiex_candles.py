import copy
import json
import unittest
from pathlib import Path

from scripts.update_stocks import (
    apply_taiex_change_from_previous_session,
    recompute_taiex_moving_averages,
    repair_taiex_candle_gaps,
)


def _load_published_taiex():
    summary = json.loads(Path("data/market_summary.json").read_text(encoding="utf-8"))
    return summary["taiex"]


class TaiexCandleRepairTests(unittest.TestCase):
    def test_published_series_keeps_dec_22_and_uses_previous_close(self):
        taiex = _load_published_taiex()
        dates = [c["time"] for c in taiex["candles"]]
        self.assertIn("2026-12-22", dates)
        self.assertIn("2026-12-23", dates)
        day22 = next(c for c in taiex["candles"] if c["time"] == "2026-12-22")
        self.assertEqual(
            (day22["open"], day22["high"], day22["low"], day22["close"]),
            (39224.14, 39538.62, 38549.58, 38667.49),
        )
        last = taiex["candles"][-1]
        prev = taiex["candles"][-2]
        self.assertEqual(taiex["price"], last["close"])
        self.assertEqual(taiex["change"], round(last["close"] - prev["close"], 2))
        self.assertEqual(taiex["changePct"], round((last["close"] / prev["close"] - 1.0) * 100.0, 2))
        self.assertIsNotNone(last["ma5"])
        self.assertIsNotNone(last["ma20"])
        self.assertIsNotNone(last["ma60"])

    def test_next_update_keeps_published_day_when_yahoo_blanks_it(self):
        published = _load_published_taiex()
        yahoo = copy.deepcopy(published)
        yahoo["candles"] = [c for c in yahoo["candles"] if c["time"] != "2026-12-22"]
        recompute_taiex_moving_averages(yahoo["candles"])
        yahoo["change"] = round(yahoo["price"] - yahoo["candles"][-2]["close"], 2)
        yahoo["changePct"] = round((yahoo["price"] / yahoo["candles"][-2]["close"] - 1.0) * 100.0, 2)
        self.assertNotIn("2026-12-22", [c["time"] for c in yahoo["candles"]])
        # Last-bar freshness check would miss this interior gap.
        self.assertEqual(yahoo["candles"][-1]["time"], published["candles"][-1]["time"])

        repaired = repair_taiex_candle_gaps(yahoo, published)
        dates = [c["time"] for c in repaired["candles"]]
        self.assertIn("2026-12-22", dates)
        last = repaired["candles"][-1]
        prev = repaired["candles"][-2]
        self.assertEqual(repaired["change"], round(last["close"] - prev["close"], 2))
        self.assertEqual(repaired["changePct"], round((last["close"] / prev["close"] - 1.0) * 100.0, 2))
        published_by_day = {c["time"]: c for c in published["candles"]}
        for day in ("2026-12-22", "2026-12-23"):
            got = next(c for c in repaired["candles"] if c["time"] == day)
            expected = published_by_day[day]
            self.assertEqual(got["close"], expected["close"])
            self.assertAlmostEqual(got["ma5"], expected["ma5"], places=1)
            self.assertAlmostEqual(got["ma20"], expected["ma20"], places=1)
            self.assertAlmostEqual(got["ma60"], expected["ma60"], places=1)

    def test_change_uses_previous_session_close_when_price_matches_last_bar(self):
        taiex = {
            "price": 37271.13,
            "change": -2249.56,
            "changePct": -5.69,
            "candles": [
                {"time": "2026-12-22", "close": 38667.49},
                {"time": "2026-12-23", "close": 37271.13},
            ],
        }
        apply_taiex_change_from_previous_session(taiex)
        self.assertEqual(taiex["change"], -1396.36)
        self.assertEqual(taiex["changePct"], -3.61)


if __name__ == "__main__":
    unittest.main()
