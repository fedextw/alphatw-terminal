"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

function setup(t, initial = "2026-12-29T10:34:02+08:00") {
  const RealDate = Date;
  const oldFetch = global.fetch, oldWarn = console.warn;
  let clock = Date.parse(initial);
  class FakeDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  global.Date = FakeDate;
  console.warn = () => {};
  const storeFile = require.resolve("../api/_lib/intraday-store.js");
  const store = require(storeFile);
  const oldRead = store.readOverlay;
  // 每個來源可設定各代號距離現在幾秒；null 表示整個來源失敗。
  const state = { official: null, yahoo: null, cnyes: null, delayed: null, overlay: null, calls: [] };
  store.readOverlay = async () => {
    state.calls.push("stored");
    return state.overlay;
  };

  const base = { t00: 37870.34, o00: 288.87, "2330": 2120, "2317": 223, "6488": 526 };
  function price(code, age) {
    if (code === "t00") return 38600 - age / 10;
    if (code === "o00") return 297 - age / 1000;
    return base[code] + 10 - age / 1000;
  }
  const around = (n) => Math.round(n * 100) / 100;
  function ages(cfg, code) {
    if (!cfg) return null;
    if (Object.prototype.hasOwnProperty.call(cfg, code)) return cfg[code];
    return cfg.all == null ? null : cfg.all;
  }
  function stamp(age) {
    const s = new RealDate(clock - age * 1000 + 8 * 3600000).toISOString();
    return { d: s.slice(0, 10).replace(/-/g, ""), t: s.slice(11, 19), sec: Math.floor((clock - age * 1000) / 1000) };
  }
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  global.fetch = async (input, opts = {}) => {
    const url = new URL(String(input));
    let source, codes;
    if (url.hostname === "mis.twse.com.tw") {
      source = "official";
      codes = (url.searchParams.get("ex_ch") || "").split("|").map((s) => s.replace(/^(tse|otc)_/, "").replace(/\.tw$/, ""));
    } else if (url.hostname === "tw.stock.yahoo.com") {
      source = "yahoo";
      const raw = (url.pathname.split(";").find((p) => p.startsWith("tickerStr=")) || "tickerStr=").slice(10).split("&")[0];
      codes = decodeURIComponent(raw).split(",").map((s) => s === "^TWII" ? "t00" : s === "^TWOII" ? "o00" : s.replace(/\.(TW|TWO)$/, ""));
    } else if (url.hostname === "ws.api.cnyes.com") {
      source = "cnyes";
      codes = decodeURIComponent(url.pathname.split("/").pop()).split(",").map((s) => {
        const c = s.split(":")[1];
        return c === "TSE01" ? "t00" : c === "OTC01" ? "o00" : c;
      });
    } else if (url.hostname.includes("finance.yahoo.com")) {
      source = "delayed";
      const s = decodeURIComponent(url.pathname.split("/").pop());
      codes = [s === "^TWII" ? "t00" : s === "^TWOII" ? "o00" : s.replace(/\.(TW|TWO)$/, "")];
    } else throw new Error("unexpected request " + url.hostname);
    state.calls.push(source);
    const cfg = state[source];
    if (!cfg) return json({}, source === "yahoo" ? 500 : 503);
    if (cfg.wait) {
      await sleep(cfg.wait);
      if (opts.signal && opts.signal.aborted) throw new Error("This operation was aborted");
    }
    const present = codes.map((c) => c.split("&")[0]).filter((c) => base[c] && ages(cfg, c) != null);
    if (source === "official") {
      return json({ msgArray: present.map((c) => {
        const age = ages(cfg, c), p = stamp(age);
        const nested = cfg.nested && c !== "t00" && c !== "o00";
        const snapshot = nested ? stamp(1) : p;
        return { c, n: c, z: nested ? "-" : String(around(price(c, age))),
          ...(nested ? { trade: { z: String(around(price(c, age))), t: p.t } } : {}),
          y: String(base[c]), o: String(base[c]), h: String(base[c] + 100), l: String(base[c] - 100),
          v: "100", d: snapshot.d, t: snapshot.t };
      }) });
    }
    if (source === "yahoo") {
      return json(present.map((c) => {
        const age = ages(cfg, c);
        const symbol = c === "t00" ? "^TWII" : c === "o00" ? "^TWOII" : c + (c === "6488" ? ".TWO" : ".TW");
        return { symbol, symbolName: c, price: String(around(price(c, age))), previousClose: String(base[c]),
          openPrice: String(base[c]), dayHigh: String(base[c] + 100), dayLow: String(base[c] - 100),
          volume: "100000", regularMarketTime: String(stamp(age).sec) };
      }));
    }
    if (source === "cnyes") {
      return json({ statusCode: 200, data: present.map((c) => {
        const age = ages(cfg, c), p = around(price(c, age));
        const id = c === "t00" ? "TWS:TSE01:INDEX" : c === "o00" ? "TWS:OTC01:INDEX"
          : (c === "6488" ? "OTC:" : "TWS:") + c + ":STOCK";
        return { "0": id, "800013": id, "6": p, "11": around(p - base[c]),
          "21": c === "6488" ? 532 : base[c], "19": base[c], "12": base[c] + 100,
          "13": base[c] - 100, "200007": stamp(age).sec, "200009": c,
          "200010": id.split(":")[1], "200013": 100, "200067": 10000000 };
      }) });
    }
    const c = present[0];
    if (!c) return json({}, 503);
    const age = ages(cfg, c);
    return json({ chart: { result: [{ meta: { regularMarketPrice: around(price(c, age)),
      previousClose: base[c], regularMarketTime: stamp(age).sec, regularMarketVolume: 100000 },
      timestamp: [], indicators: { quote: [{ close: [] }] } }] } });
  };

  const file = require.resolve(path.join(__dirname, "../api/quotes.js"));
  delete require.cache[file];
  const handler = require(file);
  t.after(() => {
    global.Date = RealDate;
    global.fetch = oldFetch;
    console.warn = oldWarn;
    store.readOverlay = oldRead;
    delete require.cache[file];
  });
  return {
    state, stamp, price: (c, a) => around(price(c, a)),
    advance(ms) { clock += ms; },
    async call(symbols = "2330,2317,6488", force = true) {
      let body;
      const res = { setHeader() {}, status() { return this; }, json(v) { body = v; return this; } };
      await handler({ method: "GET", query: { symbols, includeGlobal: "0", ...(force ? { force: "1" } : {}) } }, res);
      return body;
    },
  };
}

function save(f, ages) {
  const quotes = {};
  for (const [code, age] of Object.entries(ages)) {
    const p = f.stamp(age);
    quotes[code] = { code, price: f.price(code, age), prevClose: code === "2330" ? 2120 : 223,
      change: 1, changePct: 0.1, date: p.d, time: p.t, volLots: 90, source: "yahoo-tw" };
  }
  f.state.overlay = { quotes };
}

test("證交所與 Yahoo 台灣同時失敗時，使用另一個即時來源，官方恢復後自動切回", async (t) => {
  const f = setup(t);
  f.state.delayed = { all: 1200 };
  f.state.cnyes = { all: 3 };
  let q = await f.call();
  for (const c of ["2330", "2317", "6488"]) {
    assert.equal(q.quotes[c].time, f.stamp(3).t, c);
    assert.equal(q.quotes[c].isDelayed, false, c);
  }
  assert.equal(q.taiex.time, f.stamp(3).t);
  assert.equal(q.quotes["6488"].prevClose, 526);
  assert.equal(q.dataStatus, "realtime");
  assert.equal(q.misLive, false);
  assert.match(q.source, /鉅亨/);
  assert.doesNotMatch(q.providerStatus.fallbackReason || "", /已自動回退快取/);

  f.advance(10000);
  f.state.official = { all: 1 };
  q = await f.call();
  assert.equal(q.misLive, true);
  assert.equal(q.quotes["2330"].quoteSource, "TWSE MIS");
  assert.equal(q.taiex.quoteSource, "TWSE MIS");
});

test("加權即時但個別股票延遲時，逐檔取得較新報價", async (t) => {
  const f = setup(t);
  f.state.yahoo = { all: 2, "2330": 519, "2317": 509 };
  f.state.cnyes = { all: 8, "2317": 4, "6488": 15 };
  const q = await f.call();
  assert.equal(q.taiex.time, f.stamp(2).t);
  assert.equal(q.quotes["2330"].time, f.stamp(8).t);
  assert.equal(q.quotes["2317"].time, f.stamp(4).t);
  assert.equal(q.quotes["6488"].time, f.stamp(2).t);
  assert.equal(q.dataStatus, "realtime");
});

test("官方回應成功也要逐檔檢查，證交所最後成交使用實際成交時間", async (t) => {
  const f = setup(t);
  f.state.official = { all: 1, "2330": 500 };
  f.state.yahoo = { all: 20, "2330": 450 };
  f.state.cnyes = { all: 30, "2330": 5 };
  let q = await f.call("2330");
  assert.equal(q.quotes["2330"].time, f.stamp(5).t);

  f.advance(10000);
  f.state.official = { all: 200, nested: true };
  f.state.yahoo = { all: 150 };
  f.state.cnyes = null;
  q = await f.call("2317");
  assert.equal(q.quotes["2317"].time, f.stamp(150).t);
});

test("官方速度慢時不可只因備援加權即時就丟棄官方較新的個股", async (t) => {
  const f = setup(t);
  f.state.official = { all: 30, "2330": 65, "2317": 64, wait: 1150 };
  f.state.yahoo = { all: 2, "2330": 519, "2317": 509 };
  const q = await f.call("2330,2317");
  assert.equal(q.taiex.quoteType, "taiwan-yahoo");
  assert.equal(q.quotes["2330"].quoteSource, "TWSE MIS");
  assert.equal(q.quotes["2317"].quoteSource, "TWSE MIS");
});

test("所有即時來源失敗時採用較新的雲端盤中資料，舊資料不得標示即時", async (t) => {
  const f = setup(t);
  f.state.delayed = { all: 1200 };
  save(f, { "2330": 150, "2317": 1400 });
  let q = await f.call("2330,2317");
  assert.equal(q.quotes["2330"].time, f.stamp(150).t);
  assert.equal(q.quotes["2330"].isDelayed, true);
  assert.equal(q.quotes["2317"].time, f.stamp(1200).t);
  assert.notEqual(q.dataStatus, "realtime");
  assert.equal(q.misLive, false);

  f.advance(5000);
  q = await f.call("2330,2317", false);
  assert.equal(q.quotes["2330"].isDelayed, true);
  assert.notEqual(q.dataStatus, "realtime");
});

test("加權即時但股票仍延遲，整體回報不可寫成即時，快取也相同", async (t) => {
  const f = setup(t);
  f.state.yahoo = { all: 2, "2330": 519 };
  const q = await f.call("2330", false);
  assert.equal(q.quotes["2330"].isDelayed, true);
  assert.equal(q.dataStatus, "delayed_fallback");
  assert.equal(q.misLive, false);
  assert.deepEqual(q.delayedCodes, ["2330"]);
  const cached = await f.call("2330", false);
  assert.equal(cached.dataStatus, "delayed_fallback");
  assert.equal(cached.quotes["2330"].isDelayed, true);
});

test("冷門股經兩個獨立即時來源確認為同一筆最後成交，不誤報成來源故障", async (t) => {
  const f = setup(t);
  f.state.yahoo = { all: 2, "6488": 600 };
  f.state.cnyes = { all: 3, "6488": 600 };
  const q = await f.call("6488");
  assert.equal(q.quotes["6488"].time, f.stamp(600).t);
  assert.equal(q.quotes["6488"].lastTradeConfirmed, true);
  assert.equal(q.dataStatus, "realtime");
});

test("舊來源與未來時間不可覆蓋既有較新快取", async (t) => {
  const f = setup(t);
  f.state.official = { all: 2 };
  const first = await f.call("2330");
  f.advance(10000);
  f.state.official = { all: -500 };
  f.state.yahoo = { all: 120 };
  f.state.cnyes = { all: 100 };
  const q = await f.call("2330");
  assert.equal(q.quotes["2330"].time, first.quotes["2330"].time);
  assert.equal(q.taiex.time, first.taiex.time);
  assert.notEqual(q.taiex.time, f.stamp(-500).t);
});

test("盤中所有來源都較舊時，靜態備援保留個股自己的成交日期與時間", async (t) => {
  const f = setup(t);
  save(f, { "2330": 10, "2317": 12 });
  const q = await f.call("2330,2317");
  assert.equal(q.quotes["2330"].time, f.stamp(10).t);
  assert.equal(q.quotes["2317"].time, f.stamp(12).t);
});

test("部分個股延遲時，畫面仍逐檔區分即時與延遲報價", () => {
  const fs = require("fs"), vm = require("vm");
  const window = {};
  const context = { window, module: { exports: {} }, Intl, Date, exports: {} };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../assets/data-lamp.js"), "utf8"), context);
  window.AlphaTWLamp = window.AlphaTWLamp || context.module.exports;
  context.module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../assets/research.js"), "utf8"), context);
  assert.ok(window.AlphaTWLamp && window.AlphaTWLamp.liveQuoteStatus);
  const info = context.module.exports.quoteInfo;
  const now = Date.parse("2026-12-29T10:34:02+08:00");
  const fresh = { code: "2330", price: 2120, date: "20261229", time: "10:33:59", quoteType: "cnyes", isDelayed: false };
  const old = { ...fresh, code: "2317", time: "10:25:36", isDelayed: true };
  assert.equal(info(fresh, "delayed_fallback", "鉅亨網", now).fresh, true);
  assert.equal(info(old, "delayed_fallback", "鉅亨網", now).fresh, false);
  assert.match(info(old, "delayed_fallback", "鉅亨網", now).label, /延遲報價/);
  assert.equal(info({ ...old, isDelayed: false }, "delayed_fallback", "鉅亨網", now).fresh, false);
  assert.equal(info(fresh, "cache_fallback", "鉅亨網", now).fresh, false);
  const illiquid = { ...old, isDelayed: false, lastTradeConfirmed: true, lastTradeConfirmedAt: now };
  assert.match(info(illiquid, "realtime", "鉅亨網", now).label, /最後成交/);
  assert.match(info(illiquid, "realtime", "鉅亨網", now + 61000).label, /延遲報價/);
});
