import unittest
from datetime import date

from scripts.chip_sources import (
    fill_inst_from_cache,
    fill_margin_from_cache,
    merge_inst_maps,
    parse_t86_payload,
    parse_tpex_daily_quotes,
    parse_tpex_inst_payload,
    parse_twse_mi_index,
    parse_twse_stock_day_csv,
    preserve_cached_data_dates,
    quote_rows_date,
    resolve_inst_flow_date,
    twse_quotes_need_refresh,
)


T86_FIELDS = [
    "證券代號", "證券名稱", "外陸資買進股數(不含外資自營商)", "外陸資賣出股數(不含外資自營商)",
    "外陸資買賣超股數(不含外資自營商)", "外資自營商買進股數", "外資自營商賣出股數", "外資自營商買賣超股數",
    "投信買進股數", "投信賣出股數", "投信買賣超股數", "自營商買賣超股數", "自營商買進股數(自行買賣)",
    "自營商賣出股數(自行買賣)", "自營商買賣超股數(自行買賣)", "自營商買進股數(避險)", "自營商賣出股數(避險)",
    "自營商買賣超股數(避險)", "三大法人買賣超股數",
]


def t86_row(code, foreign, dealer_foreign, trust, dealer, total):
    row = ["0"] * 19
    row[0] = code
    row[4] = str(foreign)
    row[7] = str(dealer_foreign)
    row[10] = str(trust)
    row[11] = str(dealer)
    row[18] = str(total)
    return row


class ChipSourcesTest(unittest.TestCase):
    def test_parse_t86_uses_report_date_and_lot_units(self):
        payload = {
            "stat": "OK",
            "date": "20261222",
            "fields": T86_FIELDS,
            "data": [t86_row("2330", -4_000_000, -1_481_602, 0, 0, -5_481_602)]
            + [t86_row(f"{1000+i}", 1000, 0, 0, 0, 1000) for i in range(520)],
        }
        inst_map, stamp = parse_t86_payload(payload)
        self.assertEqual(stamp, date(2026, 12, 22))
        self.assertEqual(inst_map["2330"]["instNetLots"], -5482)
        self.assertEqual(inst_map["2330"]["foreignNetLots"], -5482)

    def test_parse_t86_rejects_not_ready_and_short_tables(self):
        self.assertEqual(parse_t86_payload({"stat": "很抱歉，沒有符合條件的資料!", "data": []})[0], {})
        short = {"stat": "OK", "date": "20261222", "fields": T86_FIELDS, "data": [t86_row("2330", 1, 0, 0, 0, 1)]}
        self.assertEqual(parse_t86_payload(short)[0], {})

    def test_tpex_and_twse_maps_merge_independently(self):
        tpex_rows = [{
            "Date": "1151222",
            "SecuritiesCompanyCode": f"{5000+i}",
            "Foreign Investors include Mainland Area Investors (Foreign Dealers excluded)-Difference": "2000",
            "SecuritiesInvestmentTrustCompanies-Difference": "1000",
            "Dealers-Difference": "0",
            "TotalDifference": "3000",
        } for i in range(320)]
        tpex_rows[0]["SecuritiesCompanyCode"] = "6488"
        tpex_map, stamp = parse_tpex_inst_payload(tpex_rows)
        self.assertEqual(stamp, date(2026, 12, 22))
        twse_map = {"2330": {"instNetLots": -5482, "foreignNetLots": -5482, "trustNetLots": 0, "dealerNetLots": 0}}
        merged = merge_inst_maps(twse_map, tpex_map)
        self.assertEqual(merged["2330"]["instNetLots"], -5482)
        self.assertEqual(merged["6488"]["instNetLots"], 3)

        cached = {}
        prev = {
            "2330": {"exchange": "上市", "instNetLots": 8944, "foreignNetLots": 1, "trustNetLots": 2},
            "6488": {"exchange": "上櫃", "instNetLots": 10, "foreignNetLots": 3, "trustNetLots": 4},
        }
        filled = fill_inst_from_cache(cached, prev, "上市")
        self.assertEqual(filled, 1)
        self.assertEqual(cached["2330"]["instNetLots"], 8944)
        self.assertNotIn("6488", cached)

        margin = {"2330": {"marginDiff": -551, "shortDiff": 0}}
        filled_m = fill_margin_from_cache(
            margin,
            {
                "2330": {"exchange": "上市", "marginDiff": 1, "shortDiff": 0},
                "6488": {"exchange": "上櫃", "marginDiff": 88, "shortDiff": -2},
            },
            "上櫃",
        )
        self.assertEqual(filled_m, 1)
        self.assertEqual(margin["2330"]["marginDiff"], -551)
        self.assertEqual(margin["6488"]["marginDiff"], 88)

    def test_cached_inst_flow_keeps_previous_success_date(self):
        prev = {
            "instFlow": {"ok": True, "usedCache": False, "dataDate": "2026-12-21"},
            "twseQuotes": {"sourceTradeDate": "2026-12-21", "dataDate": "2026-12-22"},
            "tpexQuotes": {"sourceTradeDate": "2026-12-22", "dataDate": "2026-12-22"},
        }
        self.assertEqual(
            resolve_inst_flow_date(False, False, None, None, True, prev),
            "2026-12-21",
        )

    def test_cached_inst_flow_does_not_keep_overlay_inflated_date(self):
        prev = {
            "instFlow": {"ok": False, "usedCache": True, "dataDate": "2026-12-22"},
            "twseQuotes": {"sourceTradeDate": "2026-12-21", "dataDate": "2026-12-22"},
            "tpexQuotes": {"sourceTradeDate": "2026-12-22", "dataDate": "2026-12-22"},
        }
        self.assertEqual(
            resolve_inst_flow_date(False, False, None, None, True, prev),
            "2026-12-21",
        )

    def test_fresh_inst_flow_uses_official_report_date_not_quote_overlay(self):
        self.assertEqual(
            resolve_inst_flow_date(True, True, "2026-12-22", "2026-12-22", False, {}),
            "2026-12-22",
        )
        self.assertEqual(
            resolve_inst_flow_date(True, True, "2026-12-21", "2026-12-22", False, {}),
            "2026-12-21",
        )

    def test_preserve_cached_quote_dates(self):
        sources = {
            "twseQuotes": {"usedCache": True, "dataDate": "2026-12-22", "sourceTradeDate": "2026-12-22"},
            "tdccDispersion": {"usedCache": True, "dataDate": "2026-12-22"},
            "instFlow": {"usedCache": True, "dataDate": "2026-12-21"},
        }
        prev = {
            "twseQuotes": {"dataDate": "2026-12-21", "sourceTradeDate": "2026-12-21"},
            "tdccDispersion": {"dataDate": "2026-12-18"},
            "instFlow": {"dataDate": "2026-12-22"},
        }
        preserve_cached_data_dates(sources, prev)
        self.assertEqual(sources["twseQuotes"]["dataDate"], "2026-12-21")
        self.assertEqual(sources["twseQuotes"]["sourceTradeDate"], "2026-12-21")
        self.assertEqual(sources["tdccDispersion"]["dataDate"], "2026-12-18")
        self.assertEqual(sources["instFlow"]["dataDate"], "2026-12-21")

    def test_stale_openapi_quotes_need_refresh_after_close(self):
        rows = [{"Date": "1151221", "Code": f"{1000+i}"} for i in range(600)]
        self.assertTrue(twse_quotes_need_refresh(rows, date(2026, 12, 22), 17))
        self.assertFalse(twse_quotes_need_refresh(rows, date(2026, 12, 22), 10))
        fresh = [{"Date": "1151222", "Code": f"{1000+i}"} for i in range(600)]
        self.assertFalse(twse_quotes_need_refresh(fresh, date(2026, 12, 22), 17))
        self.assertEqual(quote_rows_date(fresh), date(2026, 12, 22))

    def test_csv_and_mi_index_quote_parsers(self):
        csv_text = (
            "日期,證券代號,證券名稱,成交股數,成交金額,開盤價,最高價,最低價,收盤價,漲跌價差,成交筆數\n"
            '"1151222","2330","台積電","1000","2000","10","11","9","10.5","-0.5","3"\n'
        )
        rows = parse_twse_stock_day_csv(csv_text)
        self.assertEqual(rows[0]["Code"], "2330")
        self.assertEqual(rows[0]["Date"], "1151222")
        self.assertEqual(rows[0]["Change"], "-0.5")

        payload = {
            "stat": "OK",
            "date": "20261222",
            "tables": [{
                "fields": ["證券代號", "證券名稱", "成交股數", "成交金額", "開盤價", "最高價", "最低價", "收盤價", "漲跌(+/-)", "漲跌價差"],
                "data": [["0050", "元大台灣50", "98,901,290", "9,047,774,599", "91.95", "92.75", "90.35", "90.45", "<p style= color:green>-</p>", "2.70"]],
            }],
        }
        mi_rows = parse_twse_mi_index(payload)
        self.assertEqual(mi_rows[0]["Date"], "1151222")
        self.assertEqual(float(mi_rows[0]["Change"]), -2.7)

    def test_tpex_daily_quotes_parser(self):
        payload = {
            "stat": "ok",
            "date": "20261222",
            "tables": [{
                "date": "115/12/22",
                "fields": ["代號", "名稱", "收盤", "漲跌", "開盤", "最高", "最低", "成交股數", "成交金額(元)"],
                "data": [["6488", "環球晶", "550.00", "-19.00 ", "583.00", "583.00", "544.00", "10,825,229", "6,113,998,356"]],
            }],
        }
        rows = parse_tpex_daily_quotes(payload)
        self.assertEqual(rows[0]["Date"], "1151222")
        self.assertEqual(rows[0]["SecuritiesCompanyCode"], "6488")
        self.assertEqual(rows[0]["Close"], "550.00")
        self.assertEqual(rows[0]["Change"], "-19.00")


if __name__ == "__main__":
    unittest.main()
