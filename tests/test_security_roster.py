from datetime import datetime
from unittest import TestCase
from scripts import security_roster as r

class SecurityRosterTests(TestCase):
    def test_listing_registry_includes_tdr_without_implied_quote(self):
        item = {"出表日期": "1151204", "公司代號": "910322", "公司簡稱": "樣本"}
        row, as_of = r.parse_company(item, "上市")
        self.assertEqual((row["code"], as_of), ("910322", "2026-12-04"))
        self.assertNotIn("price", row)

    def test_emerging_missing_trade_is_not_marked_as_suspend_or_zero_price(self):
        item = {"Date": "1151204", "SecuritiesCompanyCode": "1260", "LatestPrice": "29.45",
                "PreviousAveragePrice": "30", "Time": "163005", "TransactionVolume": "0",
                "SuspendTime": "000000"}
        row, as_of = r.parse_emerging(item)
        self.assertEqual((row["latestPrice"], row["status"], as_of), (None, "missing_price", "2026-12-04"))
        self.assertNotIn("lastTradeAt", row)
        item["TransactionVolume"] = "1,256"
        self.assertEqual(r.parse_emerging(item)[0]["volumeShares"], 1256)

    def test_preserves_last_good_on_regression_duplicates_and_provider_error(self):
        item = {"Date": "1151203", "SecuritiesCompanyCode": "1260", "CompanyName": "樣本"}
        checked = datetime.fromisoformat("2026-12-05T15:00:00+08:00")
        prior = {"asOf": "2026-12-04", "rows": [{"code":"1260"}]}
        for data in ([item], [item,item], {}):
            report = r.load_report("roster","test",1,lambda row:r.parse_company(row,"興櫃"),prior,checked,lambda _:data)
            self.assertEqual((report["status"],report["asOf"],report["rows"]), ("cache","2026-12-04",prior["rows"]))
