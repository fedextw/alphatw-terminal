"use strict";

const calendar = require("../../assets/data-lamp.js");
const session = require("./quote-session");
const { fetchCnyes } = require("./cnyes-quotes");
const { syncTaiexSummary } = require("./taiex-summary");

const SPARK_BATCH = 20;
const SPARK_CONCURRENCY = 6;
const TAIWAN_BATCH = 100;
const MIS_BATCH = 40;
const WARNING_PREFIX = "盤中全市場：";
const REFRESH_MS = 3 * 60 * 1000;
const STALE_MS = 20 * 60 * 1000;

function stampKey(value) {
  return String(value || "").slice(0, 19);
}

function yahooSymbol(stock) {
  const code = String(stock && stock.code || "").trim();
  if (!code) return "";
  const otc = stock.exchange === "上櫃" || stock.market === "上櫃";
  return code + "." + (otc ? "TWO" : "TW");
}

function exchangeOf(stock) {
  return stock && (stock.exchange === "上櫃" || stock.market === "上櫃") ? "上櫃" : "上市";
}

function taipeiStampFromUnix(unixSec) {
  const ts = Number(unixSec);
  if (!Number.isFinite(ts) || ts <= 0) return { date: "", time: "" };
  const d = new Date((ts + 8 * 3600) * 1000);
  const date = d.toISOString().slice(0, 10).replace(/-/g, "");
  const time = d.toISOString().slice(11, 19);
  return { date, time };
}

function clock(now = new Date()) {
  const d = new Date(now.getTime() + 8 * 3600 * 1000);
  const iso = d.toISOString();
  return {
    date: iso.slice(0, 10),
    compact: iso.slice(0, 10).replace(/-/g, ""),
    time: iso.slice(11, 19),
    minute: d.getUTCHours() * 60 + d.getUTCMinutes(),
    stamp: iso.slice(0, 10) + " " + iso.slice(11, 19) + " (台灣時間)",
  };
}

function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function latestSession(now = new Date()) {
  const c = clock(now);
  let day = calendar.isTradingDay(c.date) && c.minute >= 9 * 60 ? c.date : addDays(c.date, -1);
  for (let i = 0; i < 30 && !calendar.isTradingDay(day); i++) day = addDays(day, -1);
  return day;
}

function canRefresh(now = new Date()) {
  const c = clock(now);
  return calendar.isTradingDay(c.date) && c.minute >= 9 * 60 && c.minute <= 14 * 60 + 20;
}

function numeric(value) {
  if (value && typeof value === "object") value = value.raw;
  if (value == null) return null;
  const s = String(value).trim().replace(/,/g, "").replace(/%$/, "");
  if (!s || s === "-" || s === "--" || s === "N/A") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function positive(value) {
  const n = numeric(value);
  return n != null && n > 0 ? n : null;
}

function round(n, digits = 2) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function isoDate(value) {
  const raw = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  if (/^\d{8}$/.test(raw)) return session.isoFromCompact(raw);
  if (/^\d{7}$/.test(raw)) return (Number(raw.slice(0, 3)) + 1911) + "-" + raw.slice(3, 5) + "-" + raw.slice(5, 7);
  return "";
}

function rocDate(iso) {
  return iso ? String(Number(iso.slice(0, 4)) - 1911) + iso.slice(5, 7) + iso.slice(8, 10) : "";
}

function dataDate(data) {
  return isoDate(data && ((data.dataHealth && data.dataHealth.tradeDate) || data.tradeDate || data.tradeDateRoc));
}

function parseStamp(value) {
  return calendar.parseStampMs(value);
}

function parseSparkQuote(symbol, row) {
  if (!row || typeof row !== "object") return null;
  const price = Number(row.fulldayPrice);
  if (!(price > 0)) return null;
  const prev = Number(row.previousClose || row.chartPreviousClose);
  const change = row.fulldayChange != null && Number.isFinite(Number(row.fulldayChange))
    ? Number(row.fulldayChange)
    : (prev > 0 ? price - prev : 0);
  const changePct = row.fulldayChangePercent != null && Number.isFinite(Number(row.fulldayChangePercent))
    ? Number(row.fulldayChangePercent)
    : (prev > 0 ? (change / prev) * 100 : 0);
  const stamps = Array.isArray(row.timestamp) ? row.timestamp : [];
  const lastTs = stamps.length ? stamps[stamps.length - 1] : 0;
  const c = taipeiStampFromUnix(lastTs);
  const code = String(symbol || row.symbol || "").replace(/\.(TW|TWO)$/i, "");
  if (!code) return null;
  return {
    code,
    price: round(price),
    prevClose: prev > 0 ? round(prev) : null,
    change: round(change),
    changePct: round(changePct),
    date: c.date,
    time: c.time,
  };
}

function normalizeTime(value) {
  const t = String(value || "").trim();
  if (/^\d{2}:\d{2}:\d{2}$/.test(t)) return t;
  if (/^\d{2}:\d{2}$/.test(t)) return t + ":00";
  return "";
}

function makeQuote(code, price, prev, date, time, source, extra = {}) {
  if (!code || !(price > 0) || !(prev > 0)) return null;
  return {
    code,
    price: round(price),
    prevClose: round(prev),
    change: round(price - prev),
    changePct: round((price - prev) / prev * 100),
    date: String(date || ""),
    time: normalizeTime(time),
    source,
    ...extra,
  };
}

function parseTaiwanQuote(row, now = new Date()) {
  if (!row || typeof row !== "object") return null;
  const code = String(row.symbol || "").replace(/\.(TW|TWO)$/i, "");
  const prev = positive(row.previousClose);
  const price = positive(row.price);
  const volume = numeric(row.volume);
  const open = numeric(row.openPrice);
  let ts = numeric(row.regularMarketTime);
  if (ts == null && typeof row.regularMarketTime === "string") {
    const parsed = Date.parse(row.regularMarketTime);
    if (Number.isFinite(parsed)) ts = parsed / 1000;
  }
  if (ts > 1e12) ts /= 1000;

  // 今天尚未成交：來源明確回報成交量為 0，價格使用今天的參考昨收。
  if (volume === 0 && (open === 0 || open == null) && prev && (!price || Math.abs(price - prev) < 0.0001)) {
    const c = clock(now);
    return makeQuote(code, prev, prev, c.compact, "09:00:00", "yahoo-tw", {
      noTrade: true, volLots: 0, tradeValue: 0,
    });
  }
  if (!ts || !price || !prev || volume === 0) return null;
  const c = taipeiStampFromUnix(ts);
  const extra = {};
  if (volume != null && volume >= 0) extra.volLots = Math.round(volume / 1000);
  const turnover = numeric(row.turnoverK);
  if (turnover != null && turnover >= 0) extra.tradeValue = round(turnover / 100000, 3);
  return makeQuote(code, price, prev, c.date, c.time, "yahoo-tw", extra);
}

function parseExchangeQuote(row) {
  if (!row || typeof row !== "object") return null;
  const code = String(row.c || "").trim();
  const prev = positive(row.y);
  const trade = row.trade && typeof row.trade === "object" ? row.trade : {};
  const price = positive(row.z) || positive(trade.z);
  const volume = numeric(row.v);
  const date = String(row.d || "").trim();
  if (!price && volume === 0 && !positive(row.o) && prev) {
    return makeQuote(code, prev, prev, date, "09:00:00", "twse-mis", {
      noTrade: true, volLots: 0, tradeValue: 0,
    });
  }
  if (!price || !prev) return null;
  const extra = {};
  if (volume != null && volume >= 0) {
    extra.volLots = Math.round(volume);
    extra.tradeValue = round(price * volume * 1000 / 1e8, 3);
  }
  const usedTime = session.misQuoteTime(row);
  return makeQuote(code, price, prev, date, usedTime, "twse-mis", extra);
}

function quoteValid(q, day, now = new Date()) {
  if (!q || !(Number(q.price) > 0)) return false;
  if (isoDate(q.date) !== day) return false;
  const ms = session.quoteStampMs(q);
  if (!Number.isFinite(ms) || ms > now.getTime() + 2 * 60 * 1000) return false;
  const time = normalizeTime(q.time);
  return time >= "09:00:00";
}

function newerQuote(a, b) {
  if (!a) return b;
  if (!b) return a;
  const ad = isoDate(a.date), bd = isoDate(b.date);
  if (ad !== bd) return bd > ad ? b : a;
  const aTime = session.quoteStampMs(a), bTime = session.quoteStampMs(b);
  if (!Number.isFinite(bTime)) return a;
  if (!Number.isFinite(aTime)) return b;
  if (Boolean(a.noTrade) !== Boolean(b.noTrade)) return a.noTrade ? b : a;
  return session.quoteStampMs(b) >= session.quoteStampMs(a) ? b : a;
}

async function getJson(url, timeoutMs = 4500, headers = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json", ...headers },
      signal: ctrl.signal,
    });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTaiwanBatch(stocks, now, timeout) {
  const symbols = stocks.map(yahooSymbol);
  const url = "https://tw.stock.yahoo.com/_td-stock/api/resource/StockListService;isDataFormatted=true;tickerStr="
    + encodeURIComponent(symbols.join(",")) + "?lang=zh-Hant-TW&region=TW";
  const data = await getJson(url, timeout, { Referer: "https://tw.stock.yahoo.com/" });
  if (!Array.isArray(data)) throw new Error("Yahoo 台灣股市回應格式不正確");
  const out = {};
  for (const row of data) {
    const q = parseTaiwanQuote(row, now);
    if (q) out[q.code] = q;
  }
  return out;
}

async function fetchExchangeBatch(stocks, now, timeout) {
  const channels = stocks.map((s) => (exchangeOf(s) === "上櫃" ? "otc_" : "tse_") + s.code + ".tw");
  const url = "https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch="
    + encodeURIComponent(channels.join("|")) + "&json=1&delay=0&_=" + Date.now();
  const data = await getJson(url, timeout, { Referer: "https://mis.twse.com.tw/stock/fibest.jsp" });
  if (!data || !Array.isArray(data.msgArray)) throw new Error("證交所即時行情回應格式不正確");
  const out = {};
  for (const row of data.msgArray) {
    const q = parseExchangeQuote(row);
    if (q) out[q.code] = q;
  }
  return out;
}

async function fetchCnyesBatch(stocks, now, timeout) {
  const data = await fetchCnyes(stocks.map((s) => ({ code: String(s.code), otc: exchangeOf(s) === "上櫃" })), timeout);
  const out = {};
  for (const [code, q] of Object.entries(data)) {
    out[code] = makeQuote(code, q.price, q.prevClose, q.date, q.time, "cnyes", {
      volLots: q.volLots,
      ...(q.tradeValue != null ? { tradeValue: q.tradeValue } : {}),
    });
  }
  return out;
}

async function fetchSparkBatch(symbols) {
  if (!symbols.length) return {};
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  const qs = "symbols=" + encodeURIComponent(symbols.join(",")) + "&range=1d&interval=5m";
  let combined = {};
  for (const host of hosts) {
    try {
      const data = await getJson("https://" + host + "/v8/finance/spark?" + qs, 4500);
      for (const symbol of symbols) {
        const row = data && data[symbol];
        const parsed = parseSparkQuote(symbol, row);
        if (!parsed || !parsed.date) continue;
        // 沒有實際成交內容的時間點不能證明價格是今天的。
        if (Array.isArray(row.close)) {
          let i = Math.min(row.close.length, row.timestamp.length) - 1;
          while (i >= 0 && !(Number(row.close[i]) > 0)) i--;
          if (i < 0) continue;
          const c = taipeiStampFromUnix(row.timestamp[i]);
          parsed.date = c.date;
          parsed.time = c.time;
        } else if (row.close === null) {
          continue;
        }
        parsed.source = "yahoo-spark";
        combined[parsed.code] = parsed;
      }
      const day = latestSession(new Date());
      if (symbols.every((s) => {
        const q = combined[s.replace(/\.(TW|TWO)$/i, "")];
        return q && isoDate(q.date) === day;
      })) break;
    } catch {
      // Try the backup host.
    }
  }
  return combined;
}

async function fetchTaiwanIndex(now = new Date()) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const url = "https://tw.stock.yahoo.com/_td-stock/api/resource/StockListService;isDataFormatted=true;tickerStr=%5ETWII?lang=zh-Hant-TW&region=TW";
      const rows = await getJson(url, 3500, { Referer: "https://tw.stock.yahoo.com/" });
      const row = Array.isArray(rows) ? rows.find((r) => r && r.symbol === "^TWII") : null;
      if (!row) continue;
      let ts = numeric(row.regularMarketTime);
      if (ts > 1e12) ts /= 1000;
      const c = taipeiStampFromUnix(ts);
      const q = {
        code: "t00",
        ...((positive(row.volumeK) || positive(row.volume)) ? {
          volume: Math.round(positive(row.volumeK) || positive(row.volume) / 1000),
        } : {}),
        price: positive(row.price),
        prevClose: positive(row.previousClose),
        open: positive(row.openPrice),
        high: positive(row.dayHigh),
        low: positive(row.dayLow),
        date: c.date,
        time: c.time,
      };
      if (q.prevClose && quoteValid(q, latestSession(now), now)) {
        if (calendar.isMarketOpen(now, 13 * 60 + 35) && !calendar.liveQuoteStatus(q, now).fresh) {
          try {
            const other = (await fetchCnyes([{ code: "t00" }], 2200)).t00;
            if (other && quoteValid(other, latestSession(now), new Date())
                && session.quoteStampMs(other) > session.quoteStampMs(q)) return other;
          } catch {}
        }
        return q;
      }
    } catch {
      // Retry once, then try the independent public source.
    }
  }
  try {
    const data = await fetchCnyes([{ code: "t00" }], 2200);
    const q = data.t00;
    if (q && quoteValid(q, latestSession(now), now)) return { ...q, source: "cnyes" };
  } catch {}
  return null;
}

async function mapPool(items, limit, worker) {
  const out = [];
  let next = 0;
  async function run() {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await worker(items[idx], idx);
    }
  }
  const n = Math.max(1, Math.min(limit, items.length || 1));
  await Promise.all(Array.from({ length: n }, run));
  return out;
}

function referenceMs(now) {
  const c = clock(now);
  const day = latestSession(now);
  const close = Date.parse(day + "T13:30:00+08:00");
  if (c.date === day && c.minute < 13 * 60 + 30) return now.getTime();
  return close;
}

function providerHasLiveTrades(quotes, stocks, now, requireRecent = true) {
  const day = latestSession(now);
  let traded = 0;
  let latest = -Infinity;
  for (const s of stocks) {
    const q = quotes[String(s.code)];
    if (!quoteValid(q, day, now) || q.noTrade) continue;
    traded++;
    latest = Math.max(latest, session.quoteStampMs(q));
  }
  if (!traded) return false;
  if (requireRecent && referenceMs(now) - latest > STALE_MS) return false;
  return true;
}

async function fetchFullMarketQuotes(stocks, options = {}) {
  const now = options.now || new Date();
  const day = latestSession(now);
  const unique = new Map();
  for (const s of stocks || []) {
    if (yahooSymbol(s) && !unique.has(String(s.code))) unique.set(String(s.code), s);
  }
  const universe = [...unique.values()];
  const started = Date.now();
  const deadline = started + (options.budgetMs || 22000);
  const sleep = options.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const quotes = {};
  const report = { attemptedAt: clock(now).stamp, sources: {}, errors: [] };
  const existingLive = options.previous
    ? Object.values(options.previous).some((q) => quoteValid(q, day, now) && !q.noTrade)
    : false;

  const providers = [
    { name: "yahoo-tw", size: TAIWAN_BATCH, concurrency: 4, attempts: 3, end: started + 10000, load: fetchTaiwanBatch },
    { name: "cnyes", size: 100, concurrency: 4, attempts: 2, end: started + 14000, load: fetchCnyesBatch },
    { name: "twse-mis", size: MIS_BATCH, concurrency: 3, attempts: 2, end: started + 18000, load: fetchExchangeBatch },
    {
      name: "yahoo-spark", size: SPARK_BATCH, concurrency: SPARK_CONCURRENCY, attempts: 2, end: deadline,
      load: (batch) => fetchSparkBatch(batch.map(yahooSymbol)),
    },
  ];

  const currentClock = clock(now);
  const continuous = currentClock.date === day && currentClock.minute >= 9 * 60 + 3
    && currentClock.minute < 13 * 60 + 25;
  const stale = (q) => continuous && q && !q.noTrade
    && now.getTime() - session.quoteStampMs(q) > 3 * 60 * 1000;

  for (const p of providers) {
    const missing = universe.filter((s) => {
      const code = String(s.code);
      const q = quotes[code];
      if (!q) return true;
      // 同日但已落後的成交，仍向另一個即時來源逐檔比對。
      if (p.name === "cnyes") return stale(q);
      if (p.name === "twse-mis" && stale(q)) {
        // 鉅亨未確認的活躍個股，再向證交所確認。
        return !q.crossChecked && Number(q.volLots || 0) >= 3000;
      }
      return false;
    });
    if (!missing.length || Date.now() >= deadline) break;
    const found = {};
    let pending = missing;
    let errors = 0;
    let stopped = false;

    for (let attempt = 0; attempt < p.attempts && pending.length && !stopped; attempt++) {
      if (Date.now() >= Math.min(deadline, p.end)) break;
      if (attempt > 0) await sleep(attempt * 250);
      const batches = [];
      for (let i = 0; i < pending.length; i += p.size) batches.push(pending.slice(i, i + p.size));
      let completed = 0;
      let successful = 0;
      await mapPool(batches, p.concurrency, async (batch) => {
        const remain = Math.min(deadline, p.end) - Date.now();
        if (stopped || remain <= 0) return;
        try {
          const result = await p.load(batch, now, Math.max(200, Math.min(4500, remain)));
          successful++;
          const allowed = new Set(batch.map((s) => String(s.code)));
          for (const [code, q] of Object.entries(result || {})) {
            if (allowed.has(code) && quoteValid(q, day, now)) {
              found[code] = newerQuote(found[code], q);
            }
          }
        } catch (err) {
          errors++;
          if (report.errors.length < 12) report.errors.push(p.name + ": " + String(err.message || err).slice(0, 100));
        } finally {
          completed++;
        }
        // 證交所連續拒絕請求時停止增加負擔，直接改用下一個來源。
        if (p.name === "twse-mis" && completed >= 3 && successful === 0) stopped = true;
      });
      pending = missing.filter((s) => !found[String(s.code)]);

      // 整個來源都回傳舊日期時，不必把全市場重複抓三次，立即換來源。
      if (attempt === 0 && successful > 0 && !Object.keys(found).length) break;
    }

    const fallbackSubset = Object.keys(quotes).length > 0;
    const live = providerHasLiveTrades(found, missing, now, !fallbackSubset);
    const allowNoTradeOnly = fallbackSubset || existingLive;
    if (!live && !allowNoTradeOnly) {
      if (Object.keys(found).length || pending.length) {
        report.errors.push(p.name + ": 沒有今天可用的盤中成交");
      }
      report.sources[p.name] = 0;
      continue;
    }
    let changed = 0;
    for (const [code, q] of Object.entries(found)) {
      const old = quotes[code];
      if (!old) {
        quotes[code] = q;
        changed++;
      } else {
        const chosen = newerQuote(old, q);
        if (chosen !== old && session.quoteStampMs(chosen) > session.quoteStampMs(old)) {
          quotes[code] = chosen;
          changed++;
        }
        if (p.name === "cnyes") quotes[code] = { ...quotes[code], crossChecked: true };
      }
    }
    report.sources[p.name] = changed;
  }

  // 若所有來源都只有「未成交」，不能把舊資料當成今天已同步。
  if (!Object.values(quotes).some((q) => !q.noTrade)) {
    if (!existingLive) {
      for (const key of Object.keys(quotes)) delete quotes[key];
    }
  }
  const checkedAt = clock(now).stamp;
  for (const [code, q] of Object.entries(quotes)) {
    q.checkedAt = checkedAt;
    delete q.crossChecked;
    if (continuous && !q.noTrade && q.source === "yahoo-spark"
        && now.getTime() - session.quoteStampMs(q) > 3 * 60 * 1000) {
      quotes[code] = { ...q, delayedSource: true };
    } else if (q.delayedSource) {
      delete q.delayedSource;
    }
  }
  if (options.report) Object.assign(options.report, report);
  return quotes;
}

function applyQuoteToStock(stock, quote) {
  if (!stock || !quote || !(Number(quote.price) > 0)) return false;
  // 不讓缺少時間的資料覆蓋同一交易日或更早資料中已保存的完整報價。
  if (quote.date && !Number.isFinite(session.quoteStampMs(quote))) {
    const existing = session.quoteStampMs({ date: stock.quoteDate, time: stock.quoteTime });
    if (Number.isFinite(existing)) return false;
  }
  stock.price = Number(quote.price);
  if (quote.change != null && Number.isFinite(Number(quote.change))) stock.change = Number(quote.change);
  if (quote.changePct != null && Number.isFinite(Number(quote.changePct))) stock.changePct = Number(quote.changePct);
  if (Number(quote.volLots) > 0 || (quote.noTrade && quote.volLots === 0)) stock.volLots = Number(quote.volLots);
  if (quote.tradeValue != null && Number.isFinite(Number(quote.tradeValue))) stock.tradeValue = Number(quote.tradeValue);
  if (quote.date) {
    stock.quoteDate = isoDate(quote.date);
    stock.quoteTime = quote.time || "";
    if (quote.source) stock.quoteSource = quote.source;
    if (quote.delayedSource) stock.quoteDelayed = true;
    else delete stock.quoteDelayed;
    if (quote.noTrade) stock.quoteStatus = "no-trade";
    else if (stock.quoteStatus === "no-trade") delete stock.quoteStatus;
  }
  return true;
}

function walkSummaryStocks(summary, visit) {
  if (!summary) return;
  Object.values(summary.picks || {}).forEach((rows) => (rows || []).forEach(visit));
  (summary.smartMoneyPicks || []).forEach(visit);
  (summary.ignitionPicks || []).forEach(visit);
  const screen = summary.screen || {};
  (screen.potential || []).forEach(visit);
  (screen.quality || []).forEach(visit);
  const rp = summary.researchPillars;
  if (rp) {
    [
      ...(rp.earlyPositioning || []),
      ...(rp.steadyDividend || []),
      ...((rp.curatedEtfs && rp.curatedEtfs.marketCap) || []),
      ...((rp.curatedEtfs && rp.curatedEtfs.highDivStrategy) || []),
      ...(((rp.smartMoneyRadar && rp.smartMoneyRadar.items) || [])),
    ].forEach(visit);
  }
  (summary.exDividendCalendar || []).forEach(visit);
  for (const theme of (summary.usSupplyChain && summary.usSupplyChain.themes) || []) {
    if (theme && Array.isArray(theme.stocks)) theme.stocks.forEach(visit);
  }
}

function applyQuotesToAllStocks(all, quotes, stamp) {
  if (!all || !Array.isArray(all.stocks) || !quotes) return all;
  const next = JSON.parse(JSON.stringify(all));
  let applied = 0;
  for (const stock of next.stocks) {
    if (applyQuoteToStock(stock, quotes[stock.code])) applied += 1;
  }
  if (stamp) next.updatedAt = stamp;
  next.dataHealth = next.dataHealth || {};
  if (stamp) next.dataHealth.updatedAt = stamp;
  next.dataHealth.fullMarketUpdatedAt = stamp || next.updatedAt;
  next.dataHealth.intradayOverlayCount = applied;
  return next;
}

function applyQuotesToSummary(summary, quotes, stamp) {
  if (!summary || !quotes) return summary;
  const next = JSON.parse(JSON.stringify(summary));
  walkSummaryStocks(next, (item) => {
    if (item && item.code) applyQuoteToStock(item, quotes[item.code]);
  });
  next.dataHealth = next.dataHealth || {};
  if (stamp) next.dataHealth.fullMarketUpdatedAt = stamp;
  return next;
}

function overlayIsNewer(fileStamp, overlayStamp) {
  const fileKey = stampKey(fileStamp);
  const overlayKey = stampKey(overlayStamp);
  if (!overlayKey) return false;
  if (!fileKey) return true;
  return overlayKey >= fileKey;
}

function pickFullMarketStamp(fileStamp, overlayStamp) {
  return overlayIsNewer(fileStamp, overlayStamp) ? (overlayStamp || fileStamp || "") : (fileStamp || overlayStamp || "");
}

function officialCloseDates(fileSummary) {
  const sources = (fileSummary && fileSummary.dataHealth && fileSummary.dataHealth.sources) || {};
  const fileMs = parseStamp(fileSummary && fileSummary.updatedAt);
  const out = {};
  for (const [market, key] of [["上市", "twseQuotes"], ["上櫃", "tpexQuotes"]]) {
    const src = sources[key];
    const day = isoDate(src && (src.sourceTradeDate || (!src.syncedFromOverlay && src.dataDate)));
    // 正式收盤檔只能在該交易日收盤後接手。
    if (day && src.ok !== false && !src.usedCache) {
      const closedAt = Date.parse(day + "T13:30:00+08:00");
      if (!Number.isFinite(fileMs) || fileMs >= closedAt) out[market] = day;
    }
  }
  return out;
}

function selectQuotes(fileAll, overlay, fileSummary, now = new Date()) {
  const quotes = {};
  const day = latestSession(now);
  if (!fileAll || !overlay || !overlay.quotes) return quotes;
  const official = officialCloseDates(fileSummary);
  const baseDay = dataDate(fileAll);
  for (const s of fileAll.stocks || []) {
    const code = String(s.code);
    const q = overlay.quotes[code];
    if (!quoteValid(q, day, now)) continue;
    if (official[exchangeOf(s)] && official[exchangeOf(s)] >= day) continue;
    if (baseDay > day) continue;
    // 已由每日更新檔寫入的同日個股，較晚的檔案價格不能被較早報價倒退。
    const fileQuoteDay = isoDate(s.quoteDate);
    if (fileQuoteDay === day) {
      const fileMs = session.quoteStampMs({ date: s.quoteDate, time: s.quoteTime });
      const qMs = session.quoteStampMs(q);
      if (Number.isFinite(fileMs) && fileMs > qMs) continue;
    }
    quotes[code] = q;
  }
  return quotes;
}

function evaluateMarket(fileAll, overlay, fileSummary, now = new Date()) {
  const stocks = (fileAll && fileAll.stocks) || [];
  const day = latestSession(now);
  const quotes = selectQuotes(fileAll, overlay, fileSummary, now);
  const official = officialCloseDates(fileSummary);
  const ref = referenceMs(now);
  const markets = {
    "上市": { total: 0, synced: 0 },
    "上櫃": { total: 0, synced: 0 },
  };
  let synced = 0, traded = 0, noTrade = 0, officialCount = 0, fileCount = 0;
  let latestCheck = -Infinity;
  const fileStamp = (fileAll && fileAll.updatedAt) || "";
  const fileMs = parseStamp(fileStamp);
  const baseDay = dataDate(fileAll);
  const fileHealth = (fileAll && fileAll.dataHealth) || {};

  for (const s of stocks) {
    const market = exchangeOf(s);
    markets[market].total++;
    const q = quotes[String(s.code)];
    let good = false;
    if (official[market] && official[market] >= day) {
      good = true;
      officialCount++;
    } else if (q) {
      const checked = parseStamp(q.checkedAt || (overlay && overlay.fullMarketUpdatedAt));
      const fresh = Number.isFinite(checked) && ref - checked <= STALE_MS;
      if (fresh) {
        good = true;
        if (q.noTrade) noTrade++; else traded++;
      }
      if (Number.isFinite(checked)) latestCheck = Math.max(latestCheck, checked);
    } else if (
      isoDate(s.quoteDate) === day
      || (baseDay === day && Number(fileHealth.intradaySyncedCount) >= Math.ceil(stocks.length * 0.9))
    ) {
      // 每日更新程式已確認全市場同步到同一交易日。
      const intradayFile = fileMs >= Date.parse(day + "T09:00:00+08:00");
      if (intradayFile && ref - fileMs <= STALE_MS) {
        good = true;
        fileCount++;
      }
    }
    if (good) {
      synced++;
      markets[market].synced++;
    }
  }
  let delayed = 0, recent = 0, checkedTrades = 0;
  const c = clock(now);
  const continuous = c.date === day && c.minute >= 9 * 60 + 10 && c.minute < 13 * 60 + 25;
  if (continuous) {
    for (const s of stocks) {
      const q = quotes[String(s.code)];
      if (!q || q.noTrade) continue;
      checkedTrades++;
      const age = now.getTime() - session.quoteStampMs(q);
      if (age <= 8 * 60 * 1000) recent++;
      if (q.delayedSource && age > 3 * 60 * 1000) delayed++;
    }
  }
  const widespreadDelay = continuous && (
    delayed > Math.floor(checkedTrades * 0.1)
    || (checkedTrades >= 100 && recent < checkedTrades * 0.1)
  );

  const total = stocks.length;
  const covered = total > 0 && synced >= Math.ceil(total * 0.9)
    && Object.values(markets).every((m) => !m.total || m.synced >= Math.ceil(m.total * 0.9));
  const overlayCount = Object.keys(quotes).length;
  const stamp = overlayCount && overlay && overlay.fullMarketUpdatedAt
    ? overlay.fullMarketUpdatedAt
    : fileStamp;
  return {
    day, quotes, total, synced, traded, noTrade, officialCount, fileCount,
    overlayCount, covered, markets, stamp, delayed, widespreadDelay,
    official: total > 0 && officialCount === total,
  };
}

function setHealth(target, state, now) {
  target.dataHealth = target.dataHealth || {};
  const h = target.dataHealth;
  const warnings = Array.isArray(h.warnings) ? h.warnings.filter((w) => !String(w).startsWith(WARNING_PREFIX)) : [];
  const baseStatus = h.intradayBaseStatus || h.status || "healthy";
  const hadWarning = Array.isArray(h.warnings) && h.warnings.some((w) => String(w).startsWith(WARNING_PREFIX));
  const originalStatus = hadWarning || h.intradayBaseStatus ? baseStatus : (h.status || "healthy");

  h.intradayTradeDate = state.day;
  h.fullMarketCheckedAt = clock(now).stamp;
  h.fullMarketCoverage = {
    total: state.total,
    synced: state.synced,
    noTrade: state.noTrade,
    listed: state.markets["上市"],
    otc: state.markets["上櫃"],
  };
  h.intradayOverlayCount = state.overlayCount;

  if (state.overlayCount && state.overlayCount >= Math.ceil(state.total * 0.5)) {
    target.tradeDateRoc = rocDate(state.day);
    if (target.tradeDate) target.tradeDate = state.day;
    h.tradeDate = state.day;
  } else if (state.overlayCount && state.covered) {
    target.tradeDateRoc = rocDate(state.day);
    h.tradeDate = state.day;
  }
  if (state.overlayCount) {
    h.intradaySyncedCount = state.synced;
    target.updatedAt = state.stamp;
    h.updatedAt = state.stamp;
    h.fullMarketUpdatedAt = state.stamp;
  } else {
    h.fullMarketUpdatedAt = state.stamp || target.updatedAt || "";
    if (!state.covered && !state.official) {
      h.intradaySyncedCount = state.synced;
    }
  }

  h.delayedQuotesDetected = Boolean(state.widespreadDelay);
  h.delayedQuoteCount = state.delayed || 0;
  if (state.covered && state.widespreadDelay) {
    const detail = state.delayed > 0 ? "其中 " + state.delayed + " 檔來自延遲行情。" : "";
    warnings.push(WARNING_PREFIX + "盤中成交時間落後，" + detail + "正在向其他來源重新取得行情。");
    h.intradayStatus = "degraded";
    h.status = "degraded";
  } else if (state.covered) {
    h.intradayStatus = state.official ? "closed" : "fresh";
    h.status = warnings.length ? (originalStatus === "healthy" ? "degraded" : originalStatus) : originalStatus;
  } else {
    const msg = WARNING_PREFIX + "應為 " + state.day + " 的行情，目前只有 "
      + state.synced + "/" + state.total + " 檔確認更新（上市 "
      + state.markets["上市"].synced + "/" + state.markets["上市"].total + "，上櫃 "
      + state.markets["上櫃"].synced + "/" + state.markets["上櫃"].total + "）。";
    warnings.push(msg);
    h.intradayStatus = state.synced > 0 ? "degraded" : "stale";
    h.status = h.intradayStatus;
  }
  if (!state.covered || state.widespreadDelay || hadWarning || h.intradayBaseStatus) h.intradayBaseStatus = originalStatus;
  h.warnings = warnings;

  if (h.sources && state.overlayCount) {
    for (const [market, key] of [["上市", "twseQuotes"], ["上櫃", "tpexQuotes"]]) {
      const src = h.sources[key];
      const m = state.markets[market];
      if (src && m.total && m.synced >= Math.ceil(m.total * 0.9)) {
        src.intradayDate = state.day;
        if (!src.dataDate || src.dataDate < state.day) {
          src.dataDate = state.day;
          src.syncedFromOverlay = true;
        }
      }
    }
  }
  return target;
}

function buildFullMarketView(fileAll, overlay, fileSummary, now = new Date()) {
  if (!fileAll) return null;
  const state = evaluateMarket(fileAll, overlay, fileSummary, now);
  const next = state.overlayCount
    ? applyQuotesToAllStocks(fileAll, state.quotes, state.stamp)
    : JSON.parse(JSON.stringify(fileAll));
  setHealth(next, state, now);
  return { payload: next, state };
}

function buildSummaryView(summary, fileAll, overlay, fileSummary, now = new Date()) {
  if (!summary) return null;
  const state = evaluateMarket(fileAll, overlay, fileSummary, now);
  const next = JSON.parse(JSON.stringify(summary));

  // 正式收盤檔較新時，首頁也不能被舊的盤中摘要蓋回。
  const official = officialCloseDates(fileSummary);
  const fileStocks = new Map(((fileAll && fileAll.stocks) || []).map((s) => [String(s.code), s]));
  walkSummaryStocks(next, (item) => {
    if (!item || !item.code) return;
    const code = String(item.code);
    const q = state.quotes[code];
    if (q) {
      applyQuoteToStock(item, q);
      return;
    }
    const base = fileStocks.get(code);
    if (base && official[exchangeOf(base)] && official[exchangeOf(base)] >= state.day) {
      item.price = base.price;
      item.change = base.change;
      item.changePct = base.changePct;
      if (base.volLots != null) item.volLots = base.volLots;
      if (base.tradeValue != null) item.tradeValue = base.tradeValue;
      delete item.quoteDate;
      delete item.quoteTime;
      if (item.quoteStatus === "no-trade") delete item.quoteStatus;
    }
  });

  if (next.taiex) {
    const others = [fileSummary && fileSummary.taiex, overlay && overlay.summary && overlay.summary.taiex];
    for (const candle of next.taiex.candles || []) {
      if (!candle || Number(candle.volume) > 0) continue;
      for (const other of others) {
        const same = other && Array.isArray(other.candles)
          && other.candles.find((c) => c && c.time === candle.time && Number(c.volume) > 0);
        if (same) { candle.volume = Number(same.volume); break; }
      }
    }
    syncTaiexSummary(next.taiex, others.map((o) => o || null).concat([overlay && overlay.liveIndex]));
  }

  setHealth(next, state, now);
  return next;
}

function mergeSessionQuotes(previous, fresh, stocks, now = new Date()) {
  const day = latestSession(now);
  const merged = {};
  for (const s of stocks || []) {
    const code = String(s.code);
    const old = previous && previous[code];
    const incoming = fresh && fresh[code];
    const a = quoteValid(old, day, now) ? old : null;
    const b = quoteValid(incoming, day, now) ? incoming : null;
    let chosen = newerQuote(a, b);
    if (a && b && chosen === a && isoDate(a.date) === isoDate(b.date)) {
      // 延遲來源不能延長既有報價的有效檢查時間。
      chosen = { ...a, checkedAt: b.delayedSource ? (a.checkedAt || "") : (b.checkedAt || a.checkedAt) };
    }
    if (chosen) merged[code] = chosen;
  }
  return merged;
}

module.exports = {
  SPARK_BATCH,
  yahooSymbol,
  parseSparkQuote,
  parseTaiwanQuote,
  parseExchangeQuote,
  fetchFullMarketQuotes,
  fetchTaiwanIndex,
  applyQuotesToAllStocks,
  applyQuotesToSummary,
  overlayIsNewer,
  pickFullMarketStamp,
  stampKey,
  clock,
  latestSession,
  canRefresh,
  quoteValid,
  selectQuotes,
  evaluateMarket,
  buildFullMarketView,
  buildSummaryView,
  mergeSessionQuotes,
  officialCloseDates,
  dataDate,
  REFRESH_MS,
  STALE_MS,
};
