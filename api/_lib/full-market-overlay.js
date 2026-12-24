"use strict";

const SPARK_BATCH = 20;
const SPARK_CONCURRENCY = 6;

function stampKey(value) {
  return String(value || "").slice(0, 19);
}

function yahooSymbol(stock) {
  const code = String(stock && stock.code || "").trim();
  if (!code) return "";
  const otc = stock.exchange === "上櫃" || stock.market === "上櫃";
  return `${code}.${otc ? "TWO" : "TW"}`;
}

function taipeiStampFromUnix(unixSec) {
  const ts = Number(unixSec);
  if (!Number.isFinite(ts) || ts <= 0) return { date: "", time: "" };
  const d = new Date((ts + 8 * 3600) * 1000);
  const date = d.toISOString().slice(0, 10).replace(/-/g, "");
  const time = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")}`;
  return { date, time };
}

function parseSparkQuote(symbol, row) {
  if (!row || typeof row !== "object") return null;
  const price = Number(row.fulldayPrice);
  if (!(price > 0)) return null;
  const prev = Number(row.previousClose || row.chartPreviousClose);
  const change = Number.isFinite(Number(row.fulldayChange))
    ? Number(row.fulldayChange)
    : (prev > 0 ? price - prev : 0);
  const changePct = Number.isFinite(Number(row.fulldayChangePercent))
    ? Number(row.fulldayChangePercent)
    : (prev > 0 ? (change / prev) * 100 : 0);
  const stamps = Array.isArray(row.timestamp) ? row.timestamp : [];
  const lastTs = stamps.length ? stamps[stamps.length - 1] : 0;
  const clock = taipeiStampFromUnix(lastTs);
  const code = String(symbol || row.symbol || "").replace(/\.(TW|TWO)$/i, "");
  if (!code) return null;
  return {
    code,
    price: Math.round(price * 100) / 100,
    prevClose: prev > 0 ? Math.round(prev * 100) / 100 : null,
    change: Math.round(change * 100) / 100,
    changePct: Math.round(changePct * 100) / 100,
    date: clock.date,
    time: clock.time,
  };
}

async function fetchWithTimeout(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSparkBatch(symbols) {
  if (!symbols.length) return {};
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  const qs = `symbols=${encodeURIComponent(symbols.join(","))}&range=1d&interval=5m`;
  for (const host of hosts) {
    try {
      const resp = await fetchWithTimeout(`https://${host}/v8/finance/spark?${qs}`, 4500);
      if (!resp.ok) continue;
      const data = await resp.json();
      const out = {};
      for (const symbol of symbols) {
        const parsed = parseSparkQuote(symbol, data && data[symbol]);
        if (parsed) out[parsed.code] = parsed;
      }
      return out;
    } catch {
      // Try the backup host.
    }
  }
  return {};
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

async function fetchFullMarketQuotes(stocks) {
  const symbols = [];
  const seen = new Set();
  for (const stock of stocks || []) {
    const symbol = yahooSymbol(stock);
    if (!symbol || seen.has(symbol)) continue;
    seen.add(symbol);
    symbols.push(symbol);
  }
  const batches = [];
  for (let i = 0; i < symbols.length; i += SPARK_BATCH) {
    batches.push(symbols.slice(i, i + SPARK_BATCH));
  }
  const maps = await mapPool(batches, SPARK_CONCURRENCY, (batch) => fetchSparkBatch(batch));
  const quotes = {};
  for (const map of maps) Object.assign(quotes, map || {});
  return quotes;
}

function applyQuoteToStock(stock, quote) {
  if (!stock || !quote || !(Number(quote.price) > 0)) return false;
  stock.price = Number(quote.price);
  if (Number.isFinite(Number(quote.change))) stock.change = Number(quote.change);
  if (Number.isFinite(Number(quote.changePct))) stock.changePct = Number(quote.changePct);
  if (Number(quote.volLots) > 0) stock.volLots = Number(quote.volLots);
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

module.exports = {
  SPARK_BATCH,
  yahooSymbol,
  parseSparkQuote,
  fetchFullMarketQuotes,
  applyQuotesToAllStocks,
  applyQuotesToSummary,
  overlayIsNewer,
  pickFullMarketStamp,
  stampKey,
};
