"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { patchSummary } = require("../api/_lib/intraday-book");
const full = require("../api/_lib/full-market-overlay");

const clone = (x) => JSON.parse(JSON.stringify(x));
function initial() {
  return {
    updatedAt: "2026-12-30 10:03:08 (台灣時間)",
    dataHealth: { tradeDate: "2026-12-30", status: "healthy" },
    taiex: {
      price: 38575.19, change: -199.25, changePct: -0.51,
      high: 38718.55, low: 38373.31, volume: 0,
      candles: [
        { time: "2026-12-29", open: 38230.33, high: 38928.34, low: 38116.57, close: 38774.44, volume: 2783500 },
        { time: "2026-12-30", open: 38718.55, high: 39122.56, low: 38373.31, close: 38575.19, volume: 1200000 },
      ],
    },
  };
}

test("盤中摘要的最高、最低與成交量同步同一交易日 K 線，換來源也不縮回", () => {
  const now = new Date("2026-12-30T13:31:00+08:00");
  const start = initial();
  const next = patchSummary(start, {
    price: 39075.91, prevClose: 38774.44, date: "20261230", time: "13:31:00",
    open: 38639.61, high: 39122.56, low: 38496.8,
  }, 2, now);
  const bar = next.taiex.candles.at(-1);
  assert.equal(bar.open, 38718.55);
  assert.equal(bar.high, 39122.56);
  assert.equal(bar.low, 38373.31);
  assert.equal(next.taiex.high, 39122.56);
  assert.equal(next.taiex.low, 38373.31);
  assert.equal(next.taiex.volume, 1200000);
  assert.equal(next.taiex.price, bar.close);

  const wider = patchSummary(next, {
    price: 39150, prevClose: 38774.44, date: "20261230", time: "13:32:00",
    open: 38718.55, high: 39140, low: 38300, volume: 1500000,
  }, 2, now);
  assert.equal(wider.taiex.high, 39150);
  assert.equal(wider.taiex.low, 38300);
  assert.equal(wider.taiex.volume, 1500000);
  assert.equal(wider.taiex.candles.at(-1).volume, 1500000);
  assert.deepEqual(wider.taiex.candles[0], start.taiex.candles[0]);
  assert.deepEqual(start, initial());
});

test("新交易日從新的開盤資料開始，不沿用前一天高低點與成交量", () => {
  const next = patchSummary(initial(), {
    price: 38000, prevClose: 39075.91, date: "20261231", time: "09:01:00",
    open: 37900, high: 38050, low: 37880,
  }, 2, new Date("2026-12-31T09:01:00+08:00"));
  assert.equal(next.taiex.candles.at(-1).time, "2026-12-31");
  assert.equal(next.taiex.high, 38050);
  assert.equal(next.taiex.low, 37880);
  assert.equal(next.taiex.candles.at(-1).volume, 0);
  assert.equal(next.taiex.volume, 0);
});

test("收盤後讀取已保存的不一致摘要，立即依同日 K 線與保存行情修正", () => {
  const saved = initial();
  saved.taiex.price = 39075.91;
  saved.taiex.candles.at(-1).close = 39075.91;
  saved.taiex.candles.at(-1).high = 39100;
  saved.taiex.candles.at(-1).volume = 0;
  const before = clone(saved);
  const overlay = {
    liveIndex: { code: "t00", date: "20261230", time: "13:33:00", price: 39075.91,
      open: 38718.55, high: 39122.56, low: 38373.31, volume: 6969932 },
  };
  const view = full.buildSummaryView(saved, { stocks: [] }, overlay, saved,
    new Date("2026-12-30T20:00:00+08:00"));
  assert.equal(view.taiex.high, 39122.56);
  assert.equal(view.taiex.low, 38373.31);
  assert.equal(view.taiex.candles.at(-1).high, 39122.56);
  assert.equal(view.taiex.volume, 6969932);
  assert.equal(view.taiex.candles.at(-1).volume, 6969932);
  assert.deepEqual(saved, before);

  overlay.liveIndex = { ...overlay.liveIndex, date: "20261229", high: 50000, low: 10000, volume: 99999999 };
  const other = full.buildSummaryView(saved, { stocks: [] }, overlay, saved,
    new Date("2027-01-02T10:00:00+08:00"));
  assert.equal(other.taiex.high, 39100);
  assert.equal(other.taiex.low, 38373.31);
  assert.equal(other.taiex.volume, 0);
});

test("摘要可恢復同日每日檔已有的成交量，下一交易日讀取仍以面板本身日期為準", () => {
  const saved = initial();
  saved.taiex.volume = 0;
  saved.taiex.candles.at(-1).volume = 0;
  const file = clone(saved);
  file.taiex.candles.at(-1).volume = 2500000;
  const view = full.buildSummaryView(saved, { stocks: [] }, null, file,
    new Date("2026-12-31T08:00:00+08:00"));
  assert.equal(view.taiex.high, 39122.56);
  assert.equal(view.taiex.volume, 2500000);
});

test("網頁即時更新摘要、K 線資料與圖表時使用同一組當日高低點", () => {
  const src = fs.readFileSync(path.join(__dirname, "../assets/app.js"), "utf8");
  const a = src.indexOf("function quoteStampMs(quote)");
  const b = src.indexOf("function displayedQuoteClock(data)");
  const start = src.indexOf("function applyLiveQuotesPayload(data)");
  const end = src.indexOf("  // 2. Update Global 8 Macro Cards", start);
  assert.ok(a >= 0 && b > a && start >= 0 && end > start);
  const rendered = [];
  const ctx = {
    window: {},
    STATE: {
      summary: initial(), taiexQuoteStamp: 0, taiexTf: "1d",
      taiexCandleSeries: { update(c) { rendered.push(c); } },
    },
    document: { getElementById() { return null; } },
    AlphaTWResearch: { quoteInfo() { return {}; } },
    enforceLiveQuoteFreshness() {},
    renderMarketRegime() {},
  };
  vm.createContext(ctx);
  const sep = String.fromCharCode(10);
  vm.runInContext([src.slice(a, b), src.slice(start, end), String.fromCharCode(125)].join(sep), ctx);
  ctx.applyLiveQuotesPayload({
    dataStatus: "closed",
    taiex: { price: 39075.91, change: 301.47, changePct: 0.78, date: "20261230", time: "13:33:15",
      open: 38639.61, high: 39122.56, low: 38496.8 },
  });
  const t = ctx.STATE.summary.taiex;
  assert.equal(t.high, 39122.56);
  assert.equal(t.low, 38373.31);
  assert.equal(rendered.at(-1).high, 39122.56);
  assert.equal(rendered.at(-1).low, 38373.31);
});
