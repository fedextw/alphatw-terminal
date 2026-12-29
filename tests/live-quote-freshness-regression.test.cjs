"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const Lamp = require("../assets/data-lamp.js");

function setup(t) {
  const RealDate = Date;
  const oldFetch = global.fetch;
  const oldWarn = console.warn;
  let clock = Date.parse("2026-12-29T09:18:20+08:00");
  class FakeDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  global.Date = FakeDate;
  console.warn = () => {};
  const state = { official: "fresh", backup: "fresh", calls: [] };
  const stamp = (ms) => {
    const s = new RealDate(ms + 8 * 3600000).toISOString();
    return { d: s.slice(0, 10).replace(/-/g, ""), t: s.slice(11, 19) };
  };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

  global.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "mis.twse.com.tw") {
      state.calls.push("official");
      if (state.official === "fail") return json({}, 503);
      const time = stamp(state.official === "stale" ? clock - 140000 : clock - 5000);
      return json({ msgArray: [
        { c: "t00", n: "加權指數", z: state.official === "stale" ? "38384.64" : "38519.87", y: "37870.34", ...time },
        { c: "o00", n: "櫃買指數", z: "296", y: "288.87", ...time },
        { c: "2330", n: "台積電", z: "-", trade: { z: "2140", t: time.t }, b: "2135", a: "2145", o: "2150", y: "2120", v: "100", ...time },
      ] });
    }
    if (url.hostname === "tw.stock.yahoo.com") {
      state.calls.push("backup");
      // Yahoo 台灣股市不接受額外的快取參數。
      if ([...url.searchParams.keys()].some((key) => !["lang", "region"].includes(key))) return json({}, 500);
      if (state.backup === "fail") return json({}, 500);
      const ts = Math.floor((state.backup === "stale" ? clock - 120000 : clock - 3000) / 1000);
      return json([
        { symbol: "^TWII", price: "38518.80", previousClose: "37870.34", openPrice: "38230", dayHigh: "38591", dayLow: "38116", regularMarketTime: String(ts) },
        { symbol: "^TWOII", price: "296.1", previousClose: "288.87", regularMarketTime: String(ts) },
        { symbol: "2330.TW", symbolName: "台積電", price: "2140", previousClose: "2120", openPrice: "2150", volume: "100000", regularMarketTime: String(ts) },
      ]);
    }
    if (url.hostname.includes("finance.yahoo.com")) return json({}, 503);
    throw new Error("unexpected request " + url.hostname);
  };

  const file = require.resolve(path.join(__dirname, "../api/quotes.js"));
  delete require.cache[file];
  const handler = require(file);
  t.after(() => {
    global.Date = RealDate;
    global.fetch = oldFetch;
    console.warn = oldWarn;
    delete require.cache[file];
  });
  return {
    state,
    advance(ms) { clock += ms; },
    async call(force = false) {
      let body;
      const res = {
        setHeader() {},
        status() { return this; },
        json(value) { body = value; return this; },
      };
      await handler({ method: "GET", query: { symbols: "2330", includeGlobal: "0", ...(force ? { force: "1" } : {}) } }, res);
      return body;
    },
  };
}

test("官方成功但回傳舊時間時立即使用較新台灣備援，官方恢復後切回", async (t) => {
  const f = setup(t);
  let q = await f.call(true);
  assert.equal(q.dataStatus, "realtime");
  assert.equal(q.taiex.price, 38519.87);
  assert.equal(q.quotes["2330"].price, 2140);

  f.advance(15000);
  f.state.official = "stale";
  q = await f.call(true);
  assert.equal(q.taiex.quoteType, "taiwan-yahoo");
  assert.equal(q.taiex.price, 38518.80);
  assert.equal(q.dataStatus, "realtime");
  assert.match(q.source, /備援/);
  assert.equal(q.taiex.prevClose, 37870.34);

  f.advance(15000);
  f.state.official = "fresh";
  q = await f.call(true);
  assert.equal(q.taiex.quoteSource, "TWSE MIS");
  assert.equal(q.misLive, true);
  assert.equal(q.dataStatus, "realtime");
});

test("官方中斷且快取過期，不得把舊快取標示為即時", async (t) => {
  const f = setup(t);
  await f.call(true);
  f.advance(70000);
  f.state.official = "fail";
  f.state.backup = "fail";
  const q = await f.call(true);
  assert.notEqual(q.dataStatus, "realtime");
  assert.equal(q.taiex.isDelayed, true);
  assert.equal(q.misLive, false);
  assert.equal(q.taiex.prevClose, 37870.34);

  f.advance(5000);
  f.state.official = "fresh";
  const recovered = await f.call(true);
  assert.equal(recovered.dataStatus, "realtime");
  assert.equal(recovered.misLive, true);
});

test("官方中斷時改用台灣行情，並涵蓋指數與個股", async (t) => {
  const f = setup(t);
  f.state.official = "fail";
  const q = await f.call(true);
  assert.equal(q.taiex.quoteType, "taiwan-yahoo");
  assert.equal(q.quotes["2330"].quoteType, "taiwan-yahoo");
  assert.equal(q.dataStatus, "realtime");
  assert.equal(q.taiex.prevClose, 37870.34);
});

test("即時判斷只看成交時間，收盤集合競價與週末不誤判", () => {
  const at = (s) => new Date(s + "+08:00");
  const q = { price: 38384.64, date: "20261229", time: "09:16:00" };
  assert.equal(Lamp.liveQuoteStatus(q, at("2026-12-29T09:18:20")).fresh, false);
  assert.equal(Lamp.liveQuoteStatus({ ...q, time: "09:18:00" }, at("2026-12-29T09:18:20")).fresh, true);
  assert.equal(Lamp.liveQuoteStatus({ ...q, date: "20261228" }, at("2026-12-29T09:16:10")).fresh, false);
  assert.equal(Lamp.liveQuoteStatus({ ...q, time: "13:24:55" }, at("2026-12-29T13:28:00")).fresh, true);
  assert.equal(Lamp.liveQuoteStatus({ ...q, time: "09:00:00" }, at("2026-12-29T13:28:00")).fresh, false);
  assert.equal(Lamp.liveQuoteStatus(q, at("2027-01-01T10:00:00")).trading, false);
});
