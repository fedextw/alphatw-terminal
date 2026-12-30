import copy
import unittest
from datetime import datetime
from unittest.mock import Mock, patch

from scripts import update_stocks


class TaiexSummarySyncTests(unittest.TestCase):
    def initial(self):
        return {
            "price": 38575.19,
            "high": 38718.55,
            "low": 38373.31,
            "volume": 1000,
            "candles": [
                {"time": "2026-12-29", "open": 38230.33, "high": 38928.34,
                 "low": 38116.57, "close": 38774.44, "volume": 2783500},
            ],
        }

    def run_overlay(self, taiex, row):
        class Frozen(datetime):
            @classmethod
            def now(cls, tz=None):
                return datetime(2026, 12, 30, 9, 10, tzinfo=update_stocks.TW_TZ)
        response = Mock()
        response.json.return_value = {"msgArray": [row]}
        with patch.object(update_stocks, "datetime", Frozen),              patch.object(update_stocks.requests, "get", return_value=response):
            update_stocks.overlay_intraday_mis_quotes(taiex, [], {})
        return taiex

    def test_daily_update_syncs_new_day_and_official_index_volume(self):
        t = self.run_overlay(self.initial(), {
            "c": "t00", "d": "20261230", "t": "09:09:00", "z": "39075.91",
            "y": "38774.44", "o": "38718.55", "h": "39122.56",
            "l": "38373.31", "m": "6969932",
        })
        bar = t["candles"][-1]
        self.assertEqual(bar["time"], "2026-12-30")
        self.assertEqual((t["high"], t["low"], t["volume"]), (39122.56, 38373.31, 6969932))
        self.assertEqual((bar["high"], bar["low"], bar["volume"]), (39122.56, 38373.31, 6969932))

    def test_new_day_without_volume_does_not_copy_previous_day(self):
        t = self.run_overlay(self.initial(), {
            "c": "t00", "d": "20261230", "t": "09:09:00", "z": "38800",
            "y": "38774.44", "o": "38718.55", "h": "38810", "l": "38700",
        })
        self.assertEqual(t["candles"][-1]["volume"], 0)
        self.assertEqual(t["volume"], 0)

    def test_partial_same_day_update_preserves_range_and_volume(self):
        t = self.initial()
        t["candles"].append({
            "time": "2026-12-30", "open": 38718.55, "high": 39122.56,
            "low": 38373.31, "close": 39000, "volume": 2500000,
        })
        t = self.run_overlay(t, {
            "c": "t00", "d": "20261230", "t": "09:09:00", "z": "39075.91",
            "y": "38774.44", "o": "38718.55", "h": "39100", "l": "38496.8",
        })
        self.assertEqual((t["high"], t["low"], t["volume"]), (39122.56, 38373.31, 2500000))

    def test_missing_download_volume_restored_only_from_same_day(self):
        previous = self.initial()
        current = copy.deepcopy(previous)
        current["candles"][-1]["volume"] = 0
        current["candles"].append({
            "time": "2026-12-30", "open": 38718.55, "high": 39122.56,
            "low": 38373.31, "close": 39075.91, "volume": 0,
        })
        current["price"] = 39075.91
        current["high"] = 38718.55
        result = update_stocks.sync_taiex_summary(
            update_stocks.retain_taiex_same_day_data(current, previous))
        self.assertEqual(result["candles"][0]["volume"], 2783500)
        self.assertEqual(result["volume"], 0)
        self.assertEqual(result["high"], 39122.56)


if __name__ == "__main__":
    unittest.main()
