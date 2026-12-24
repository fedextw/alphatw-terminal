const test = require("node:test");
const assert = require("node:assert/strict");
const {
  resolveYahooPrevClose,
  applyChange,
  pickNewerQuote,
  mergeTwResult,
  restrictQuotesToCodes,
  snapshotPrevClose,
  seriesHasGap,
  quoteStampMs,
} = require("../api/_lib/quote-session");

// 2026-12-18, 21, 22, 23, 24 09:00 Taipei
const TS = [1797555600, 1797814800, 1797901200, 1797987600, 1798074000];

test("Yahoo 加權日K缺 12/23 時，前一日收盤不可退回 12/22", () => {
  const rawCloses = [38437.38, 39520.69, 38667.49, null, 37777.95];
  assert.equal(seriesHasGap(TS, rawCloses, "2026-12-24"), true);
  const prev = resolveYahooPrevClose({
    meta: {
      regularMarketPrice: 37777.95,
      regularMarketChangePercent: 1.36,
      fulldayChange: 506.82,
      fulldayChangePercent: 1.36,
      chartPreviousClose: 38437.38,
      regularMarketTime: 1798074455,
    },
    timestamps: TS,
    rawCloses,
    price: 37777.95,
    snapshotPrevClose: 37271.13,
  });
  assert.equal(prev, 37271.13);
  const moved = applyChange(37777.95, prev);
  assert.equal(moved.changePct, 1.36);
  assert.ok(moved.change > 0);
});

test("沒有漲跌欄位時，空白交易日要改用已發布的前一日收盤", () => {
  const prev = resolveYahooPrevClose({
    meta: { chartPreviousClose: 38437.38, regularMarketTime: 1798074455 },
    timestamps: TS,
    rawCloses: [38437.38, 39520.69, 38667.49, null, 37777.95],
    price: 37777.95,
    snapshotPrevClose: 37271.13,
  });
  assert.equal(prev, 37271.13);
  assert.notEqual(prev, 38667.49);
  assert.notEqual(prev, 38437.38);
});

test("盤前若 Yahoo 仍停在昨收且缺漏前一日，不可把跌幅算成 -5.69%", () => {
  const prev = resolveYahooPrevClose({
    meta: { chartPreviousClose: 38437.38, regularMarketTime: 1798003980 },
    timestamps: [1797555600, 1797814800, 1797901200, 1797987600],
    rawCloses: [38437.38, 39520.69, null, 37271.13],
    price: 37271.13,
    snapshotPrevClose: 38667.49,
  });
  const moved = applyChange(37271.13, prev);
  assert.equal(prev, 38667.49);
  assert.equal(moved.changePct, -3.61);
});

test("已發布日K可還原前一交易日收盤", () => {
  const prev = snapshotPrevClose({
    todayIso: "2026-12-24",
    summary: {
      dataHealth: { tradeDate: "2026-12-23" },
      taiex: {
        candles: [
          { time: "2026-12-22", close: 38667.49 },
          { time: "2026-12-23", close: 37271.13 },
        ],
      },
    },
  });
  assert.equal(prev, 37271.13);
});

test("較舊時間戳的報價不可覆蓋較新報價", () => {
  const newer = { price: 37796.92, date: "20261224", time: "09:26:00" };
  const older = { price: 37271.13, date: "20261223", time: "13:33:00" };
  assert.equal(pickNewerQuote(newer, older).price, 37796.92);
  assert.equal(pickNewerQuote(older, newer).price, 37796.92);
  const merged = mergeTwResult(
    { taiex: newer, quotes: { 2330: { price: 2110, date: "20261224", time: "09:25:55" } } },
    { taiex: older, quotes: { 2330: { price: 2065, date: "20261223", time: "13:30:00" } } },
  );
  assert.equal(merged.taiex.price, 37796.92);
  assert.equal(merged.quotes["2330"].price, 2110);
  assert.ok(quoteStampMs(newer) > quoteStampMs(older));
});

test("合併後的報價只能留下這次請求的股票", () => {
  const scoped = restrictQuotesToCodes(
    {
      2330: { price: 2110, date: "20261224", time: "09:40:00" },
      2317: { price: 219, date: "20261224", time: "09:21:11" },
    },
    ["2330"],
  );
  assert.deepEqual(Object.keys(scoped), ["2330"]);
  assert.equal(scoped["2330"].price, 2110);
});
