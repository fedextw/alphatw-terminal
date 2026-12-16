const test = require("node:test");
const assert = require("node:assert/strict");
const { applyIntradayBook, patchSummary } = require("../api/_lib/intraday-book");

function book() {
  return {
    startCash: 300000,
    cash: 30000,
    taiexBase: 37000,
    lastTradeDate: "2026-12-15",
    trades: [{ date: "2026-12-11", side: "買進", code: "2330", reason: "測試原因" }],
    holdings: [{ code: "2330", shares: 10, cost: 20000, price: 1900, marketValue: 19000, pnl: -1000 }],
    hourlyNav: [{ time: "2026-12-15 11:00", equity: 49000 }],
  };
}

test("盤中估價會留下這一小時，而且不改成交紀錄", () => {
  const now = new Date("2026-12-16T02:10:00Z");
  const first = applyIntradayBook(book(), { 2330: { price: 2000 } }, { price: 36000, prevClose: 37000 }, now);
  assert.equal(first.changed, true);
  assert.equal(first.book.trades[0].reason, "測試原因");
  assert.equal(first.book.lastTradeDate, "2026-12-15");
  assert.equal(first.book.holdings[0].marketValue, 20000);
  assert.equal(first.book.equity, 50000);
  assert.deepEqual(first.book.hourlyNav.map((row) => row.time), ["2026-12-16 10:00"]);
  const again = applyIntradayBook(first.book, { 2330: { price: 2010 } }, { price: 36100, prevClose: 37000 }, new Date("2026-12-16T02:40:00Z"));
  assert.equal(again.book.hourlyNav.length, 1);
  assert.equal(again.book.hourlyNav[0].equity, 50100);
  const nextHour = applyIntradayBook(again.book, { 2330: { price: 2010 } }, { price: 36100, prevClose: 37000 }, new Date("2026-12-16T03:05:00Z"));
  assert.deepEqual(nextHour.book.hourlyNav.map((row) => row.time), ["2026-12-16 10:00", "2026-12-16 11:00"]);
});

test("收盤後的日K有今天就不標成快取失敗", () => {
  const summary = patchSummary(
    { taiex: { price: 37000, candles: Array.from({ length: 60 }, (_, i) => ({ time: `2026-10-${String((i % 28) + 1).padStart(2, "0")}`, close: 37000 })).concat([{ time: "2026-12-15", close: 37000 }]) }, dataHealth: { intradaySyncedCount: 0, sources: { taiexCandles: { ok: false, usedCache: true, count: 61 } } } },
    { price: 36100, prevClose: 37000, date: "20261216", open: 36500, high: 36600, low: 36000 },
    8,
    new Date("2026-12-16T02:10:00Z"),
  );
  assert.match(summary.updatedAt, /^2026-12-16 10:/);
  assert.equal(summary.taiex.candles.at(-1).time, "2026-12-16");
  assert.equal(summary.dataHealth.sources.taiexCandles.ok, true);
  assert.equal(summary.dataHealth.sources.taiexCandles.usedCache, false);
  assert.equal(summary.dataHealth.intradaySyncedCount, 8);
});
