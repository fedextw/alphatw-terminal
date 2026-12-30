// 報價來源偶爾回傳同日價格，卻缺少成交時間。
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


function persisted(day = "20261230", time = "13:31:30") {
  const q = (code, price, prevClose) => ({
    code, price, prevClose, open: prevClose, high: Math.max(price, prevClose) + 10,
    low: Math.min(price, prevClose) - 10, date: day, time, volLots: 100, source: "twse-mis",
  });
  return {
    liveIndex: q("t00", 39075.91, 38774.44),
    quotes: { "2330": q("2330", 2175, 2140), "2317": q("2317", 225.5, 229) },
  };
}

function blankOfficialTimes(fields = ["t00", "2330"]) {
  const original = global.fetch;
  const control = { enabled: true };
  global.fetch = async (...args) => {
    const response = await original(...args);
    if (!control.enabled || !String(args[0]).includes("mis.twse.com.tw")) return response;
    const data = await response.json();
    for (const row of data.msgArray || []) {
      if (fields.includes(row.c)) {
        row.t = "";
        delete row.trade;
      }
    }
    return new Response(JSON.stringify(data), { status: response.status });
  };
  return control;
}

for (const initial of ["2026-12-30T10:00:00+08:00", "2026-12-30T13:32:00+08:00", "2026-12-30T13:36:00+08:00"]) {
  test(initial.slice(11, 16) + " 同日報價缺少時間時，冷啟動仍使用雲端已保存的完整報價", async (t) => {
    const f = setup(t, initial);
    f.state.official = { all: 5 };
    const savedTime = f.stamp(25).t;
    f.state.overlay = persisted("20261230", savedTime);
    const c = blankOfficialTimes();
    t.after(() => { c.enabled = false; });
    const q = await f.call("2330,2317");
    assert.equal(q.taiex.date, "20261230");
    assert.equal(q.taiex.time, savedTime);
    assert.equal(q.taiex.price, 39075.91);
    assert.equal(q.quotes["2330"].date, "20261230");
    assert.equal(q.quotes["2330"].time, savedTime);
    assert.equal(q.quotes["2330"].price, 2175);
    assert.equal(q.quoteTime, savedTime);
  });
}

test("收盤後新的執行個體沒有外部報價時，讀取雲端同日資料", async (t) => {
  const f = setup(t, "2026-12-30T13:36:00+08:00");
  f.state.overlay = persisted();
  const q = await f.call("2330,2317");
  assert.equal(q.quoteTime, "13:31:30");
  assert.equal(q.taiex.time, "13:31:30");
  assert.equal(q.quotes["2330"].time, "13:31:30");
  assert.equal(q.quotes["2330"].quoteType, "cache");
});

test("記憶體中較新的完整報價不被缺時間或較舊的報價覆蓋，來源恢復後更新", async (t) => {
  const f = setup(t, "2026-12-30T13:36:00+08:00");
  f.state.official = { all: 5 };
  const first = await f.call("2330,2317");
  f.advance(10000);
  f.state.official = { all: 100 };
  const c = blankOfficialTimes();
  f.state.overlay = persisted();
  const second = await f.call("2330,2317", false);
  assert.equal(second.taiex.time, first.taiex.time);
  assert.equal(second.taiex.price, first.taiex.price);
  assert.equal(second.quotes["2330"].time, first.quotes["2330"].time);
  assert.equal(second.quoteTime, first.quoteTime);
  c.enabled = false;
  f.advance(10000);
  f.state.official = { all: 1 };
  const third = await f.call("2330,2317", false);
  assert.equal(third.quoteTime, f.stamp(1).t);
});

test("昨日保存的報價不能冒充今天缺少時間的報價，新交易日正常切換", async (t) => {
  const f = setup(t, "2026-12-31T09:05:00+08:00");
  f.state.official = { all: 5 };
  f.state.overlay = persisted("20261230");
  blankOfficialTimes();
  const q = await f.call("2330,2317");
  // 先前交易日的快取只能保留原本日期，整體時間必須改用新交易日。
  for (const item of [q.taiex, q.quotes["2330"]].filter(Boolean)) {
    if (item.time === "13:31:30") {
      assert.equal(item.date, "20261230");
      assert.equal(item.isDelayed, true);
    }
  }
  assert.equal(q.quotes["2317"].date, "20261231");
  assert.equal(q.quoteTime, "09:04:55");
  f.advance(10000);
  f.state.yahoo = { all: 1 };
  const recovered = await f.call("2330,2317");
  assert.equal(recovered.taiex.date, "20261231");
  assert.equal(recovered.quoteTime, f.stamp(1).t);
});

test("加權暫時不存在時，總報價時間採用最新交易日中最新的個股時間", async (t) => {
  const f = setup(t, "2026-12-30T13:36:00+08:00");
  f.state.official = { "2330": 120, "2317": 5, o00: 10 };
  const q = await f.call("2330,2317");
  assert.equal(q.taiex, null);
  assert.equal(q.quoteTime, f.stamp(5).t);
});
