"use strict";

/**
 * Shared quote-session helpers.
 * Yahoo ^TWII daily bars often leave a whole session blank. Filtering those
 * nulls makes the previous close jump back one extra day and flips the sign
 * of the TAIEX change. Quotes must also never move backwards in time.
 */

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parsePosNum(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(/,/g, "");
  if (!s || s === "-" || s === "--" || s === "N/A") return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function taipeiYmd(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function taipeiYmdFromUnix(unixSec) {
  const ts = Number(unixSec);
  if (!Number.isFinite(ts) || ts <= 0) return "";
  return taipeiYmd(new Date(ts * 1000));
}

function compactDate(value) {
  const raw = String(value || "").replace(/-/g, "").trim();
  return /^\d{8}$/.test(raw) ? raw : "";
}

function isoFromCompact(compact) {
  const d = compactDate(compact);
  return d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "";
}

function normalizeTime(value) {
  const t = String(value || "").trim();
  if (/^\d{2}:\d{2}:\d{2}$/.test(t)) return t;
  if (/^\d{2}:\d{2}$/.test(t)) return `${t}:00`;
  return "";
}

// 證交所偶爾省略 t；只從同一筆行情、同一日期的來源時間補回。
// 個股若只有委託價，本筆嵌套成交時間不代表現在的委託價，仍須使用原報價欄位。
function misQuoteTime(row) {
  if (!row) return "";
  const trade = row.trade && typeof row.trade === "object" ? row.trade : {};
  const nested = !parsePosNum(row.z) && parsePosNum(trade.z) ? normalizeTime(trade.t) : "";
  if (nested) return nested;
  const direct = normalizeTime(row.t);
  if (direct) return direct;
  const day = compactDate(row.d);
  if (!day) return "";
  const ms = Number(row.tlong);
  if (Number.isFinite(ms) && ms > 0) {
    const d = new Date(ms + 8 * 3600 * 1000);
    if (Number.isFinite(d.getTime())) {
      const iso = d.toISOString();
      if (iso.slice(0, 10).replace(/-/g, "") === day) return iso.slice(11, 19);
    }
  }
  return "";
}

function quoteStampMs(quote) {
  if (!quote) return NaN;
  const day = compactDate(quote.date);
  const time = normalizeTime(quote.time);
  if (!day || !time) return NaN;
  return Date.parse(`${isoFromCompact(day)}T${time}+08:00`);
}

function isOlderQuote(incoming, current) {
  const next = quoteStampMs(incoming);
  const prev = typeof current === "number" ? current : quoteStampMs(current);
  if (!Number.isFinite(prev)) return false;
  if (!Number.isFinite(next)) return true;
  return next < prev;
}

function pickNewerQuote(current, incoming) {
  if (!incoming || !(Number(incoming.price) > 0)) return current || null;
  if (!current || !(Number(current.price) > 0)) return incoming;
  return isOlderQuote(incoming, current) ? current : incoming;
}

function previousSessionCloseFromCandles(candles, todayIso) {
  const rows = Array.isArray(candles) ? candles : [];
  if (!rows.length) return null;
  const today = String(todayIso || taipeiYmd());
  for (let i = rows.length - 1; i >= 0; i--) {
    const day = String(rows[i]?.time || "").slice(0, 10);
    const close = parsePosNum(rows[i]?.close);
    if (day && day < today && close) return close;
  }
  const last = rows[rows.length - 1];
  const lastDay = String(last?.time || "").slice(0, 10);
  if (lastDay && lastDay < today) return parsePosNum(last.close);
  if (rows.length >= 2) return parsePosNum(rows[rows.length - 2].close);
  return parsePosNum(last?.close);
}

function snapshotPrevClose({ summary, stock, todayIso } = {}) {
  const today = todayIso || taipeiYmd();
  if (stock && parsePosNum(stock.price)) {
    const tradeDate = String(summary?.dataHealth?.tradeDate || summary?.tradeDate || "").slice(0, 10);
    if (tradeDate && tradeDate < today) return parsePosNum(stock.price);
    const change = Number(stock.change);
    if (Number.isFinite(change)) {
      const prev = Number(stock.price) - change;
      if (prev > 0) return round2(prev);
    }
    return parsePosNum(stock.price);
  }
  return previousSessionCloseFromCandles(summary?.taiex?.candles, today);
}

function seriesHasGap(timestamps, rawCloses, sessionDate) {
  if (!Array.isArray(timestamps) || !Array.isArray(rawCloses)) return false;
  for (let i = 0; i < timestamps.length; i++) {
    const day = taipeiYmdFromUnix(timestamps[i]);
    if (!day || (sessionDate && day >= sessionDate)) continue;
    if (parsePosNum(rawCloses[i]) == null) return true;
  }
  return false;
}

function lastCloseBeforeSession(timestamps, rawCloses, sessionDate) {
  if (!Array.isArray(timestamps) || !Array.isArray(rawCloses) || !sessionDate) return null;
  let found = null;
  for (let i = 0; i < timestamps.length; i++) {
    const day = taipeiYmdFromUnix(timestamps[i]);
    const close = parsePosNum(rawCloses[i]);
    if (day && day < sessionDate && close) found = close;
  }
  return found;
}

function prevCloseFromYahooMeta(meta, price) {
  const px = parsePosNum(price);
  if (!px) return null;
  const direct = parsePosNum(meta?.previousClose);
  if (direct) return direct;
  const change = Number(meta?.regularMarketChange ?? meta?.fulldayChange);
  if (Number.isFinite(change)) {
    const prev = px - change;
    if (prev > 0) return round2(prev);
  }
  const pct = Number(meta?.regularMarketChangePercent ?? meta?.fulldayChangePercent);
  if (Number.isFinite(pct) && pct !== -100) {
    const prev = px / (1 + pct / 100);
    if (prev > 0) return round2(prev);
  }
  return null;
}

/**
 * Resolve the previous trading day's close for a Yahoo chart payload.
 * Never uses chartPreviousClose: that value is the start of the requested
 * range, not yesterday's close.
 */
function resolveYahooPrevClose({
  meta = {},
  timestamps = [],
  rawCloses = [],
  price,
  snapshotPrevClose: snapshotPrev,
} = {}) {
  const px = parsePosNum(price);
  const fromMeta = prevCloseFromYahooMeta(meta, px);
  if (fromMeta) return fromMeta;

  const lastTs = timestamps.length ? timestamps[timestamps.length - 1] : 0;
  const sessionDate =
    taipeiYmdFromUnix(meta.regularMarketTime) ||
    taipeiYmdFromUnix(lastTs) ||
    taipeiYmd();
  const gapped = seriesHasGap(timestamps, rawCloses, sessionDate);
  const snapshot = parsePosNum(snapshotPrev);
  if (gapped && snapshot) return snapshot;

  const walked = lastCloseBeforeSession(timestamps, rawCloses, sessionDate);
  if (walked) return walked;
  if (snapshot) return snapshot;
  return px;
}

function applyChange(price, prevClose) {
  const px = round2(price);
  const prev = parsePosNum(prevClose) || px;
  const change = round2(px - prev);
  const changePct = prev > 0 ? round2((change / prev) * 100) : 0;
  return { price: px, prevClose: round2(prev), change, changePct };
}

function mergeQuoteMaps(currentQuotes, incomingQuotes) {
  const next = { ...(currentQuotes || {}) };
  for (const [code, quote] of Object.entries(incomingQuotes || {})) {
    next[code] = pickNewerQuote(next[code], quote);
  }
  return next;
}

function mergeTwResult(current, incoming) {
  if (!incoming) return current || null;
  if (!current) return incoming;
  return {
    ...incoming,
    taiex: pickNewerQuote(current.taiex, incoming.taiex),
    otcIndex: pickNewerQuote(current.otcIndex, incoming.otcIndex),
    quotes: mergeQuoteMaps(current.quotes, incoming.quotes),
  };
}

function restrictQuotesToCodes(quotes, codes) {
  const allowed = new Set((codes || []).map((code) => String(code)));
  const next = {};
  for (const [code, quote] of Object.entries(quotes || {})) {
    if (allowed.has(code) && quote) next[code] = quote;
  }
  return next;
}

module.exports = {
  round2,
  parsePosNum,
  taipeiYmd,
  taipeiYmdFromUnix,
  compactDate,
  isoFromCompact,
  quoteStampMs,
  normalizeTime,
  misQuoteTime,
  isOlderQuote,
  pickNewerQuote,
  previousSessionCloseFromCandles,
  snapshotPrevClose,
  seriesHasGap,
  resolveYahooPrevClose,
  applyChange,
  mergeQuoteMaps,
  mergeTwResult,
  restrictQuotesToCodes,
};
