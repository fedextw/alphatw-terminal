import os
import sys
import unittest
from datetime import datetime
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts"))
import update_stocks as u
from chip_sources import tpex_daily_quotes_status, twse_mi_index_status


def tpex_openapi(day, n=1200):
    return [
        {
            "Date": day,
            "SecuritiesCompanyCode": f"{6000 + i}",
            "CompanyName": "x",
            "Close": "10",
            "Open": "10",
            "High": "10",
            "Low": "10",
            "Change": "0",
            "TradingShares": "1000",
            "TransactionAmount": "10000",
        }
        for i in range(n)
    ]


def tpex_daily(day, n=1200):
    if n == 0:
        return {"stat": "ok", "date": day, "tables": [{"fields": [], "data": []}]}
    roc = f"{int(day[:4]) - 1911}{day[4:]}"
    return {
        "stat": "ok",
        "date": day,
        "tables": [{
            "date": roc,
            "fields": ["代號", "名稱", "收盤", "漲跌", "開盤", "最高", "最低", "成交股數", "成交金額(元)"],
            "data": [["6488", "環球晶", "10", "0", "10", "10", "10", "1000", "10000"]] * n,
        }],
    }


def twse_openapi(day, n=600):
    return [{"Date": day, "Code": f"{1000 + i}", "ClosingPrice": "10"} for i in range(n)]


def twse_mi(day, n=600):
    return {
        "stat": "OK",
        "date": day,
        "tables": [{
            "fields": ["證券代號", "證券名稱", "成交股數", "成交金額", "開盤價", "最高價", "最低價", "收盤價", "漲跌(+/-)", "漲跌價差"],
            "data": [["2330", "台積電", "1000", "2000", "10", "11", "9", "10.5", "+", "0.5"]] * n,
        }],
    }


class QuoteFetchTest(unittest.TestCase):
    def run_tpex(self, when, responses):
        calls = []

        class FakeDT(datetime):
            @classmethod
            def now(cls, tz=None):
                return when.replace(tzinfo=tz) if when.tzinfo is None else when.astimezone(tz)

        def fake_json(session, url, label, timeout=None, retries=None):
            calls.append(url)
            for key, val in responses.items():
                if key in url:
                    return val() if callable(val) else val
            return None

        with mock.patch.object(u, "fetch_json_payload", fake_json), mock.patch.object(u, "datetime", FakeDT):
            rows = u.fetch_tpex_daily_quotes(None)
        return rows, calls

    def run_twse(self, when, json_responses, csv_text=""):
        calls = []

        class FakeDT(datetime):
            @classmethod
            def now(cls, tz=None):
                return when.replace(tzinfo=tz) if when.tzinfo is None else when.astimezone(tz)

        def fake_json(session, url, label, timeout=None, retries=None):
            calls.append(url)
            for key, val in json_responses.items():
                if key in url:
                    return val() if callable(val) else val
            return None

        def fake_raw(session, url, label, timeout=None, retries=None):
            calls.append(url)
            return csv_text

        with mock.patch.object(u, "fetch_json_payload", fake_json), mock.patch.object(u, "fetch_raw_text", fake_raw), mock.patch.object(u, "datetime", FakeDT):
            rows = u.fetch_twse_daily_quotes(None)
        return rows, calls

    def test_after_close_uses_dated_daily_quotes(self):
        rows, calls = self.run_tpex(
            datetime(2026, 12, 28, 18, 0),
            {"dailyQuotes?date=2026/12/28": tpex_daily("20261228")},
        )
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-28")
        self.assertTrue(any("dailyQuotes?date=2026/12/28" in url for url in calls))
        self.assertFalse(any("tpex_mainboard_quotes" in url for url in calls))

    def test_incident_does_not_fall_back_to_1223(self):
        rows, calls = self.run_tpex(
            datetime(2026, 12, 28, 18, 10),
            {
                "dailyQuotes?date=2026/12/25": tpex_daily("20261225", 0),
                "dailyQuotes?date=2026/12/23": tpex_daily("20261223"),
            },
        )
        self.assertEqual(rows, [])
        self.assertFalse(any("dailyQuotes?date=2026/12/23" in url for url in calls))

    def test_holiday_allows_previous_session(self):
        rows, _calls = self.run_tpex(
            datetime(2026, 12, 25, 18, 0),
            {
                "dailyQuotes?date=2026/12/25": tpex_daily("20261225", 0),
                "tpex_mainboard_daily_close_quotes": tpex_openapi("1151224"),
                "dailyQuotes?date=2026/12/24": tpex_daily("20261224"),
            },
        )
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-24")

    def test_weekend_keeps_friday_openapi(self):
        rows, calls = self.run_tpex(
            datetime(2026, 12, 26, 11, 0),
            {"tpex_mainboard_daily_close_quotes": tpex_openapi("1151224")},
        )
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-24")
        self.assertEqual(len(calls), 1)

    def test_preopen_keeps_previous_session(self):
        rows, calls = self.run_tpex(
            datetime(2026, 12, 28, 10, 0),
            {"tpex_mainboard_daily_close_quotes": tpex_openapi("1151224")},
        )
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-24")
        self.assertFalse(any("dailyQuotes" in url for url in calls))

    def test_after_close_before_publication_can_use_previous_session(self):
        rows, _calls = self.run_tpex(
            datetime(2026, 12, 28, 15, 20),
            {
                "dailyQuotes?date=2026/12/28": tpex_daily("20261228", 0),
                "tpex_mainboard_daily_close_quotes": tpex_openapi("1151224"),
                "dailyQuotes?date=2026/12/25": tpex_daily("20261225", 0),
                "dailyQuotes?date=2026/12/24": tpex_daily("20261224"),
            },
        )
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-24")

    def test_openapi_today_used_when_daily_quotes_fail(self):
        rows, calls = self.run_tpex(
            datetime(2026, 12, 28, 18, 0),
            {"tpex_mainboard_daily_close_quotes": tpex_openapi("1151228")},
        )
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-28")
        self.assertTrue(any("daily_close_quotes" in url for url in calls))

    def test_twse_does_not_fall_back_after_failed_newer_day(self):
        rows, calls = self.run_twse(
            datetime(2026, 12, 28, 18, 0),
            {
                "STOCK_DAY_ALL": twse_openapi("1151224"),
                "MI_INDEX?response=json&date=20261225": {"stat": "很抱歉，沒有符合條件的資料!"},
                "MI_INDEX?response=json&date=20261224": twse_mi("20261224"),
            },
        )
        self.assertEqual(rows, [])
        self.assertFalse(any("date=20261224" in url for url in calls))

    def test_twse_holiday_uses_previous_session(self):
        rows, _calls = self.run_twse(
            datetime(2026, 12, 25, 18, 0),
            {
                "STOCK_DAY_ALL": twse_openapi("1151224"),
                "MI_INDEX?response=json&date=20261225": {"stat": "很抱歉，沒有符合條件的資料!"},
                "MI_INDEX?response=json&date=20261224": twse_mi("20261224"),
            },
        )
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-24")


class PayloadStatusTest(unittest.TestCase):
    def test_tpex_failed_download_is_not_a_holiday(self):
        self.assertEqual(tpex_daily_quotes_status(None)[0], "fail")
        self.assertEqual(tpex_daily_quotes_status({"stat": "ok", "date": "20261225", "tables": []})[0], "empty")
        self.assertEqual(tpex_daily_quotes_status(tpex_daily("20261228", 3))[0], "ok")

    def test_twse_holiday_message_is_empty_not_fail(self):
        self.assertEqual(twse_mi_index_status({"stat": "很抱歉，沒有符合條件的資料!"})[0], "empty")
        self.assertEqual(twse_mi_index_status(None)[0], "fail")
        self.assertEqual(twse_mi_index_status(twse_mi("20261228", 3))[0], "ok")


if __name__ == "__main__":
    unittest.main()
class OvernightTwseFallbackTest(unittest.TestCase):
    run_twse = QuoteFetchTest.run_twse

    def test_overnight_old_openapi_uses_exact_official_close(self):
        when = datetime(2026, 12, 29, 4, 18)
        with mock.patch.object(u, "published_twse_close_date", return_value=when.date().replace(day=28)):
            rows, calls = self.run_twse(when, {
                "openapi.twse.com.tw": twse_openapi("1151224"),
                "date=20261228": twse_mi("20261228"),
            })
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-28")
        self.assertTrue(any("date=20261228" in c for c in calls))

    def test_overnight_wrong_fallback_date_is_rejected(self):
        when = datetime(2026, 12, 29, 4, 18)
        with mock.patch.object(u, "published_twse_close_date", return_value=when.date().replace(day=28)):
            rows, _ = self.run_twse(when, {
                "openapi.twse.com.tw": twse_openapi("1151224"),
                "date=20261228": twse_mi("20261223"),
            })
        self.assertEqual(u.quote_rows_date(rows).isoformat(), "2026-12-24")

    def test_published_date_skips_holiday(self):
        from datetime import date
        with mock.patch.object(u.os.path, "exists", return_value=True):
            import io
            real_open = open
            def fake_open(file, *args, **kwargs):
                if str(file) == "data/market_summary.json":
                    return io.StringIO('{"dataHealth":{"tradeDate":"2026-12-24"}}')
                return real_open(file, *args, **kwargs)
            with mock.patch("builtins.open", side_effect=fake_open):
                self.assertEqual(u.published_twse_close_date(date(2026, 12, 28)).isoformat(), "2026-12-24")
