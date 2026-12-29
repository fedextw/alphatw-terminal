"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));

function fixture(t, initial = "2026-12-29T09:04:00+08:00") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alphatw-intraday-"));
  fs.cpSync(path.join(ROOT, "api"), path.join(dir, "api"), { recursive: true });
  fs.mkdirSync(path.join(dir, "assets"));
  fs.copyFileSync(path.join(ROOT, "assets", "data-lamp.js"), path.join(dir, "assets", "data-lamp.js"));
  fs.mkdirSync(path.join(dir, "data"));

  let clock = Date.parse(initial);
  const RealDate = Date;
  class FakeDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return clock; }
  }
  const oldDate = global.Date;
  const oldFetch = global.fetch;
  const oldCwd = process.cwd();

  const stock = (code, exchange, price) => ({
    code, name: code, market: exchange, exchange, price,
    change: 0, changePct: 0, volLots: 10000, tradeValue: 50,
    totalScore: 80, screenPassed: ["profitQuality"],
  });
  const state = {
    overlay: null,
    mode: "taiwanyahoo",
    calls: [],
    writes: 0,
    failFirstBatch: false,
    storageFail: false,
    price: 2125,
    all: {
      updatedAt: "2026-12-29 07:20:32 (台灣時間)",
      tradeDateRoc: "1151228",
      count: 4,
      dataHealth: { status: "healthy", tradeDate: "2026-12-28", intradaySyncedCount: 0, warnings: [] },
      stocks: [
        stock("2330", "上市", 2120),
        stock("2317", "上市", 223),
        stock("6488", "上櫃", 532),
        stock("6918", "上櫃", 77.1),
      ],
    },
  };
  state.summary = {
    updatedAt: state.all.updatedAt,
    tradeDateRoc: "1151228",
    dataHealth: {
      status: "healthy", tradeDate: "2026-12-28", totalSecurities: 4,
      intradaySyncedCount: 0, warnings: [],
      sources: {
        twseQuotes: { dataDate: "2026-12-28", sourceTradeDate: "2026-12-28" },
        tpexQuotes: { dataDate: "2026-12-28", sourceTradeDate: "2026-12-28" },
      },
    },
    taiex: {
      price: 37870.34, change: -169.68, changePct: -0.45,
      candles: [{ time: "2026-12-28", open: 38000, high: 38220, low: 37208, close: 37870.34 }],
    },
    picks: { alphaBuy: clone(state.all.stocks) },
    screen: { potential: clone(state.all.stocks), quality: [] },
  };
  state.book = {
    startCash: 300000, cash: 270000, asOf: "2026-12-28", lastTradeDate: "2026-12-28",
    taiexBase: 37000, trades: [{ code: "2330", side: "買進" }],
    holdings: [{ code: "2330", shares: 10, cost: 21000, price: 2120, marketValue: 21200 }],
    hourlyNav: [],
  };
  const base = { 2330: 2120, 2317: 223, 6488: 532, 6918: 77.1 };
  function priceOf(code) {
    if (code === "2330") return state.price;
    if (code === "2317") return 224;
    if (code === "6488") return 578;
    return base[code];
  }
  function tp() {
    const s = new RealDate(clock + 8 * 3600000).toISOString();
    return { d: s.slice(0, 10).replace(/-/g, ""), t: s.slice(11, 19) };
  }
  const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json" },
  });

  const store = require(path.join(dir, "api", "_lib", "intraday-store.js"));
  store.readOverlay = async (opts) => {
    if (state.storageFail) {
      if (opts && opts.strict) throw new Error("storage unavailable");
      return null;
    }
    return clone(state.overlay);
  };
  store.writeOverlay = async (payload) => {
    if (state.writeFail) throw new Error("write failed");
    state.writes++;
    state.overlay = clone(payload);
  };

  global.Date = FakeDate;
  process.chdir(dir);
  global.fetch = async (input) => {
    const url = new URL(String(input));
    let source;
    if (url.hostname === "tw.stock.yahoo.com") source = "taiwanyahoo";
    else if (url.hostname === "mis.twse.com.tw") source = "mis";
    else if (url.hostname.includes("finance.yahoo.com")) source = "spark";
    else throw new Error("unexpected network request");
    state.calls.push(source);

    const symbols = source === "taiwanyahoo"
      ? decodeURIComponent((url.pathname.split(";").find((p) => p.startsWith("tickerStr=")) || "tickerStr=").slice(10)).split(",")
      : source === "spark"
      ? (url.searchParams.get("symbols") || "").split(",")
      : (url.searchParams.get("ex_ch") || "").split("|");

    if (state.portfolioOutage && source === "mis") {
      return json({}, 503);
    }
    if (state.portfolioOutage && source === "taiwanyahoo" && symbols.includes("^TWII")) {
      if (state.mode === "allfail") return json({}, 503);
      return json([{ symbol: "^TWII", price: "38528.31", previousClose: "37870.34",
        openPrice: "38230.33", dayHigh: "38591.69", dayLow: "38116.57",
        regularMarketTime: String(Math.floor(clock / 1000)) }]);
    }
    if (source === "mis" && symbols.length <= 3 && symbols[0] === "tse_t00.tw") {
      const p = tp();
      return json({ msgArray: [
        { c: "t00", z: "38164.11", y: "37870.34", o: "38230.33", h: "38353.99", l: "38116.57", d: p.d, t: p.t },
        { c: "2330", z: String(state.price), y: "2120", o: "2150", h: "2155", l: "2120", v: "100", d: p.d, t: p.t },
      ] });
    }

    if (state.mode === "allfail") return json({}, 503);
    if (source === "taiwanyahoo" && state.failFirstBatch) {
      state.failFirstBatch = false;
      return json({}, 500);
    }
    if (state.mode === "stale") {
      // Keep reading below and return yesterday's quotes from every provider.
    } else if (state.mode !== source && !(state.mode === "partial" && source === "taiwanyahoo")) {
      return json({}, 503);
    }

    const stale = state.mode === "stale";
    const ts = stale ? Math.floor(Date.parse("2026-12-28T13:30:00+08:00") / 1000) : Math.floor(clock / 1000);
    const p = stale ? { d: "20261228", t: "13:30:00" } : tp();
    const codes = symbols.map((s) => source === "mis"
      ? s.replace(/^(tse|otc)_/, "").replace(/\.tw$/, "")
      : s.replace(/\.(TW|TWO)$/, "")).filter((c) => base[c]);
    const selected = state.mode === "partial" ? codes.filter((c) => c === "2330") : codes;

    if (source === "taiwanyahoo") {
      return json(selected.map((c) => {
        const untraded = c === "6918";
        const price = stale || untraded ? base[c] : priceOf(c);
        return {
          symbol: c + (["6488", "6918"].includes(c) ? ".TWO" : ".TW"),
          price: String(price), previousClose: String(base[c]),
          change: String(price - base[c]),
          changePercent: ((price - base[c]) / base[c] * 100).toFixed(2) + "%",
          volume: untraded ? "0" : "120000",
          openPrice: untraded ? "0.00" : String(base[c]),
          turnoverK: untraded ? "0" : "27000",
          regularMarketTime: String(untraded ? Math.floor(Date.parse("2026-12-28T13:30:00+08:00") / 1000) : ts),
        };
      }));
    }
    if (source === "spark") {
      const out = {};
      for (const c of selected) {
        const price = stale ? base[c] : priceOf(c);
        out[c + (["6488", "6918"].includes(c) ? ".TWO" : ".TW")] = {
          timestamp: stale && state.emptySpark ? [] : [ts],
          fulldayPrice: price, previousClose: base[c],
          fulldayChange: price - base[c],
          fulldayChangePercent: (price - base[c]) / base[c] * 100,
        };
      }
      return json(out);
    }
    return json({ msgArray: selected.map((c) => {
      const untraded = c === "6918";
      const price = stale ? base[c] : priceOf(c);
      return {
        c, d: p.d, t: p.t, z: "-", y: String(base[c]),
        o: untraded ? "-" : String(base[c]),
        h: untraded ? "-" : String(price),
        l: untraded ? "-" : String(base[c]),
        v: untraded ? "0" : "120",
        b: String(base[c]) + "_", a: String(price) + "_",
        ...(untraded ? {} : { trade: { z: String(price), t: p.t } }),
      };
    }) });
  };

  function saveFiles() {
    for (const [name, value] of [["all_stocks.json", state.all], ["market_summary.json", state.summary], ["ai_team_book.json", state.book]]) {
      fs.writeFileSync(path.join(dir, "data", name), JSON.stringify(value));
    }
  }
  saveFiles();
  const handler = require(path.join(dir, "api", "intraday-tick.js"));
  const lamp = require(path.join(dir, "assets", "data-lamp.js"));

  async function call(query = {}) {
    let status = 200, body;
    const res = {
      setHeader() {},
      status(code) { status = code; return this; },
      json(value) { body = clone(value); return this; },
    };
    await handler({ method: "GET", query }, res);
    return { status, body };
  }
  t.after(() => {
    global.Date = oldDate;
    global.fetch = oldFetch;
    process.chdir(oldCwd);
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(dir + path.sep)) delete require.cache[key];
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    state, call, lamp, saveFiles,
    setTime(iso) { clock = Date.parse(iso); },
    now() { return new Date(clock); },
    legacyOverlay() {
      state.overlay = {
        savedAt: "2026-12-29 09:04 (台灣時間)",
        fullMarketUpdatedAt: "2026-12-29 09:04 (台灣時間)",
        book: clone(state.book),
        summary: { ...clone(state.summary), updatedAt: "2026-12-29 09:04 (台灣時間)" },
        quotes: Object.fromEntries(Object.keys(base).map((c) => [c, {
          code: c, price: base[c], prevClose: base[c], change: 0, changePct: 0, date: "", time: "",
        }])),
      };
    },
  };
}

const byCode = (all, code) => all.stocks.find((s) => s.code === code);

test("開盤後舊的無日期疊加資料立即失效，自動改用今天上市與上櫃報價", async (t) => {
  const f = fixture(t);
  f.legacyOverlay();
  const all = (await f.call({ read: "all" })).body;
  assert.equal(byCode(all, "2330").price, 2125);
  assert.equal(byCode(all, "2317").price, 224);
  assert.equal(byCode(all, "6488").price, 578);
  assert.equal(all.dataHealth.tradeDate, "2026-12-29");
  assert.equal(all.tradeDateRoc, "1151229");
  assert.equal(all.dataHealth.status, "healthy");
  assert.equal(all.dataHealth.intradaySyncedCount, 4);
  assert.equal(byCode(all, "6918").volLots, 0);
  assert.equal(byCode(all, "6918").changePct, 0);
  assert.equal(byCode(all, "2330").totalScore, 80);
  assert.deepEqual(byCode(all, "2330").screenPassed, ["profitQuality"]);
  const sum = (await f.call({ read: "summary" })).body;
  assert.equal(sum.screen.potential[0].price, 2125);
  assert.equal(sum.dataHealth.tradeDate, "2026-12-29");
  const book = (await f.call({ read: "book" })).body;
  assert.deepEqual(book.trades, f.state.book.trades);

  f.setTime("2026-12-29T09:15:00+08:00");
  f.state.price = 2140;
  await f.call();
  const next = (await f.call({ read: "all" })).body;
  assert.equal(byCode(next, "2330").price, 2140);
  assert.match(next.dataHealth.fullMarketUpdatedAt, /2026-12-29 09:15/);
  const sum2 = (await f.call({ read: "summary" })).body;
  assert.equal(Math.round((sum2.taiex.price - sum2.taiex.change) * 100) / 100, 37870.34);
});

test("部分批次失敗會重試，成功後不遺失任何市場", async (t) => {
  const f = fixture(t);
  f.state.failFirstBatch = true;
  await f.call();
  const all = (await f.call({ read: "all" })).body;
  assert.equal(byCode(all, "2330").price, 2125);
  assert.equal(byCode(all, "6488").price, 578);
  assert.equal(all.dataHealth.status, "healthy");
  assert.ok(f.state.calls.filter((c) => c === "taiwanyahoo").length >= 2);
});

for (const mode of ["mis", "spark"]) {
  test("主要全市場來源失敗時改用備援：" + mode, async (t) => {
    const f = fixture(t);
    f.state.mode = mode;
    await f.call();
    const all = (await f.call({ read: "all" })).body;
    assert.equal(byCode(all, "2330").price, 2125);
    assert.equal(byCode(all, "6488").price, 578);
    assert.equal(all.dataHealth.tradeDate, "2026-12-29");
    assert.equal(all.dataHealth.status, "healthy");
  });
}

test("所有來源回傳昨日行情時不更新行情時間、不顯示正常，恢復後馬上重試", async (t) => {
  const f = fixture(t);
  f.state.mode = "stale";
  f.state.emptySpark = true;
  await f.call();
  let all = (await f.call({ read: "all" })).body;
  let sum = (await f.call({ read: "summary" })).body;
  assert.equal(byCode(all, "2330").price, 2120);
  assert.equal(all.dataHealth.tradeDate, "2026-12-28");
  assert.notEqual(all.dataHealth.status, "healthy");
  assert.notEqual(sum.dataHealth.status, "healthy");
  assert.notEqual(all.updatedAt, "2026-12-29 09:04 (台灣時間)");
  const lamp = f.lamp.evaluateFreshness({
    now: f.now(), dataHealth: sum.dataHealth,
    fullMarketAt: sum.updatedAt, liveAt: "2026-12-29 09:04:00",
    closeLamp: { ok: true },
  });
  assert.equal(lamp.ok, false);

  f.state.mode = "taiwanyahoo";
  f.setTime("2026-12-29T09:05:00+08:00");
  await f.call();
  all = (await f.call({ read: "all" })).body;
  assert.equal(byCode(all, "2330").price, 2125);
  assert.equal(all.dataHealth.status, "healthy");
});

test("稍後全部失敗會保留今天最後有效價格，超過期限轉為過期", async (t) => {
  const f = fixture(t);
  await f.call();
  f.state.mode = "allfail";
  f.setTime("2026-12-29T09:30:00+08:00");
  await f.call();
  const all = (await f.call({ read: "all" })).body;
  assert.equal(byCode(all, "2330").price, 2125);
  assert.equal(all.dataHealth.status, "stale");
  assert.match(all.dataHealth.fullMarketUpdatedAt, /09:04/);

  f.state.mode = "partial";
  f.setTime("2026-12-29T09:31:00+08:00");
  f.state.price = 2130;
  await f.call();
  const partial = (await f.call({ read: "all" })).body;
  assert.equal(byCode(partial, "2330").price, 2130);
});

test("每天排程寫入較晚的舊收盤檔不能蓋掉今天盤中報價；正式收盤資料可接手", async (t) => {
  const f = fixture(t);
  await f.call();
  f.setTime("2026-12-29T09:06:00+08:00");
  f.state.all.updatedAt = "2026-12-29 09:05:50 (台灣時間)";
  f.state.summary.updatedAt = f.state.all.updatedAt;
  f.saveFiles();
  let all = (await f.call({ read: "all" })).body;
  assert.equal(byCode(all, "2330").price, 2125);

  f.setTime("2026-12-29T15:40:00+08:00");
  f.state.all.updatedAt = "2026-12-29 15:35:00 (台灣時間)";
  f.state.all.tradeDateRoc = "1151229";
  f.state.all.dataHealth.tradeDate = "2026-12-29";
  f.state.all.stocks[0].price = 2135;
  f.state.summary.updatedAt = f.state.all.updatedAt;
  f.state.summary.tradeDateRoc = "1151229";
  f.state.summary.dataHealth.tradeDate = "2026-12-29";
  f.state.summary.dataHealth.sources.twseQuotes = { dataDate: "2026-12-29", sourceTradeDate: "2026-12-29" };
  f.state.summary.dataHealth.sources.tpexQuotes = { dataDate: "2026-12-29", sourceTradeDate: "2026-12-29" };
  f.saveFiles();
  all = (await f.call({ read: "all" })).body;
  assert.equal(byCode(all, "2330").price, 2135);

  f.setTime("2026-12-30T08:40:00+08:00");
  all = (await f.call({ read: "all" })).body;
  assert.equal(byCode(all, "2330").price, 2135);
  assert.equal(all.dataHealth.status, "healthy");
});

test("雲端儲存讀取失敗時不可覆蓋原有模擬組合", async (t) => {
  const f = fixture(t);
  f.state.storageFail = true;
  const result = await f.call();
  assert.equal(f.state.writes, 0);
  assert.ok(result.status >= 500);
});


test("沒有排程時讀取投資組合也會自動估價，官方中斷使用全市場備援", async (t) => {
  const f = fixture(t, "2026-12-29T09:21:00+08:00");
  f.legacyOverlay();
  f.state.portfolioOutage = true;
  const book = (await f.call({ read: "book" })).body;
  assert.match(book.pricedAt, /2026-12-29 09:21/);
  assert.equal(book.holdings[0].price, 2125);
  assert.equal(book.taiex, 38528.31);
  assert.equal(book.priceStatus, "fresh");
  assert.equal(book.cash, f.state.book.cash);
  assert.deepEqual(book.trades, f.state.book.trades);
  assert.equal(book.holdings[0].shares, 10);

  f.setTime("2026-12-29T09:25:00+08:00");
  f.state.price = 2140;
  const next = (await f.call({ read: "book" })).body;
  assert.equal(next.holdings[0].price, 2140);
  assert.match(next.pricedAt, /2026-12-29 09:25/);

  f.setTime("2026-12-29T09:40:00+08:00");
  f.state.mode = "allfail";
  const delayed = (await f.call({ read: "book" })).body;
  assert.equal(delayed.priceStatus, "delayed");
  assert.match(delayed.pricedAt, /2026-12-29 09:25/);
  assert.equal(delayed.holdings[0].price, 2140);
  assert.deepEqual(delayed.trades, f.state.book.trades);
});


test("摘要中的供應鏈台股也套用今日盤中報價，不改動美股報價", async (t) => {
  const f = fixture(t);
  f.state.summary.usSupplyChain = {
    themes: [{ name: "測試", stocks: [{ code: "2330", name: "台積電", price: 2120, changePct: 0 }] }],
    usLeaders: [{ symbol: "TSM", price: 180 }],
  };
  f.saveFiles();
  const summary = (await f.call({ read: "summary" })).body;
  assert.equal(summary.usSupplyChain.themes[0].stocks[0].price, 2125);
  assert.equal(summary.usSupplyChain.themes[0].stocks[0].quoteDate, "2026-12-29");
  assert.equal(summary.usSupplyChain.usLeaders[0].price, 180);
});
