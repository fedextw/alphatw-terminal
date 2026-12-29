const fs = require("fs");
const path = require("path");
const { resolveYahooPrevClose, snapshotPrevClose, taipeiYmd, quoteStampMs } = require("./_lib/quote-session");
const Lamp = require("../assets/data-lamp.js");

const YF_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "application/json",
};

function loadPublishedSummary() {
  try {
    const file = path.join(process.cwd(), "data", "market_summary.json");
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  return null;
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function roundPrice(n) {
  const v = Number(n) || 0;
  if (v >= 500) return Math.round(v * 10) / 10;
  return Math.round(v * 100) / 100;
}

function toTaipeiDate(unixSec) {
  const d = new Date((unixSec + 8 * 3600) * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function calcSMA(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = round2(sum / period);
  }
  return out;
}

function calcEMA(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcRSISeries(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : round2(100 - 100 / (1 + avgGain / avgLoss));
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : round2(100 - 100 / (1 + avgGain / avgLoss));
  }
  return out;
}

function calcMACD(closes) {
  if (closes.length < 30) {
    return { dif: 0, dea: 0, hist: 0, prevHist: 0, signal: "資料不足" };
  }
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  const difSeries = closes.map((_, i) => ema12[i] - ema26[i]);
  const deaSeries = calcEMA(difSeries, 9);
  const last = closes.length - 1;
  const dif = round2(difSeries[last]);
  const dea = round2(deaSeries[last]);
  const hist = round2(difSeries[last] - deaSeries[last]);
  const prevHist = round2(difSeries[last - 1] - deaSeries[last - 1]);

  let signal = "中性整理";
  if (hist > 0 && prevHist <= 0) signal = "多頭黃金交叉";
  else if (hist < 0 && prevHist >= 0) signal = "空頭死亡交叉";
  else if (hist > 0 && dif > 0) signal = "零軸上多頭續強";
  else if (hist > 0) signal = "空方收斂轉強";
  else if (hist < 0 && dif < 0) signal = "零軸下空頭弱勢";
  else signal = "高檔動能趨緩";

  return { dif, dea, hist, prevHist, signal };
}

function calcATR(candles, period = 14) {
  if (candles.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = candles[i - 1].close;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  return slice.reduce((a, b) => a + b, 0) / Math.max(slice.length, 1);
}

// Simulation assumptions, not a quote for the user's broker or a statutory rate.
const BACKTEST_DEFAULTS = Object.freeze({
  buyFeePct: 0.1425,
  sellFeePct: 0.1425,
  sellTaxPct: 0.3,
  slippagePerSidePct: 0.1,
});

function completedDailyBars(candles, now = new Date()) {
  // Daily Yahoo bars may still be partial during the trading session. Never use the
  // live MIS merge here. Leave a post-close buffer for the upstream daily feed.
  const local = new Date(now.getTime() + 8 * 3600 * 1000);
  const today = local.toISOString().slice(0, 10);
  const ready = local.getUTCHours() >= 14;
  return candles.filter((c) => c.time < today || (ready && c.time === today));
}

/**
 * Evaluate signals on completed daily closes, execute at a later eligible open.
 * Position sizing: 100% of simulated equity per trade, fractional units allowed.
 * An open trade is marked at the last close with estimated sale costs, not counted
 * as a completed trade. Drawdown is observed at fills and daily closes only.
 */
function runStrategyBacktest(candles, ma20Arr, rsiArr, assumptions = {}) {
  const costs = { ...BACKTEST_DEFAULTS, ...assumptions };
  const buyFee = costs.buyFeePct / 100;
  const sellFee = costs.sellFeePct / 100;
  const sellTax = costs.sellTaxPct / 100;
  const slip = costs.slippagePerSidePct / 100;
  const validPrice = (x) => Number.isFinite(x) && x > 0;
  const tradable = (c) => c.hasReportedOpen !== false && validPrice(c.open) && c.volume > 0;
  const closeAvailable = (c) => validPrice(c.close) && c.volume > 0;
  const entryCashPerShare = (px) => px * (1 + slip) * (1 + buyFee);
  const exitCashPerShare = (px) => px * (1 - slip) * (1 - sellFee - sellTax);
  const metrics = (entry, exit) => {
    const gross = exit / entry;
    const net = exitCashPerShare(exit) / entryCashPerShare(entry);
    return { gross, net };
  };
  const pct = (multiplier) => round2((multiplier - 1) * 100);
  const trades = [];
  const rawReturns = [];
  let pending = null, position = null;
  let netCash = 1, grossCash = 1, peak = 1, maxDrawdown = 0;
  let mark = null;
  let tradedSessions = 0;
  const firstSignalIdx = 19;
  const observe = (equity) => {
    peak = Math.max(peak, equity);
    maxDrawdown = Math.min(maxDrawdown, (equity / peak - 1) * 100);
  };

  for (let i = firstSignalIdx; i < candles.length; i++) {
    const c = candles[i];
    // Evaluate pending orders before using any information from today's close.
    if (tradable(c) && pending) {
      if (pending.side === "buy") {
        position = { entry: c.open, entryDate: c.time, entrySignalDate: pending.date, session: tradedSessions };
        observe(netCash * metrics(position.entry, c.open).net);
      } else {
        const m = metrics(position.entry, c.open);
        netCash *= m.net;
        grossCash *= m.gross;
        observe(netCash);
        rawReturns.push((m.net - 1) * 100);
        trades.push({
          entryDate: position.entryDate, exitDate: c.time, entrySignalDate: position.entrySignalDate,
          exitSignalDate: pending.date, holdDays: tradedSessions - position.session,
          entryPrice: position.entry, exitPrice: c.open,
          entryFillPrice: round2(position.entry * (1 + slip)), exitFillPrice: round2(c.open * (1 - slip)),
          returnPct: pct(m.net), grossReturnPct: pct(m.gross), netReturnPct: pct(m.net),
          // Cost drag in percentage points of return (not a broker commission rate).
          costPct: round2((m.gross - m.net) * 100),
          costsPerShare: {
            buyFee: round2(position.entry * (1 + slip) * buyFee),
            sellFee: round2(c.open * (1 - slip) * sellFee),
            sellTax: round2(c.open * (1 - slip) * sellTax),
            slippage: round2((position.entry + c.open) * slip),
          },
          exitReason: pending.reason,
        });
        position = null;
        mark = null;
      }
      pending = null;
    }
    if (closeAvailable(c)) tradedSessions++;
    if (position && closeAvailable(c)) {
      mark = { date: c.time, price: c.close };
      observe(netCash * metrics(position.entry, mark.price).net);
    }
    if (pending || !closeAvailable(c)) continue;
    const ma20 = ma20Arr[i], rsi = rsiArr[i];
    if (!position && Number.isFinite(ma20) && Number.isFinite(rsi) && c.close > ma20 && rsi >= 50 && rsi <= 70) {
      pending = { side: "buy", date: c.time };
    } else if (position) {
      const reason = Number.isFinite(ma20) && c.close < ma20 ? "收盤跌破 MA20" :
        tradedSessions - position.session >= 20 ? "持有滿 20 個交易日" : null;
      if (reason) pending = { side: "sell", date: c.time, reason };
    }
  }

  const totalTrades = trades.length;
  const winCount = rawReturns.filter((r) => r > 0).length;
  const openMetrics = position && mark ? metrics(position.entry, mark.price) : null;
  const netReturnPct = pct(netCash * (openMetrics?.net ?? 1));
  const grossReturnPct = pct(grossCash * (openMetrics?.gross ?? 1));
  const benchmarkStart = candles.slice(firstSignalIdx + 1).find(tradable);
  const benchmarkEnd = candles.findLast(closeAvailable);
  const benchmark = benchmarkStart && benchmarkEnd && benchmarkStart.time <= benchmarkEnd.time
    ? metrics(benchmarkStart.open, benchmarkEnd.close) : null;
  return {
    ruleSummary: "日線收盤站上 MA20 且 RSI 50～70 產生買進訊號；收盤跌破 MA20 或持有滿 20 個交易日產生出場訊號。",
    executionNote: "訊號於收盤確認，下一個具有有效開盤價與成交量的交易日開盤模擬成交。未平倉以最後收盤估算，含假設賣出成本；基準同標的買入持有。未模擬漲跌停排隊、未計現金配息，回撤僅按成交與收盤估算。",
    costs,
    period: { start: candles[firstSignalIdx + 1]?.time ?? null, end: candles.at(-1)?.time ?? null, bars: candles.length },
    trades: totalTrades, winCount, winRate: totalTrades ? round2((winCount / totalTrades) * 100) : 0,
    avgReturnPct: totalTrades ? round2(rawReturns.reduce((a, b) => a + b, 0) / totalTrades) : 0,
    totalReturnPct: netReturnPct, netReturnPct, grossReturnPct,
    benchmarkNetReturnPct: benchmark ? pct(benchmark.net) : null,
    benchmarkGrossReturnPct: benchmark ? pct(benchmark.gross) : null,
    maxDrawdownPct: round2(maxDrawdown),
    bestTradePct: totalTrades ? round2(Math.max(...rawReturns)) : 0,
    worstTradePct: totalTrades ? round2(Math.min(...rawReturns)) : 0,
    sampleWarning: candles.length < 21 ? "可用日線不足，尚無可回測區間" :
      totalTrades < 10 ? "已完成交易少於 10 筆，樣本不足，請勿以勝率下結論" : null,
    openPosition: openMetrics ? { entryDate: position.entryDate, entryPrice: position.entry,
      entrySignalDate: position.entrySignalDate, markDate: mark.date, markPrice: mark.price,
      grossReturnPct: pct(openMetrics.gross), netReturnPct: pct(openMetrics.net) } : null,
    pendingOrder: pending,
    tradeLog: trades,
    recentTrades: trades.slice(-5).reverse(),
  };
}

const TIMEFRAME_CONFIG = {
  "15m": { label: "15分K", range: "5d", interval: "15m", isIntraday: true },
  "60m": { label: "60分K", range: "1mo", interval: "60m", isIntraday: true },
  "1d": { label: "日K", range: "1y", interval: "1d", isIntraday: false },
  "1w": { label: "週K", range: "5y", interval: "1d", isIntraday: false, aggregate: "week" },
  "1m": { label: "月K", range: "15y", interval: "1mo", isIntraday: false, aggregate: "month" },
};

function toTaipeiDateTimeLabel(unixSec) {
  const d = new Date((unixSec + 8 * 3600) * 1000);
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${m}-${day} ${hh}:${mi}`;
}

function getWeekMondayIso(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay(); // 0=Sun..6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diff);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function aggregateWeeklyCandles(dailyCandles) {
  const buckets = new Map();
  for (const c of dailyCandles) {
    const wkKey = getWeekMondayIso(c.time);
    const cur = buckets.get(wkKey);
    if (!cur) {
      buckets.set(wkKey, {
        time: c.time,
        weekStart: wkKey,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume || 0,
      });
    } else {
      cur.time = c.time; // Latest trading day in that week
      cur.high = round2(Math.max(cur.high, c.high));
      cur.low = round2(Math.min(cur.low, c.low));
      cur.close = c.close;
      cur.volume = Math.round((cur.volume || 0) + (c.volume || 0));
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time.localeCompare(b.time));
}

function aggregateMonthlyCandles(rawCandles) {
  const buckets = new Map();
  for (const c of rawCandles) {
    const ym = String(c.time).slice(0, 7); // YYYY-MM
    const cur = buckets.get(ym);
    if (!cur) {
      buckets.set(ym, {
        time: `${ym}-01`,
        label: ym,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume || 0,
      });
    } else {
      cur.high = round2(Math.max(cur.high, c.high));
      cur.low = round2(Math.min(cur.low, c.low));
      cur.close = c.close;
      cur.volume = Math.round((cur.volume || 0) + (c.volume || 0));
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time.localeCompare(b.time));
}

async function fetchYahooChart(symbol, timeframe = "1d") {
  const cfg = TIMEFRAME_CONFIG[timeframe] || TIMEFRAME_CONFIG["1d"];
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(
        symbol
      )}?range=${cfg.range}&interval=${cfg.interval}`;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      let resp;
      try {
        resp = await fetch(url, { headers: YF_HEADERS, signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!resp.ok) continue;
      const json = await resp.json();
      const result = json?.chart?.result?.[0];
      const timestamps = result?.timestamp;
      const quote = result?.indicators?.quote?.[0];
      if (!timestamps || !quote || timestamps.length < 5) continue;

      if (cfg.isIntraday) {
        const byTs = new Map();
        for (let i = 0; i < timestamps.length; i++) {
          const close = quote.close?.[i];
          if (close == null || Number.isNaN(close) || close <= 0) continue;
          const open = quote.open?.[i] ?? close;
          const high = quote.high?.[i] ?? Math.max(open, close);
          const low = quote.low?.[i] ?? Math.min(open, close);
          const volume = quote.volume?.[i] ?? 0;
          const rawTs = Math.floor(Number(timestamps[i]));
          // Shift +8h so Lightweight Charts displays Taiwan local time on x-axis
          const twChartTime = rawTs + 8 * 3600;
          byTs.set(twChartTime, {
            time: twChartTime,
            label: toTaipeiDateTimeLabel(rawTs),
            open: round2(open),
            high: round2(high),
            low: round2(low),
            close: round2(close),
            volume: Math.max(0, Math.round(volume)),
          });
        }
        const candles = Array.from(byTs.values()).sort((a, b) => a.time - b.time);
        if (candles.length >= 5) {
          return { symbol, meta: result.meta || {}, candles, isIntraday: true };
        }
      } else {
        const byDate = new Map();
        for (let i = 0; i < timestamps.length; i++) {
          const close = quote.close?.[i];
          if (close == null || Number.isNaN(close) || close <= 0) continue;
          const open = quote.open?.[i] ?? close;
          const high = quote.high?.[i] ?? Math.max(open, close);
          const low = quote.low?.[i] ?? Math.min(open, close);
          const volume = quote.volume?.[i] ?? 0;
          const time = toTaipeiDate(timestamps[i]);
          byDate.set(time, {
            time,
            open: round2(open),
            hasReportedOpen: Number.isFinite(quote.open?.[i]) && quote.open[i] > 0,
            high: round2(high),
            low: round2(low),
            close: round2(close),
            volume: Math.max(0, Math.round(volume)),
          });
        }
        const candles = Array.from(byDate.values()).sort((a, b) =>
          a.time.localeCompare(b.time)
        );
        if (candles.length >= 5) {
          return { symbol, meta: result.meta || {}, candles, isIntraday: false };
        }
      }
    } catch (_) {
      // Try next host
    }
  }
  return null;
}

async function fetchLiveMisTick(code, isOtc, isIndex = false) {
  const ch = isIndex ? "tse_t00.tw" : `${isOtc ? "otc" : "tse"}_${code}.tw`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const resp = await fetch(
      `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(ch)}&json=1&delay=0&_=${Date.now()}`,
      { headers: { ...YF_HEADERS, Referer: "https://mis.twse.com.tw/stock/fibest.jsp" }, signal: ctrl.signal }
    );
    if (!resp.ok) return null;
    const j = await resp.json();
    const row = j?.msgArray?.[0];
    if (!row) return null;
    const num = (v) => {
      if (v == null) return null;
      const s = String(v).trim().replace(/,/g, "");
      if (!s || s === "-" || s === "--") return null;
      const n = Number(s);
      return Number.isFinite(n) && n > 0 ? n : null;
    };
    const book1 = (str) => {
      if (!str) return null;
      for (const p of String(str).split("_")) {
        const n = num(p);
        if (n != null) return n;
      }
      return null;
    };
    const detail = row.trade && typeof row.trade === "object" ? row.trade : {};
    const price = num(row.z) ?? num(detail.z) ?? book1(row.b) ?? book1(row.a) ?? num(row.o);
    const dStr = String(row.d || "").trim();
    if (!price || dStr.length !== 8) return null;
    const isoDate = `${dStr.slice(0, 4)}-${dStr.slice(4, 6)}-${dStr.slice(6, 8)}`;
    return {
      time: isoDate,
      open: round2(num(row.o) ?? price),
      high: round2(num(row.h) ?? price),
      low: round2(num(row.l) ?? price),
      close: round2(price),
      prevClose: round2(num(row.y) ?? price),
      volume: Math.round((Number(String(row.v || "0").replace(/,/g, "")) || 0) * 1000),
      tickTime: String((!num(row.z) && num(detail.z) && detail.t) || row.t || "").trim(),
      quoteSource: "TWSE MIS",
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchStockLiveTick(code, isOtc, isIndex = false) {
  if (!Lamp.isMarketOpen(new Date(), 13 * 60 + 35)) return fetchLiveMisTick(code, isOtc, isIndex);
  // 個股圖表與列表共用同一個逐檔選價流程。
  const quotesHandler = require("./quotes");
  let body = null;
  const query = { includeGlobal: "0" };
  if (isIndex) query.symbols = "";
  else if (isOtc) query.otc = code;
  else query.symbols = code;
  await quotesHandler({ method: "GET", query }, {
    setHeader() {},
    status() { return this; },
    json(value) { body = value; return this; },
  });
  const q = isIndex ? body?.taiex : body?.quotes?.[code];
  if (!q || !(Number(q.price) > 0) || !Number.isFinite(quoteStampMs(q))) return null;
  const d = String(q.date).replace(/-/g, "");
  return {
    time: d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6, 8),
    open: round2(q.open || q.price),
    high: round2(Math.max(q.high || q.price, q.price)),
    low: round2(q.low || q.price),
    close: round2(q.price),
    prevClose: round2(q.prevClose || q.price),
    volume: Math.round((Number(q.volLots) || 0) * 1000),
    tickTime: q.time,
    quoteSource: q.quoteSource || body.source,
    isDelayed: Boolean(q.isDelayed),
  };
}

function mergeDailyLiveTick(candles, liveTick) {
  if (!liveTick || !candles.length) return candles;
  const lastCandle = candles[candles.length - 1];
  if (liveTick.time > lastCandle.time) {
    candles.push({
      time: liveTick.time,
      open: liveTick.open,
      high: Math.max(liveTick.high, liveTick.close),
      low: Math.min(liveTick.low, liveTick.close),
      close: liveTick.close,
      volume: liveTick.volume,
    });
  } else if (liveTick.time === lastCandle.time) {
    lastCandle.close = liveTick.close;
    lastCandle.high = Math.max(lastCandle.high, liveTick.high, liveTick.close);
    lastCandle.low = Math.min(lastCandle.low, liveTick.low, liveTick.close);
    if (liveTick.volume > lastCandle.volume) lastCandle.volume = liveTick.volume;
  }
  return candles;
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0");

  const rawCode = String(req.query.code || "").trim().toUpperCase();
  const isIndex = rawCode === "^TWII" || rawCode === "TAIEX" || rawCode === "T00";
  const code = isIndex ? "^TWII" : rawCode;
  const market = String(req.query.market || "上市").trim();
  const exchange = String(req.query.exchange || market).trim();
  const requestedTf = String(req.query.timeframe || "1d").trim().toLowerCase();
  const chartOnly = req.query.chartOnly === "1";

  if (!isIndex && (!code || !/^[0-9A-Z]{4,6}$/.test(code))) {
    return res.status(400).json({ error: "請提供有效的台股代號（例如 2330、0050 或 ^TWII）" });
  }

  const normalizedTf = TIMEFRAME_CONFIG[requestedTf] ? requestedTf : "1d";
  const pe = Number(req.query.pe || 0);
  const pb = Number(req.query.pb || 0);
  const divYield = Number(req.query.yield || 0);
  const revYoY = Number(req.query.revYoY || 0);
  const isEtf = !isIndex && (market === "ETF" || code.startsWith("00"));
  const isOtc = !isIndex && (exchange === "上櫃" || market === "上櫃");

  const candidates = isIndex
    ? ["^TWII"]
    : isOtc
    ? [`${code}.TWO`, `${code}.TW`]
    : [`${code}.TW`, `${code}.TWO`];

  const liveTickPromise = fetchStockLiveTick(code, isOtc, isIndex);

  let effectiveTf = normalizedTf;
  let fallbackNotice = null;
  let chartData = null;

  for (const sym of candidates) {
    chartData = await fetchYahooChart(sym, effectiveTf);
    if (chartData) break;
  }

  // Graceful fallback to daily (1d) if a shorter or alternative timeframe has insufficient bars
  if (!chartData && effectiveTf !== "1d") {
    const missedLabel = TIMEFRAME_CONFIG[effectiveTf]?.label || effectiveTf;
    effectiveTf = "1d";
    fallbackNotice = `該標的暫無足夠 ${missedLabel} 歷史資料，已自動切換回日K顯示`;
    for (const sym of candidates) {
      chartData = await fetchYahooChart(sym, "1d");
      if (chartData) break;
    }
  }

  if (!chartData) {
    return res.status(404).json({
      error: `查無 ${code} 的 Yahoo Finance 歷史行情（已嘗試 ${candidates.join(", ")}）`,
    });
  }

  const tfMeta = TIMEFRAME_CONFIG[effectiveTf] || TIMEFRAME_CONFIG["1d"];
  const { symbol, meta } = chartData;
  // Keep the original history intact for the backtest: live chart merge mutates.
  let candles = chartData.candles.map((c) => ({ ...c }));
  if (isIndex) {
    const published = loadPublishedSummary()?.taiex?.candles || [];
    if (published.length && candles.length) {
      const have = new Set(candles.map((c) => c.time));
      const lo = candles[0].time;
      const hi = candles[candles.length - 1].time;
      for (const old of published) {
        if (old?.time && old.time > lo && old.time < hi && !have.has(old.time) && Number(old.close) > 0) {
          candles.push({ ...old });
          have.add(old.time);
        }
      }
      candles.sort((a, b) => String(a.time).localeCompare(String(b.time)));
    }
  }
  const liveTick = await liveTickPromise;

  if (!tfMeta.isIntraday) {
    if (tfMeta.aggregate === "week") {
      candles = mergeDailyLiveTick(candles, liveTick);
      candles = aggregateWeeklyCandles(candles);
    } else if (tfMeta.aggregate === "month") {
      candles = aggregateMonthlyCandles(candles);
      if (liveTick && candles.length) {
        const curYm = `${liveTick.time.slice(0, 7)}-01`;
        const lastC = candles[candles.length - 1];
        if (curYm > lastC.time) {
          candles.push({
            time: curYm,
            label: liveTick.time.slice(0, 7),
            open: liveTick.open,
            high: Math.max(liveTick.high, liveTick.close),
            low: Math.min(liveTick.low, liveTick.close),
            close: liveTick.close,
            volume: liveTick.volume,
          });
        } else if (curYm === lastC.time) {
          lastC.close = liveTick.close;
          lastC.high = Math.max(lastC.high, liveTick.high, liveTick.close);
          lastC.low = Math.min(lastC.low, liveTick.low, liveTick.close);
        }
      }
    } else {
      candles = mergeDailyLiveTick(candles, liveTick);
    }
  }

  // Compute MA5 / MA20 / MA60 strictly on the active timeframe's aggregated candles
  const closes = candles.map((c) => c.close);
  const ma5Arr = calcSMA(closes, 5);
  const ma20Arr = calcSMA(closes, 20);
  const ma60Arr = calcSMA(closes, 60);
  const rsiArr = calcRSISeries(closes, 14);

  const enrichedCandles = candles.map((c, i) => ({
    ...c,
    ma5: ma5Arr[i],
    ma20: ma20Arr[i],
    ma60: ma60Arr[i],
  }));

  const last = enrichedCandles[enrichedCandles.length - 1];
  const prev = enrichedCandles[enrichedCandles.length - 2] || last;
  const livePrice = liveTick?.close || last.close;
  const publishedPrev = isIndex
    ? snapshotPrevClose({ summary: loadPublishedSummary(), todayIso: taipeiYmd() })
    : null;
  const yahooPrev = resolveYahooPrevClose({
    meta,
    price: livePrice,
    snapshotPrevClose: publishedPrev,
  });
  const sessionPrev = liveTick?.prevClose || publishedPrev || yahooPrev || prev.close;
  const price = tfMeta.isIntraday ? livePrice : last.close;
  const basis = tfMeta.isIntraday || (isIndex && String(last.time) === taipeiYmd()) ? sessionPrev : prev.close;
  const change = round2(price - basis);
  const changePct = basis ? round2((change / basis) * 100) : 0;

  if (chartOnly || isIndex) {
    return res.status(200).json({
      ok: true,
      code,
      symbol,
      timeframe: normalizedTf,
      effectiveTimeframe: effectiveTf,
      timeframeLabel: tfMeta.label,
      isIntraday: tfMeta.isIntraday,
      fallbackNotice,
      price,
      change,
      changePct,
      quoteTime: liveTick ? liveTick.time + " " + liveTick.tickTime : null,
      quoteSource: liveTick ? liveTick.quoteSource || null : null,
      isDelayed: liveTick ? Boolean(liveTick.isDelayed) : null,
      barCount: enrichedCandles.length,
      candles: enrichedCandles,
    });
  }

  // Backtest always uses independent completed daily history, never the chart
  // range/timeframe or live-merged chart candles.
  const dailyHistory = effectiveTf === "1d" ? chartData.candles :
    (await fetchYahooChart(symbol, "1d"))?.candles ?? [];
  const backtestCandles = completedDailyBars(dailyHistory);
  const backtestCloses = backtestCandles.map((c) => c.close);
  const backtest = runStrategyBacktest(backtestCandles, calcSMA(backtestCloses, 20),
    calcRSISeries(backtestCloses, 14), isEtf ? { sellTaxPct: 0.1 } : {});

  const ma5 = last.ma5 ?? price;
  const ma20 = last.ma20 ?? price;
  const ma60 = last.ma60 ?? ma20;
  const rsi14 = rsiArr[rsiArr.length - 1] ?? 50;
  const macd = calcMACD(closes);
  const atr14 = calcATR(candles, 14);

  const last20 = candles.slice(-20);
  const high20 = round2(Math.max(...last20.map((c) => c.high)));
  const low20 = round2(Math.min(...last20.map((c) => c.low)));
  const pos20Pct =
    high20 > low20 ? round2(((price - low20) / (high20 - low20)) * 100) : 50;

  const last60 = candles.slice(-60);
  const high60 = round2(Math.max(...last60.map((c) => c.high)));
  const low60 = round2(Math.min(...last60.map((c) => c.low)));

  const vol5Slice = candles.slice(-5).map((c) => c.volume).filter((v) => v > 0);
  const avgVol5 =
    vol5Slice.length > 0
      ? vol5Slice.reduce((a, b) => a + b, 0) / vol5Slice.length
      : 1;
  const volRatio = round2(last.volume / Math.max(avgVol5, 1));

  const close5Ago = closes[Math.max(0, closes.length - 6)];
  const close20Ago = closes[Math.max(0, closes.length - 21)];
  const ret5d = close5Ago ? round2(((price - close5Ago) / close5Ago) * 100) : 0;
  const ret20d = close20Ago ? round2(((price - close20Ago) / close20Ago) * 100) : 0;

  const dailyRets = [];
  for (let i = Math.max(1, closes.length - 20); i < closes.length; i++) {
    dailyRets.push(((closes[i] - closes[i - 1]) / closes[i - 1]) * 100);
  }
  const meanRet =
    dailyRets.reduce((a, b) => a + b, 0) / Math.max(dailyRets.length, 1);
  const variance =
    dailyRets.reduce((a, r) => a + (r - meanRet) ** 2, 0) /
    Math.max(dailyRets.length, 1);
  const dailyVolPct = round2(Math.sqrt(variance));

  let scoreValuation = 62;
  if (!isEtf) {
    if (pe >= 6 && pe <= 16) scoreValuation += 22;
    else if (pe > 16 && pe <= 24) scoreValuation += 14;
    else if (pe > 24 && pe <= 35) scoreValuation += 6;
    else if (pe > 50 || pe <= 0) scoreValuation -= 12;
    if (pb > 0 && pb <= 2.2) scoreValuation += 10;
    else if (pb > 2.2 && pb <= 4.0) scoreValuation += 4;
    else if (pb > 7) scoreValuation -= 6;
    if (divYield >= 5) scoreValuation += 8;
    else if (divYield >= 3) scoreValuation += 4;
  } else {
    scoreValuation = divYield >= 5 ? 80 : 72;
  }
  scoreValuation = Math.max(20, Math.min(98, Math.round(scoreValuation)));

  let scoreGrowth = 58;
  if (!isEtf && revYoY !== 0) {
    if (revYoY >= 35) scoreGrowth += 32;
    else if (revYoY >= 15) scoreGrowth += 24;
    else if (revYoY >= 5) scoreGrowth += 14;
    else if (revYoY >= 0) scoreGrowth += 6;
    else if (revYoY <= -20) scoreGrowth -= 18;
    else scoreGrowth -= 8;
  } else {
    const close60Ago = closes[Math.max(0, closes.length - 61)];
    const ret60d = close60Ago ? ((price - close60Ago) / close60Ago) * 100 : 0;
    scoreGrowth = Math.round(62 + Math.max(-20, Math.min(28, ret60d * 1.1)));
  }
  scoreGrowth = Math.max(20, Math.min(98, Math.round(scoreGrowth)));

  let scoreTech = 48;
  if (price > ma5) scoreTech += 10;
  if (price > ma20) scoreTech += 14;
  if (price > ma60) scoreTech += 12;
  if (ma5 > ma20) scoreTech += 8;
  if (ma20 > ma60) scoreTech += 6;
  if (macd.hist > 0) scoreTech += 6;
  else scoreTech -= 4;
  if (rsi14 >= 48 && rsi14 <= 68) scoreTech += 6;
  else if (rsi14 > 78) scoreTech -= 10;
  else if (rsi14 < 28) scoreTech += 4;
  scoreTech = Math.max(20, Math.min(98, Math.round(scoreTech)));

  let scoreMomentum = 54;
  if (ret5d > 3) scoreMomentum += 14;
  else if (ret5d > 0) scoreMomentum += 8;
  else if (ret5d < -5) scoreMomentum -= 12;
  if (ret20d > 8) scoreMomentum += 12;
  else if (ret20d > 0) scoreMomentum += 6;
  else if (ret20d < -10) scoreMomentum -= 10;
  if (volRatio >= 1.3 && changePct >= 0) scoreMomentum += 12;
  else if (volRatio >= 1.0 && changePct >= 0) scoreMomentum += 6;
  else if (volRatio >= 1.5 && changePct < -2) scoreMomentum -= 10;
  scoreMomentum = Math.max(20, Math.min(98, Math.round(scoreMomentum)));

  let scoreDefense = Math.round(92 - dailyVolPct * 9);
  if (divYield >= 5.0) scoreDefense += 10;
  else if (divYield >= 3.0) scoreDefense += 5;
  const drawdown60 = high60 > 0 ? ((price - high60) / high60) * 100 : 0;
  if (drawdown60 < -20) scoreDefense -= 8;
  scoreDefense = Math.max(25, Math.min(98, scoreDefense));

  const totalScore = round2(
    scoreValuation * 0.22 +
      scoreGrowth * 0.22 +
      scoreTech * 0.24 +
      scoreMomentum * 0.17 +
      scoreDefense * 0.15
  );

  let rating = "保守觀望";
  if (totalScore >= 80) rating = "強力買進";
  else if (totalScore >= 70) rating = "偏多買進";
  else if (totalScore >= 58) rating = "區間持有";

  // Defensive Fair Value & Safety-Margin Entry Calculation (combines fundamentals + live MA/ATR)
  let fairValue = price;
  let mosPct = 0.06;
  if (isEtf) {
    const fairMult = divYield >= 5.5 ? 1.02 : divYield >= 3.0 ? 1.0 : 0.99;
    fairValue = roundPrice(price * fairMult);
    mosPct = divYield >= 5.0 ? 0.045 : 0.055;
  } else {
    const anchors = [];
    if (pe > 0) {
      let fairPe = 14;
      if (revYoY >= 30) fairPe += 5;
      else if (revYoY >= 15) fairPe += 3;
      else if (revYoY >= 5) fairPe += 1.5;
      else if (revYoY <= -15) fairPe -= 3;
      fairPe = Math.max(10, Math.min(22, fairPe));
      anchors.push(price * Math.max(0.72, Math.min(1.3, fairPe / pe)));
    }
    if (divYield >= 3.5) {
      anchors.push(price * Math.max(0.85, Math.min(1.25, divYield / 5.0)));
    }
    if (pb > 0) {
      const pbTarget = revYoY >= 15 ? 1.8 : 1.4;
      anchors.push(price * Math.max(0.78, Math.min(1.22, pbTarget / pb)));
    }
    anchors.push(ma20);
    fairValue = roundPrice(anchors.reduce((a, b) => a + b, 0) / anchors.length);
    mosPct = scoreDefense >= 78 ? 0.05 : totalScore >= 72 ? 0.065 : 0.085;
    if (pe > 35 || rsi14 > 75) mosPct = Math.min(0.11, mosPct + 0.02);
  }

  const valStatus =
    price <= fairValue * 0.96
      ? "低估具安全邊際"
      : price <= fairValue * 1.05
      ? "合理估值區間"
      : "偏高宜等回檔";

  const defAnchor = Math.min(price, fairValue, Math.max(ma20, price * 0.94));
  const buyHigh = roundPrice(Math.min(price * 0.995, defAnchor * (1 - mosPct * 0.3)));
  const buyLow = roundPrice(Math.max(low60 * 0.99, defAnchor * (1 - mosPct)));
  const safeBuyLow = buyLow < buyHigh ? buyLow : roundPrice(buyHigh * 0.955);
  const t1Price = buyHigh;
  const t2Price = roundPrice((buyHigh + safeBuyLow) / 2);
  const t3Price = safeBuyLow;

  const rawStop = Math.min(safeBuyLow * 0.955, low20 * 0.97, ma60 * 0.95, price - atr14 * 2.0);
  const stopLoss = roundPrice(
    Math.min(safeBuyLow * 0.955, Math.max(safeBuyLow * 0.88, rawStop))
  );
  const riskUnit = Math.max(price - stopLoss, price * 0.03);
  const targetMult = totalScore >= 78 ? 2.4 : totalScore >= 66 ? 2.0 : 1.7;
  const targetPrice = roundPrice(
    Math.max(high20 * 1.04, fairValue * 1.08, price + riskUnit * targetMult)
  );
  const rrRatio = round2((targetPrice - price) / Math.max(price - stopLoss, 0.01));

  const tranches = [
    { step: 1, ratio: "30%", label: "第 1 批試單", price: t1Price, note: "靠近避險進場上緣建立試單底倉" },
    { step: 2, ratio: "40%", label: "第 2 批支撐加碼", price: t2Price, note: `拉回測試均線支撐（MA20 ${ma20}）承接` },
    { step: 3, ratio: "30%", label: "第 3 批深回檔低接", price: t3Price, note: "安全邊際下緣縮量止穩低接補齊" },
  ];

  const maTrend =
    price > ma5 && ma5 > ma20 && ma20 > ma60
      ? "均線呈現標準多頭排列（股價 > MA5 > MA20 > MA60），中期趨勢強勁偏多。"
      : price > ma20 && price > ma60
      ? "股價穩站月線（MA20）與季線（MA60）之上，中期架構維持多方格局。"
      : price < ma20 && price > ma60
      ? "短線回測月線下方整理，但季線（MA60）仍具中期支撐，觀察縮量止穩訊號。"
      : "股價位於月線與季線之下，技術面偏弱整理，建議等待站回 MA20 再行積極布局。";

  const rsiNote =
    rsi14 >= 75
      ? `RSI(14) 達 ${rsi14} 進入短線超買區，切忌追高，宜待回檔靠近 MA5/MA20 分批承接。`
      : rsi14 >= 50
      ? `RSI(14) 為 ${rsi14}，位於健康多頭動能區，搭配 MACD（${macd.signal}）具續攻條件。`
      : rsi14 <= 32
      ? `RSI(14) 降至 ${rsi14} 接近超賣區，短線具技術性反彈契機，需留意量能是否放大確認。`
      : `RSI(14) 為 ${rsi14}，短線動能中性偏弱，MACD 目前顯示「${macd.signal}」。`;

  const volNote =
    volRatio >= 1.5
      ? `今日量比 ${volRatio}x 明顯放量（${changePct >= 0 ? "價漲量增，法人/主力進駐跡象明顯" : "帶量下殺，短線需防範籌碼鬆動"}）。`
      : volRatio <= 0.7
      ? `今日量比 ${volRatio}x 呈現量縮整理，市場觀望氣氛較濃，待出量表態。`
      : `今日量比 ${volRatio}x 屬溫和健康量能，近 20 日區間位階位於 ${pos20Pct}%。`;

  const actionNote =
    totalScore >= 72
      ? `合理估值參考價 ${fairValue}（${valStatus}），綜合評分 ${totalScore} 分（${rating}）。建議於避險區間 ${safeBuyLow} ~ ${buyHigh} 分 3 批布局（30%/40%/30%），波段目標 ${targetPrice}，跌破 ${stopLoss} 嚴守停損（風報比 ${rrRatio}:1）。`
      : `合理估值參考價 ${fairValue}（${valStatus}），綜合評分 ${totalScore} 分（${rating}）。建議耐心等待回檔至避險區間 ${safeBuyLow} ~ ${buyHigh} 再分批小額試單，嚴格以 ${stopLoss} 作為停損防守線。`;

  return res.status(200).json({
    code,
    symbol,
    timeframe: normalizedTf,
    effectiveTimeframe: effectiveTf,
    timeframeLabel: tfMeta.label,
    isIntraday: tfMeta.isIntraday,
    fallbackNotice,
    currency: meta.currency || "TWD",
    price,
    change,
    changePct,
    indicators: {
      ma5,
      ma20,
      ma60,
      rsi14,
      macd,
      high20,
      low20,
      pos20Pct,
      high60,
      low60,
      volRatio,
      ret5d,
      ret20d,
      dailyVolPct,
      atr14: round2(atr14),
    },
    scores: {
      valuation: scoreValuation,
      growth: scoreGrowth,
      technical: scoreTech,
      momentum: scoreMomentum,
      defense: scoreDefense,
      total: totalScore,
      rating,
    },
    strategy: {
      fairValue,
      valStatus,
      mosPct: round2(mosPct * 100),
      buyLow: safeBuyLow,
      buyHigh,
      buyZone: `${safeBuyLow} ~ ${buyHigh}`,
      defensiveZone: `${safeBuyLow} ~ ${buyHigh}`,
      tranches,
      targetPrice,
      stopLoss,
      rrRatio,
      upsidePct: round2(((targetPrice - price) / Math.max(price, 0.01)) * 100),
      downsidePct: round2(((stopLoss - price) / Math.max(price, 0.01)) * 100),
    },
    backtest,
    diagnosis: {
      maTrend,
      rsiNote,
      volNote,
      actionNote,
    },
    candles: enrichedCandles,
  });
};

// Export pure simulation for deterministic tests without invoking upstream APIs.
module.exports.runStrategyBacktest = runStrategyBacktest;
module.exports.completedDailyBars = completedDailyBars;
