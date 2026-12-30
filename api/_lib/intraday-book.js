"use strict";

const { syncTaiexSummary } = require("./taiex-summary");

function roundMoney(shares, price) {
  return Math.round(Number(shares) * Number(price));
}

function taipeiParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type).value;
  const hour = Number(get("hour"));
  const minute = Number(get("minute"));
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  return {
    weekday: get("weekday"),
    date,
    hour,
    minute,
    stamp: `${date} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    hourKey: `${date} ${String(hour).padStart(2, "0")}:00`,
  };
}

function inSession(now) {
  const t = taipeiParts(now);
  if (["Sat", "Sun"].includes(t.weekday)) return false;
  const minute = t.hour * 60 + t.minute;
  return minute >= 8 * 60 + 50 && minute <= 14 * 60 + 20;
}

function applyIntradayBook(book, quoteByCode, taiex, now = new Date()) {
  if (!book || !Array.isArray(book.holdings) || !book.holdings.length) {
    return { book, changed: false, reason: "empty" };
  }
  if (!inSession(now)) return { book, changed: false, reason: "closed" };
  const t = taipeiParts(now);
  const next = JSON.parse(JSON.stringify(book));
  const trades = JSON.stringify(next.trades || []);
  const lastTradeDate = next.lastTradeDate;
  let touched = false;
  for (const holding of next.holdings) {
    const quote = quoteByCode[holding.code];
    if (!quote || !(Number(quote.price) > 0)) continue;
    holding.price = Number(quote.price);
    holding.marketValue = roundMoney(holding.shares, holding.price);
    holding.pnl = holding.marketValue - Number(holding.cost || 0);
    holding.pnlPct = holding.cost ? Math.round((holding.pnl / holding.cost) * 10000) / 100 : null;
    touched = true;
  }
  if (!touched) return { book, changed: false, reason: "no-quotes" };
  next.marketValue = next.holdings.reduce((sum, item) => sum + item.marketValue, 0);
  next.equity = Number(next.cash || 0) + next.marketValue;
  next.returnPct = Math.round((next.equity / next.startCash - 1) * 10000) / 100;
  if (taiex && Number(taiex.price) > 0 && next.taiexBase) {
    next.taiex = Number(taiex.price);
    next.taiexReturnPct = Math.round((next.taiex / next.taiexBase - 1) * 10000) / 100;
  }
  next.pricedAt = `${t.stamp} (台灣時間)`;
  next.priceNote = t.hour * 60 + t.minute <= 13 * 60 + 30
    ? "盤中估價，買賣仍等收盤才記。"
    : "收盤後估價，正式收盤檔更新後以檔案為準。";
  const hourly = (next.hourlyNav || []).filter((row) => String(row.time || "").startsWith(t.date));
  const point = {
    time: t.hourKey,
    equity: next.equity,
    cash: next.cash,
    marketValue: next.marketValue,
    index: Math.round((next.equity / next.startCash) * 10000) / 100,
    taiex: next.taiex,
    taiexIndex: next.taiexBase ? Math.round((next.taiex / next.taiexBase) * 10000) / 100 : null,
  };
  const row = hourly.find((item) => item.time === t.hourKey);
  if (row) Object.assign(row, point);
  else hourly.push(point);
  next.hourlyNav = hourly;
  if (JSON.stringify(next.trades || []) !== trades || next.lastTradeDate !== lastTradeDate) {
    throw new Error("盤中估價不該改到成交紀錄");
  }
  return { book: next, changed: true, hour: t.hourKey, stamp: next.pricedAt };
}

function patchSummary(summary, taiex, syncedCount, now = new Date()) {
  const t = taipeiParts(now);
  const next = JSON.parse(JSON.stringify(summary || {}));
  next.updatedAt = `${t.stamp} (台灣時間)`;
  next.taiex = next.taiex || {};
  if (taiex && Number(taiex.price) > 0) {
    const candlesForPrev = Array.isArray(next.taiex.candles) ? next.taiex.candles : [];
    const todayIso = t.date;
    let snapshotPrev = 0;
    for (let i = candlesForPrev.length - 1; i >= 0; i--) {
      const day = String(candlesForPrev[i]?.time || "").slice(0, 10);
      const close = Number(candlesForPrev[i]?.close);
      if (day && day < todayIso && close > 0) {
        snapshotPrev = close;
        break;
      }
    }
    const prev =
      Number(taiex.prevClose) > 0
        ? Number(taiex.prevClose)
        : snapshotPrev > 0
        ? snapshotPrev
        : Number(next.taiex.price) || Number(taiex.price);
    delete next.taiex.quoteDate;
    delete next.taiex.quoteTime;
    next.taiex.price = Number(taiex.price);
    next.taiex.change = Math.round((next.taiex.price - prev) * 100) / 100;
    next.taiex.changePct = prev ? Math.round(((next.taiex.price - prev) / prev) * 10000) / 100 : next.taiex.changePct;
    const candles = Array.isArray(next.taiex.candles) ? next.taiex.candles : [];
    const iso = String(taiex.date || "").length === 8
      ? `${taiex.date.slice(0, 4)}-${taiex.date.slice(4, 6)}-${taiex.date.slice(6, 8)}`
      : t.date;
    if (iso === t.date) {
      const last = candles[candles.length - 1];
      const same = last && String(last.time) === iso ? last : null;
      const p = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
      const open = p(same && same.open) || p(taiex.open) || next.taiex.price;
      const highs = [same && same.high, taiex.high, open, next.taiex.price].map(p).filter((v) => v != null);
      const lows = [same && same.low, taiex.low, open, next.taiex.price].map(p).filter((v) => v != null);
      const bar = {
        time: iso,
        open,
        high: Math.max(...highs),
        low: Math.min(...lows),
        close: next.taiex.price,
        volume: p(taiex.volume) || p(same && same.volume) || 0,
        ma5: last ? last.ma5 : null,
        ma20: last ? last.ma20 : null,
        ma60: last ? last.ma60 : null,
      };
      if (!last || String(last.time) < iso) candles.push(bar);
      else if (last.time === iso) Object.assign(last, bar);
      next.taiex.candles = candles;
      if (taiex.time) {
        next.taiex.quoteDate = iso;
        next.taiex.quoteTime = String(taiex.time);
      } else {
        delete next.taiex.quoteDate;
        delete next.taiex.quoteTime;
      }
    }
  }
  if (next.taiex && Array.isArray(next.taiex.candles)) syncTaiexSummary(next.taiex);
  next.dataHealth = next.dataHealth || {};
  next.dataHealth.updatedAt = next.updatedAt;
  const applied = Number(syncedCount) || 0;
  if (!(Number(next.dataHealth.intradaySyncedCount) > 0) && applied > 0) {
    next.dataHealth.intradaySyncedCount = applied;
  }
  const src = next.dataHealth.sources && next.dataHealth.sources.taiexCandles;
  if (src && (next.taiex.candles || []).length >= 60) {
    src.ok = true;
    src.usedCache = false;
    src.count = next.taiex.candles.length;
    src.lastSuccessAt = next.updatedAt;
  }
  return next;
}

function stampKey(value) {
  return String(value || "").slice(0, 16);
}

function bookAsOf(book) {
  if (!book) return "";
  return String(book.asOf || book.lastTradeDate || "").slice(0, 10);
}

function summaryAsOf(summary) {
  if (!summary) return "";
  const health = summary.dataHealth || {};
  const trade = health.tradeDate || summary.tradeDate || "";
  if (trade) return String(trade).slice(0, 10);
  const candles = (summary.taiex && summary.taiex.candles) || [];
  const last = candles[candles.length - 1];
  return last && last.time ? String(last.time).slice(0, 10) : "";
}

function chooseNewer(fileItem, overlayItem, fileDate, overlayDate, fileStamp, overlayStamp) {
  if (!overlayItem) return fileItem;
  if (!fileItem) return overlayItem;
  if (fileDate && overlayDate && fileDate !== overlayDate) {
    return overlayDate > fileDate ? overlayItem : fileItem;
  }
  if (fileDate && !overlayDate) return fileItem;
  if (overlayDate && !fileDate) return overlayItem;
  if (!overlayStamp) return fileItem;
  if (!fileStamp) return overlayItem;
  return overlayStamp >= fileStamp ? overlayItem : fileItem;
}

function mergeHourlyNav(primary, secondary) {
  if (!primary) return secondary;
  if (!secondary) return primary;
  const byTime = new Map();
  for (const row of secondary.hourlyNav || []) {
    if (row && row.time) byTime.set(String(row.time), row);
  }
  for (const row of primary.hourlyNav || []) {
    if (row && row.time) byTime.set(String(row.time), row);
  }
  const hourly = [...byTime.values()].sort((a, b) => String(a.time).localeCompare(String(b.time)));
  const next = JSON.parse(JSON.stringify(primary));
  next.hourlyNav = hourly;
  return next;
}

function pickNewerBook(fileBook, overlayBook) {
  const winner = chooseNewer(
    fileBook,
    overlayBook,
    bookAsOf(fileBook),
    bookAsOf(overlayBook),
    stampKey(fileBook && fileBook.pricedAt),
    stampKey(overlayBook && overlayBook.pricedAt),
  );
  if (!winner) return winner;
  const other = winner === overlayBook ? fileBook : overlayBook;
  // 帳本日期不同代表兩套持股。只合併同一天帳本的小時點，避免舊組合的估價混進新帳本。
  if (!other || bookAsOf(winner) !== bookAsOf(other)) return winner;
  return mergeHourlyNav(winner, other);
}

function pickNewerSummary(fileSummary, overlaySummary) {
  return chooseNewer(
    fileSummary,
    overlaySummary,
    summaryAsOf(fileSummary),
    summaryAsOf(overlaySummary),
    stampKey(fileSummary && fileSummary.updatedAt),
    stampKey(overlaySummary && overlaySummary.updatedAt),
  );
}

module.exports = {
  applyIntradayBook,
  patchSummary,
  pickNewerBook,
  pickNewerSummary,
  taipeiParts,
  inSession,
};
