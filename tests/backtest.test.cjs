const test = require("node:test");
const assert = require("node:assert/strict");
const handler = require("../api/stock");
const { runStrategyBacktest, completedDailyBars } = handler;

function data(length) {
  const bars = Array.from({ length }, (_, i) => ({
    time: new Date(Date.UTC(2020, 0, i + 1)).toISOString().slice(0, 10),
    open: 100,
    close: 100,
    volume: 1000,
  }));
  const ma = Array(length).fill(101);
  const rsi = Array(length).fill(55);
  return { bars, ma, rsi };
}
test("signals at close, skips non-executable open, and fills later valid opens with costs", () => {
  const { bars, ma, rsi } = data(27);
  bars[19].close = 102;       // buy signal
  bars[20].open = 50;
  bars[20].volume = 0;      // suspension/no volume
  bars[21].open = 60;
  bars[21].hasReportedOpen = false; // provider's chart placeholder, not a reported open
  bars[22].open = 109;       // gap: execution is not at 102
  ma[22] = 99;              // no exit yet
  bars[23].close = 95;       // exit signal
  bars[24].open = 83;        // gap: execution is not at 95
  const result = runStrategyBacktest(bars, ma, rsi);
  const [t] = result.tradeLog;
  assert.equal(result.trades, 1);
  assert.equal(t.entrySignalDate, bars[19].time);
  assert.equal(t.entryDate, bars[22].time);
  assert.equal(t.entryPrice, 109);
  assert.equal(t.exitSignalDate, bars[23].time);
  assert.equal(t.exitDate, bars[24].time);
  assert.equal(t.exitPrice, 83);
  const expected = (83 * 0.999 * (1 - 0.001425 - 0.003)) / (109 * 1.001 * 1.001425) - 1;
  assert.equal(t.netReturnPct, Math.round(expected * 10000) / 100);
  assert.ok(t.grossReturnPct > t.netReturnPct);
  assert.equal(result.totalReturnPct, t.netReturnPct);
  assert.ok(result.maxDrawdownPct < 0);
  assert.ok(result.benchmarkGrossReturnPct > t.grossReturnPct);
  assert.ok(result.sampleWarning);
});
test("unfilled order on the last bar remains pending without a fictitious same-bar fill", () => {
  const { bars, ma, rsi } = data(23);
  bars[22].close = 103;
  const result = runStrategyBacktest(bars, ma, rsi);
  assert.equal(result.trades, 0);
  assert.equal(result.openPosition, null);
  assert.deepEqual(result.pendingOrder, { side: "buy", date: bars[22].time });
});
test("open trade marked net of indicative sale costs, not counted as a win or completed trade", () => {
  const { bars, ma, rsi } = data(25);
  bars[19].close = 102;
  for (let i = 20; i < bars.length; i++) ma[i] = 98;
  bars[24].close = 110;
  const result = runStrategyBacktest(bars, ma, rsi, { sellTaxPct: 0.1 });
  assert.equal(result.trades, 0);
  assert.equal(result.winCount, 0);
  assert.equal(result.openPosition.markDate, bars[24].time);
  assert.equal(result.grossReturnPct, 10);
  assert.ok(result.netReturnPct < 10);
  assert.equal(result.costs.sellTaxPct, 0.1);
});
test("twentieth trading-session close signals the time exit for the next opening", () => {
  const { bars, ma, rsi } = data(44);
  bars[19].close = 102;
  for (let i = 20; i < bars.length; i++) {
    ma[i] = 99; rsi[i] = 75;
  }
  bars[25].volume = 0; // not a held trading session
  const [trade] = runStrategyBacktest(bars, ma, rsi).tradeLog;
  assert.equal(trade.exitSignalDate, bars[40].time);
  assert.equal(trade.exitDate, bars[41].time);
  assert.equal(trade.holdDays, 20);
});
test("Taipei cutoff excludes a potentially incomplete bar before 14:00", () => {
  const bars = [{ time: "2026-12-01" }, { time: "2026-12-02" }, { time: "2026-12-03" }];
  assert.equal(completedDailyBars(bars, new Date("2026-12-02T05:59Z")).length, 1);
  assert.equal(completedDailyBars(bars, new Date("2026-12-02T06:00Z")).length, 2);
});
test("API displays weekly chart while using separate completed daily bars for backtest", async (t) => {
  const orig = global.fetch;
  t.after(() => { global.fetch = orig; });
  const { bars } = data(240);
  const seen = [];
  global.fetch = async (input) => {
    const url = new URL(input);
    if (url.hostname === "mis.twse.com.tw") return { ok: false };
    const range = url.searchParams.get("range");
    if (range && range !== "5d") seen.push(range);
    const series = range === "5y" ? bars.slice(0, 60) : bars;
    return { ok: true, json: async () => ({ chart: { result: [{
      timestamp: series.map((c) => Date.parse(c.time) / 1000), meta: { currency: "TWD" },
      indicators: { quote: [{
        open: series.map((c) => c.open), high: series.map((c) => c.close),
        low: series.map((c) => c.close), close: series.map((c) => c.close),
        volume: series.map((c) => c.volume),
      }] },
    }] } }) };
  };
  let code, payload;
  await handler({ query: { code: "2330", timeframe: "1w" } }, {
    setHeader() {},
    status(x) { code = x; return this; },
    json(x) { payload = x; return this; },
  });
  assert.equal(code, 200);
  assert.equal(payload.effectiveTimeframe, "1w");
  assert.deepEqual(seen, ["5y", "1y"]);
  assert.equal(payload.backtest.period.bars, 240);
  assert.ok(payload.candles.length < 60);
});
test("API live quote changes chart closes but cannot pollute daily backtest inputs", async (t) => {
  const orig = global.fetch;
  t.after(() => { global.fetch = orig; });
  const { bars } = data(60);
  const last = bars.at(-1);
  global.fetch = async (input) => {
    const url = new URL(input);
    if (url.hostname === "mis.twse.com.tw") {
      const now = new Date(Date.now() + 8 * 3600000).toISOString();
      return new Response(JSON.stringify({ msgArray: [{
        c: "2330", z: "999", o: "100", y: "100", h: "999", l: "100",
        d: now.slice(0, 10).replaceAll("-", ""), t: now.slice(11, 19), v: "2",
      }] }));
    }
    const selector = (fn) => bars.map(fn);
    return { ok: true, json: async () => ({ chart: { result: [{
      timestamp: selector((c) => Date.parse(c.time) / 1000), meta: { currency: "TWD" },
      indicators: { quote: [{
        open: selector((c) => c.open), high: selector((c) => c.close),
        low: selector((c) => c.close), close: selector((c) => c.close),
        volume: selector((c) => c.volume),
      }] },
    }] } }) };
  };
  let payload;
  await handler({ query: { code: "2330" } }, {
    setHeader() {},
    status(code) { assert.equal(code, 200); return this; },
    json(x) { payload = x; return this; },
  });
  assert.equal(payload.candles.at(-1).close, 999);
  assert.equal(payload.backtest.benchmarkGrossReturnPct, 0);
});
