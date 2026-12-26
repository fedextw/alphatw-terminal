from copy import deepcopy
from datetime import datetime, timedelta
from pathlib import Path
import importlib.util
import json
import unittest

spec = importlib.util.spec_from_file_location("pick_journal", Path(__file__).resolve().parents[1] / "scripts/pick_journal.py")
journal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(journal)


def time(iso):
    return datetime.fromisoformat(iso).replace(tzinfo=journal.TAIPEI)


def make_snapshot(trade="2026-12-02", name="示例甲", exchange="上市"):
    health = {"tradeDate": trade, "sources": {
        k: {"ok": True, "usedCache": False} for k in ("twseQuotes", "tpexQuotes")}}
    return json.dumps({"updatedAt": f"{trade} 15:10:00 (台灣時間)", "dataHealth": health,
                       "picks": {"alphaBuy": [{"code": "2330", "name": name,
                                              "market": "上市", "exchange": exchange,
                                              "totalScore": 90, "tags": ["訊號甲", "訊號乙"],
                                              "riskFlags": ["模擬標示"]}]}}, ensure_ascii=False).encode()


def new_journal():
    return {"cohorts": []}


class CaptureRegressionTests(unittest.TestCase):
    def test_late_job_records_previous_weekday_miss_and_does_not_capture(self):
        state = new_journal()
        run = time("2026-12-05T00:15:50").replace(tzinfo=journal.TAIPEI)
        self.assertFalse(journal.capture(state, make_snapshot("2026-12-03"), run))
        self.assertFalse(journal.record_capture_status(state, run, "2026-12-03", False))
        self.assertEqual(state["captureStatus"]["expectedTradeDate"], "2026-12-04")
        self.assertEqual(state["captureStatus"]["status"], "missed")
        self.assertFalse(state["cohorts"])

    def test_holiday_and_following_weekend_keep_previous_session_not_missed(self):
        self.assertIn("2026-12-25", journal.market_holidays())
        self.assertFalse(journal.is_trading_day(time("2026-12-25T12:00:00").date()))
        self.assertEqual(journal.expected_close_day(time("2026-12-25T18:00:00")).isoformat(), "2026-12-24")
        self.assertEqual(journal.expected_close_day(time("2026-12-26T13:42:01")).isoformat(), "2026-12-24")
        state = new_journal()
        self.assertTrue(journal.capture(state, make_snapshot("2026-12-24"), time("2026-12-24T15:40:00")))
        holiday = time("2026-12-25T18:10:00")
        self.assertFalse(journal.capture(state, make_snapshot("2026-12-24"), holiday))
        self.assertTrue(journal.record_capture_status(state, holiday, "2026-12-24", False))
        self.assertEqual(state["captureStatus"]["expectedTradeDate"], "2026-12-24")
        self.assertEqual(state["captureStatus"]["status"], "already-captured")
        saturday = time("2026-12-26T13:42:01")
        self.assertTrue(journal.record_capture_status(state, saturday, "2026-12-24", False))
        self.assertEqual(state["captureStatus"]["expectedTradeDate"], "2026-12-24")
        self.assertEqual(state["captureStatus"]["status"], "already-captured")
        self.assertEqual(len(state["cohorts"]), 1)

    def test_does_not_archive_a_stale_intraday_snapshot(self):
        raw = json.loads(make_snapshot("2026-12-04"))
        raw["updatedAt"] = "2026-12-04 12:12:00 (台灣時間)"
        self.assertFalse(journal.capture(new_journal(), json.dumps(raw).encode(), time("2026-12-04T18:00:00")))

    def test_morning_backfill_archives_previous_close_once(self):
        raw = json.loads(make_snapshot("2026-12-04"))
        raw["updatedAt"] = "2026-12-05 08:03:00 (台灣時間)"
        for key in ("twseQuotes", "tpexQuotes"):
            raw["dataHealth"]["sources"][key]["sourceTradeDate"] = "2026-12-04"
        raw["picks"]["alphaBuy"][0]["screenPassed"] = ["excludeLandmines", "noChase"]
        raw["picks"]["alphaBuy"][0]["screenTags"] = []
        state = new_journal()
        encoded = json.dumps(raw).encode()
        self.assertTrue(journal.capture(state, encoded, time("2026-12-05T08:03:00")))
        cohort = state["cohorts"][0]
        self.assertEqual(cohort["publishedDate"], "2026-12-04")
        self.assertEqual(cohort["sourceTradeDate"], "2026-12-04")
        self.assertEqual(cohort["captureMode"], "post-close-backfill")
        self.assertEqual(row(state)["filtersPassed"], ["excludeLandmines", "noChase"])
        self.assertFalse(journal.capture(state, encoded, time("2026-12-05T08:10:00")))
        self.assertEqual(len(state["cohorts"]), 1)
        self.assertTrue(journal.record_capture_status(state, time("2026-12-05T08:10:00"), "2026-12-04", False))
        self.assertEqual(state["captureStatus"]["status"], "already-captured")

    def test_overlay_ahead_of_official_close_is_not_archived(self):
        raw = json.loads(make_snapshot("2026-12-09"))
        raw["dataHealth"]["intradaySyncedCount"] = 2299
        raw["dataHealth"]["sources"]["twseQuotes"]["sourceTradeDate"] = "2026-12-08"
        raw["dataHealth"]["sources"]["tpexQuotes"]["sourceTradeDate"] = "2026-12-09"
        self.assertFalse(journal.capture(new_journal(), json.dumps(raw).encode(), time("2026-12-09T18:36:00")))

    def test_close_board_archives_even_if_later_overlay_moves_the_headline(self):
        raw = json.loads(make_snapshot("2026-12-09"))
        raw["dataHealth"]["intradaySyncedCount"] = 2200
        raw["dataHealth"]["tradeDate"] = "2026-12-09"
        for key in ("twseQuotes", "tpexQuotes"):
            raw["dataHealth"]["sources"][key]["sourceTradeDate"] = "2026-12-09"
        raw["closeBoard"] = {
            "tradeDate": "2026-12-09",
            "intradaySyncedCount": 0,
            "picks": raw["picks"],
            "smartMoneyPicks": [],
            "ignitionPicks": [],
        }
        state = new_journal()
        self.assertTrue(journal.capture(state, json.dumps(raw).encode(), time("2026-12-09T18:40:00")))
        self.assertEqual(state["cohorts"][0]["captureMode"], "post-close")
        self.assertEqual(state["cohorts"][0]["sourceTradeDate"], "2026-12-09")

    def test_late_same_day_backup_keeps_original_and_marks_mixed(self):
        raw = json.loads(make_snapshot("2026-12-04"))
        raw["dataHealth"]["intradaySyncedCount"] = 2313
        now = time("2026-12-04T21:42:00")
        state = new_journal()
        encoded = json.dumps(raw).encode()
        self.assertTrue(journal.capture(state, encoded, now))
        self.assertEqual(state["cohorts"][0]["captureMode"], "post-close-mixed")
        self.assertFalse(journal.capture(state, encoded, now + timedelta(minutes=1)))
        self.assertTrue(journal.record_capture_status(state, time("2026-12-05T00:16:00"), "2026-12-03", False))
        self.assertEqual(state["captureStatus"]["status"], "already-captured")
        self.assertEqual(len(state["cohorts"]), 1)


class Reports:
    def __init__(self, valid=True):
        # Closed exchange days (weekends and one artificial holiday) are intentionally not in the calendar.
        self.days = ["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-11",
                     "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17",
                     "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23",
                     "2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30",
                     "2026-12-31", "2027-01-04", "2027-01-05", "2027-01-06"]
        self.valid = valid
        self.market_calls = []
        self.entry = {"2330": {"open": 100}}
        self.exit5 = {"2330": {"close": 112}}
        self.exit20 = {"2330": {"close": 99}}
        self.skip_month = None

    def index(self, month):
        if self.skip_month == month:
            return None
        return {d: {"open": 25000, "close": 26000} for d in self.days if d.startswith(month)}

    def market(self, exchange, day):
        self.market_calls.append((exchange, day))
        if not self.valid or exchange != "TWSE":
            return None
        return {self.days[0]: self.entry, self.days[4]: self.exit5, self.days[19]: self.exit20}.get(day)


def seed(target, exchange="上市"):
    return journal.capture(target, make_snapshot(exchange=exchange), time("2026-12-03T11:00:00"),
                           "a" * 40, allow_seed=True)


def row(target):
    return target["cohorts"][0]["groups"]["alphaBuy"][0]


class JournalTest(unittest.TestCase):
    def test_observed_seed_uses_publication_not_old_trade_date(self):
        state = new_journal()
        self.assertTrue(seed(state))
        record = state["cohorts"][0]
        self.assertEqual(record["publishedDate"], "2026-12-03")
        self.assertEqual(record["sourceTradeDate"], "2026-12-02")
        self.assertEqual(len(record["snapshotSha256"]), 64)
        self.assertEqual(row(state)["reasons"], ["訊號甲", "訊號乙"])

    def test_normal_capture_refuses_stale_or_preclose_and_never_rewrites(self):
        state = new_journal()
        self.assertFalse(journal.capture(state, make_snapshot(), time("2026-12-03T16:30:00")))
        self.assertFalse(journal.capture(state, make_snapshot("2026-12-03"), time("2026-12-03T14:59:00")))
        self.assertTrue(journal.capture(state, make_snapshot("2026-12-03"), time("2026-12-03T15:40:00")))
        saved = deepcopy(state)
        self.assertFalse(journal.capture(state, make_snapshot("2026-12-03", name="修訂名"), time("2026-12-03T16:50:00")))
        self.assertEqual(saved, state)

    def test_pending_to_realized_on_exact_sessions_including_holiday_and_month_boundary(self):
        state, provider = new_journal(), Reports()
        seed(state)
        original = deepcopy(row(state))
        self.assertTrue(journal.evaluate(state, time("2026-12-14T14:30:00"), provider))
        x = row(state)["outcomes"]
        self.assertEqual(x["d5"]["status"], "pending")
        self.assertEqual(x["d5"]["entryDate"], "2026-12-07")
        self.assertTrue(journal.evaluate(state, time("2026-12-14T15:30:00"), provider))
        x = row(state)["outcomes"]
        self.assertEqual(x["d5"]["status"], "realized")
        self.assertEqual(x["d5"]["exitDate"], "2026-12-14")
        self.assertEqual(x["d20"]["status"], "pending")
        self.assertEqual(x["d5"]["grossReturnPct"], 12)
        self.assertLess(x["d5"]["netReturnPct"], 12)
        self.assertEqual(x["d5"]["benchmarkGrossReturnPct"], 4)
        old_five = deepcopy(x["d5"])
        provider.entry = {"2330": {"open": 999}}
        self.assertTrue(journal.evaluate(state, time("2027-01-06T15:30:00"), provider))
        self.assertEqual(x["d5"], old_five)
        self.assertEqual(x["d20"]["exitDate"], "2027-01-06")
        self.assertEqual(x["d20"]["entryPrice"], 100)
        self.assertEqual(x["d20"]["status"], "realized")
        self.assertEqual({k: v for k, v in row(state).items() if k != "outcomes"},
                         {k: v for k, v in original.items() if k != "outcomes"})

    def test_missing_feed_transient_pending_and_verified_no_trade_unavailable(self):
        state, provider = new_journal(), Reports(valid=False)
        seed(state)
        journal.evaluate(state, time("2026-12-14T15:30:00"), provider)
        self.assertEqual(row(state)["outcomes"]["d5"]["status"], "pending")
        provider.valid = True
        provider.entry = {"2330": {"open": None}}
        journal.evaluate(state, time("2026-12-14T15:30:00"), provider)
        self.assertEqual(row(state)["outcomes"]["d5"]["status"], "unavailable")
        self.assertNotIn("grossReturnPct", row(state)["outcomes"]["d5"])

    def test_cannot_count_across_missing_month_calendar(self):
        state, provider = new_journal(), Reports()
        seed(state)
        provider.skip_month = "2026-12"
        self.assertFalse(journal.evaluate(state, time("2027-01-06T15:30:00"), provider))
        self.assertEqual(provider.market_calls, [])

    def test_verified_entry_survives_provider_failure_and_no_valid_close(self):
        state, provider = new_journal(), Reports()
        seed(state)
        journal.evaluate(state, time("2026-12-07T15:30:00"), provider)
        provider.valid = False
        journal.evaluate(state, time("2026-12-14T15:30:00"), provider)
        self.assertEqual(row(state)["outcomes"]["d5"]["entryPrice"], 100)
        self.assertEqual(row(state)["outcomes"]["d5"]["status"], "pending")
        provider.valid = True
        provider.exit5 = {"2330": {"close": None}}
        journal.evaluate(state, time("2026-12-14T15:30:00"), provider)
        self.assertEqual(row(state)["outcomes"]["d5"]["status"], "unavailable")

    def test_adapters_require_date_and_complete_table(self):
        base = {"date": "20261202", "stat": "OK", "tables": [{
            "fields": ["證券代號", "開盤價", "收盤價", "成交股數"],
            "data": [["2330", "2,000", "2,005", "1,000"], ["2331", "--", "--", "0"]]}]}
        actual = journal.parse_market(base, "TWSE", "2026-12-02", minimum_rows=2)
        self.assertEqual(actual["2330"]["open"], 2000)
        self.assertIsNone(actual["2331"]["close"])
        self.assertIsNone(journal.parse_market(base, "TWSE", "2026-12-03", minimum_rows=2))
        self.assertIsNone(journal.parse_market(base, "TWSE", "2026-12-02", minimum_rows=3))
        tpex = {"date": "115/12/02", "stat": "ok", "tables": [{
            "fields": ["代號", "開盤", "收盤", "成交股數"],
            "data": [["8069", "50", "48", "1,000"]]}]}
        self.assertEqual(journal.parse_market(tpex, "TPEx", "2026-12-02", 1)["8069"]["close"], 48)
        index = {"date": "20261201", "stat": "OK", "fields": ["日期", "開盤指數", "收盤指數"],
                 "data": [["115/12/02", "25,000", "26,000"]]}
        self.assertEqual(journal.parse_index(index, "2026-12")["2026-12-02"]["close"], 26000)
        self.assertIsNone(journal.parse_index(index, "2026-11"))



class ScreenGroupTests(unittest.TestCase):
    """R2_1213：潛力股／優質好股兩份名單也要歸檔；名單價格日跟歸檔交易日對不上就不收。"""
    def snap(self, price_date):
        raw = json.loads(make_snapshot("2026-12-04"))
        raw["updatedAt"] = "2026-12-05 08:03:00 (台灣時間)"
        for key in ("twseQuotes", "tpexQuotes"):
            raw["dataHealth"]["sources"][key]["sourceTradeDate"] = "2026-12-04"
        one = {"code": "1210", "name": "大成", "market": "上市", "exchange": "上市", "totalScore": 88.5,
               "tags": ["低估價值"], "riskFlags": [], "screenPassed": ["excludeLandmines", "instStreak"], "screenTags": []}
        raw["screen"] = {"latestPriceDate": price_date, "potential": [one], "quality": [dict(one, code="2006", name="東和鋼鐵")]}
        return json.dumps(raw).encode()

    def test_screen_lists_are_frozen_when_dates_match(self):
        state = new_journal()
        self.assertTrue(journal.capture(state, self.snap("2026-12-04"), time("2026-12-05T08:03:00")))
        groups = state["cohorts"][0]["groups"]
        self.assertEqual([r["code"] for r in groups["potentialScreen"]], ["1210"])
        self.assertEqual([r["code"] for r in groups["qualityScreen"]], ["2006"])
        self.assertEqual(groups["potentialScreen"][0]["outcomes"]["d5"]["status"], "pending")

    def test_screen_lists_are_skipped_when_price_date_differs(self):
        state = new_journal()
        self.assertTrue(journal.capture(state, self.snap("2026-12-03"), time("2026-12-05T08:03:00")))
        groups = state["cohorts"][0]["groups"]
        self.assertEqual(groups["potentialScreen"], [])
        self.assertEqual(groups["qualityScreen"], [])

if __name__ == "__main__":
    unittest.main()
