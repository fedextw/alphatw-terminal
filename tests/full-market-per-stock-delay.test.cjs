"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Full = require("../api/_lib/full-market-overlay");

test("全市場同一天的個別舊報價會向鉅亨補抓，並只保存較新成交", async (t) => {
  const oldFetch = global.fetch;
  const oldDate = global.Date;
  const clock = Date.parse("2026-12-29T10:34:02+08:00");
  class FakeDate extends oldDate {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  global.Date = FakeDate;
  t.after(() => { global.fetch = oldFetch; global.Date = oldDate; });

  const stocks = [
    { code: "2330", exchange: "上市", price: 2120 },
    { code: "2317", exchange: "上市", price: 223 },
    { code: "6488", exchange: "上櫃", price: 526 },
  ];
  let mode = "mixed";
  const sec = (age) => Math.floor(clock / 1000) - age;
  const json = (d, status = 200) => new Response(JSON.stringify(d), { status });
  global.fetch = async (input) => {
    const u = new URL(String(input));
    if (u.hostname === "tw.stock.yahoo.com") {
      if (mode === "delayed-only") return json({}, 503);
      return json(stocks.map((s) => ({
        symbol: s.code + (s.exchange === "上櫃" ? ".TWO" : ".TW"),
        price: String(s.price + 1), previousClose: String(s.price), openPrice: String(s.price),
        volume: "100000", regularMarketTime: String(sec(s.code === "2317" ? 500 : 5)),
      })));
    }
    if (u.hostname === "ws.api.cnyes.com") {
      if (mode === "delayed-only") return json({}, 503);
      return json({ data: [{
        "800013": "TWS:2317:STOCK", "6": 227, "11": 4, "21": 223,
        "200007": sec(3), "200013": 200,
      }] });
    }
    if (u.hostname === "mis.twse.com.tw") return json({}, 503);
    if (u.hostname.includes("finance.yahoo.com")) {
      if (mode !== "delayed-only") return json({}, 503);
      const out = {};
      for (const s of stocks) out[Full.yahooSymbol(s)] = {
        timestamp: [sec(1200)], close: [s.price], fulldayPrice: s.price, previousClose: s.price,
      };
      return json(out);
    }
    throw new Error("unexpected request " + u.hostname);
  };

  const now = new Date();
  const report = {};
  const q = await Full.fetchFullMarketQuotes(stocks, { now, report, sleep: async () => {} });
  assert.equal(q["2317"].price, 227);
  assert.equal(q["2317"].time, "10:33:59");
  assert.equal(q["2317"].source, "cnyes");
  assert.equal(q["2330"].time, "10:33:57");
  assert.equal(q["6488"].source, "yahoo-tw");

  mode = "delayed-only";
  const delayed = await Full.fetchFullMarketQuotes(stocks, { now, sleep: async () => {} });
  assert.equal(delayed["2330"].delayedSource, true);
  const file = { updatedAt: "2026-12-28 18:00:00", tradeDate: "2026-12-28", stocks, dataHealth: { status: "healthy" } };
  const merged = Full.mergeSessionQuotes({}, delayed, stocks, now);
  const view = Full.buildFullMarketView(file, { quotes: merged, fullMarketUpdatedAt: Full.clock(now).stamp }, null, now);
  assert.equal(view.payload.dataHealth.intradayStatus, "degraded");
  assert.equal(view.payload.stocks[0].quoteDelayed, true);

  const newer = Full.mergeSessionQuotes(q, delayed, stocks, now);
  assert.equal(newer["2317"].price, 227);
  assert.equal(newer["2330"].time, q["2330"].time);
  const recovered = Full.buildFullMarketView(file, { quotes: newer, fullMarketUpdatedAt: Full.clock(now).stamp }, null, now);
  assert.equal(recovered.payload.dataHealth.intradayStatus, "fresh");
});
