"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

test("收盤後讀取摘要會補回同日缺少的成交量，不把昨日量寫到今天", async (t) => {
  const oldFetch = global.fetch;
  const file = require.resolve("../api/_lib/taiex-volume");
  delete require.cache[file];
  let calls = 0;
  global.fetch = async (input) => {
    calls++;
    const url = String(input);
    if (url.includes("query1.finance.yahoo.com")) {
      return new Response(JSON.stringify({ chart: { result: [{
        timestamp: [Date.parse("2026-12-29T09:00:00+08:00") / 1000, Date.parse("2026-12-30T09:00:00+08:00") / 1000],
        indicators: { quote: [{ volume: [2783500, 0] }] },
      }] } }));
    }
    if (url.includes("ws.api.cnyes.com")) {
      return new Response(JSON.stringify({ data: [{
        "0": "TWS:TSE01:INDEX", "800013": "TWS:TSE01:INDEX",
        "6": 39075.91, "11": 301.47, "12": 39122.56, "13": 38373.31,
        "19": 38718.55, "200007": Date.parse("2026-12-30T13:33:15+08:00") / 1000,
        "200013": 6969932,
      }] }));
    }
    throw new Error("unexpected request");
  };
  t.after(() => { global.fetch = oldFetch; delete require.cache[file]; });
  const { fillMissingTaiexVolumes } = require(file);
  const make = () => ({ taiex: { price: 39075.91, high: 39122.56, low: 38373.31, volume: 0, candles: [
    { time: "2026-12-29", open: 38230.33, high: 38928.34, low: 38116.57, close: 38774.44, volume: 0 },
    { time: "2026-12-30", open: 38718.55, high: 39122.56, low: 38373.31, close: 39075.91, volume: 0 },
  ] } });
  const s = await fillMissingTaiexVolumes(make());
  assert.equal(s.taiex.candles[0].volume, 2783500);
  assert.equal(s.taiex.candles[1].volume, 6969932);
  assert.equal(s.taiex.volume, 6969932);
  await fillMissingTaiexVolumes(make());
  assert.equal(calls, 2);
});

test("網頁收到缺時間回應時保留同日完整報價，新交易日不沿用舊時間", () => {
  const src = fs.readFileSync(path.join(__dirname, "../assets/app.js"), "utf8");
  const a = src.indexOf("function quoteStampMs(quote)");
  const b = src.indexOf("function enforceLiveQuoteFreshness(data)");
  const c = src.indexOf("function latestDisplayQuote(quotes)");
  const d = src.indexOf("function displayedQuoteClock(data)");
  assert.ok(a >= 0 && b > a && c >= 0 && d > c);
  const saved = { code: "t00", price: 39075.91, date: "20261230", time: "13:33:15" };
  const ctx = { STATE: {
    summary: { dataHealth: { tradeDate: "2026-12-30" } },
    lastLivePayload: { taiex: saved, quotes: { "2330": { price: 2175, date: "20261230", time: "13:30:00" } } },
  } };
  vm.createContext(ctx);
  vm.runInContext(src.slice(a, b) + String.fromCharCode(10) + src.slice(c, d), ctx);
  const restored = ctx.retainCompleteLiveQuotes({
    quoteTime: "--",
    taiex: { ...saved, price: 38000, time: "" },
    quotes: { "2330": { price: 2100, date: "20261230", time: "" } },
  });
  assert.equal(restored.quoteTime, "13:33:15");
  assert.equal(restored.taiex.price, 39075.91);
  assert.equal(restored.quotes["2330"].price, 2175);
  assert.equal(restored.quotes["2330"].time, "13:30:00");

  const older = ctx.retainCompleteLiveQuotes({
    quoteTime: "13:33:00",
    taiex: { ...saved, price: 39000, time: "13:33:00" },
    quotes: {},
  });
  assert.equal(older.taiex.time, "13:33:15");
  assert.equal(older.taiex.price, saved.price);
  assert.equal(older.quoteTime, "13:33:15");

  const next = ctx.retainCompleteLiveQuotes({
    quoteTime: "09:01:00",
    taiex: { code: "t00", price: 38000, date: "20261231", time: "09:01:00" },
    quotes: {},
  });
  assert.equal(next.taiex.date, "20261231");
  assert.equal(next.quoteTime, "09:01:00");

  const incompleteNewDay = ctx.retainCompleteLiveQuotes({
    quoteTime: "",
    taiex: { code: "t00", price: 38000, date: "20261231", time: "" },
    quotes: {},
  });
  assert.equal(incompleteNewDay.taiex.date, "20261231");
  assert.equal(incompleteNewDay.taiex.time, "");
});
