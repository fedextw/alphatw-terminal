const test = require("node:test");
const assert = require("node:assert/strict");
const {
  yahooSymbol,
  parseSparkQuote,
  applyQuotesToAllStocks,
  applyQuotesToSummary,
  overlayIsNewer,
  pickFullMarketStamp,
} = require("../api/_lib/full-market-overlay");

test("上市走上櫃代號會帶對 Yahoo 後綴", () => {
  assert.equal(yahooSymbol({ code: "2330", exchange: "上市" }), "2330.TW");
  assert.equal(yahooSymbol({ code: "6488", market: "上櫃" }), "6488.TWO");
});

test("Yahoo spark 報價會轉成盤中 overlay 欄位", () => {
  const quote = parseSparkQuote("2330.TW", {
    fulldayPrice: 2115,
    previousClose: 2065,
    fulldayChange: 50,
    fulldayChangePercent: 2.421,
    timestamp: [1798078811],
  });
  assert.equal(quote.code, "2330");
  assert.equal(quote.price, 2115);
  assert.equal(quote.change, 50);
  assert.equal(quote.date, "20261224");
  assert.match(quote.time, /^\d{2}:\d{2}:\d{2}$/);
});

test("全市場 overlay 只改價格，不改代號與分數", () => {
  const all = {
    updatedAt: "2026-12-24 09:41:18 (台灣時間)",
    dataHealth: { tradeDate: "2026-12-24" },
    stocks: [{ code: "2330", name: "台積電", price: 2100, change: 35, changePct: 1.69, totalScore: 90 }],
  };
  const next = applyQuotesToAllStocks(all, { 2330: { price: 2115, change: 50, changePct: 2.42 } }, "2026-12-24 10:40 (台灣時間)");
  assert.equal(next.stocks[0].price, 2115);
  assert.equal(next.stocks[0].totalScore, 90);
  assert.equal(next.stocks[0].name, "台積電");
  assert.equal(all.stocks[0].price, 2100);
  assert.equal(next.updatedAt, "2026-12-24 10:40 (台灣時間)");
  assert.equal(next.dataHealth.fullMarketUpdatedAt, "2026-12-24 10:40 (台灣時間)");
});

test("首頁潛力股與優質好股會套上同一層盤中報價", () => {
  const summary = {
    screen: {
      potential: [{ code: "2609", price: 60.4, totalScore: 85.2 }],
      quality: [{ code: "2609", price: 60.4, totalScore: 85.2 }],
    },
    picks: { alphaBuy: [{ code: "2330", price: 2100 }] },
  };
  const next = applyQuotesToSummary(summary, {
    2609: { price: 61.2, change: 1.1, changePct: 1.83 },
    2330: { price: 2115, change: 50, changePct: 2.42 },
  }, "2026-12-24 10:40 (台灣時間)");
  assert.equal(next.screen.potential[0].price, 61.2);
  assert.equal(next.screen.quality[0].price, 61.2);
  assert.equal(next.picks.alphaBuy[0].price, 2115);
  assert.equal(next.screen.potential[0].totalScore, 85.2);
});

test("比較全市場時間戳時，較新的 overlay 才覆蓋靜態檔", () => {
  assert.equal(overlayIsNewer("2026-12-24 09:41:18 (台灣時間)", "2026-12-24 10:40 (台灣時間)"), true);
  assert.equal(overlayIsNewer("2026-12-24 10:41:00 (台灣時間)", "2026-12-24 10:40 (台灣時間)"), false);
  assert.equal(pickFullMarketStamp("2026-12-24 09:41:18 (台灣時間)", "2026-12-24 10:40 (台灣時間)"), "2026-12-24 10:40 (台灣時間)");
});
