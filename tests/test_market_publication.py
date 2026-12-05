import unittest
from datetime import date
from scripts.market_publication import check_market_publication, market_trade_date

class MarketPublicationTest(unittest.TestCase):
    def test_late_job_cannot_replace_newer_data(self):
        previous = {"dataHealth": {"tradeDate": "2026-12-04"}, "tradeDateRoc": "1151204"}
        with self.assertRaisesRegex(ValueError, "candidate=2026-12-03 previous=2026-12-04"):
            check_market_publication("1151203", previous, date(2026,12,5))
        check_market_publication("1151204", previous, date(2026,12,5))
        check_market_publication("2026-12-07", previous, date(2026,12,7))

    def test_future_missing_and_invalid_first_run(self):
        for invalid in ("", "1151301", "1151207"):
            with self.assertRaises(ValueError):
                check_market_publication(invalid, {}, date(2026,12,5))
        self.assertEqual(market_trade_date("115/12/04"), date(2026,12,4))
