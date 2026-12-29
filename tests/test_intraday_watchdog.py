import datetime as dt
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import intraday_watchdog as w


class WatchdogTest(unittest.TestCase):
    def run_watchdog(self, time, stale_attempts=0):
        now = dt.datetime.fromisoformat(time + "+08:00")
        calls = []
        attempts = {"n": 0}

        def fetch(path):
            calls.append(path)
            if path == "/api/intraday-tick":
                attempts["n"] += 1
                return {"ok": True}
            stale = attempts["n"] <= stale_attempts
            day = "2026-12-28" if stale else "2026-12-29"
            stamp = "2026-12-29 09:04:00 (台灣時間)" if stale else now.strftime("%Y-%m-%d %H:%M (台灣時間)")
            if path.endswith("summary"):
                return {"dataHealth": {
                    "status": "healthy", "tradeDate": day,
                    "fullMarketUpdatedAt": stamp, "intradayStatus": "fresh",
                    "intradaySyncedCount": 2324,
                }}
            return {"pricedAt": stamp, "holdings": [{"code": "2330"}]}

        result = w.run(now_fn=lambda: now, fetch=fetch, sleep=lambda _: None)
        return result, calls

    def test_retries_until_prices_are_current(self):
        result, calls = self.run_watchdog("2026-12-29T09:21:00", stale_attempts=1)
        self.assertEqual(result, 0)
        self.assertEqual(calls.count("/api/intraday-tick"), 2)

    def test_reports_failure_when_all_attempts_remain_stale(self):
        result, calls = self.run_watchdog("2026-12-29T09:21:00", stale_attempts=3)
        self.assertEqual(result, 1)
        self.assertEqual(calls.count("/api/intraday-tick"), 3)

    def test_skips_preopen_weekend_and_holiday(self):
        for time in ("2026-12-29T08:59:00", "2026-12-26T10:00:00", "2027-01-01T10:00:00"):
            result, calls = self.run_watchdog(time)
            self.assertEqual(result, 0)
            self.assertEqual(calls, [])
