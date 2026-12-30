"use strict";

function positive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function dayOf(v) {
  const s = String(v || "").trim();
  if (/^[0-9]{8}$/.test(s)) return s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);
  return s.slice(0, 10);
}

// 以同一交易日的日 K 為基準，讓摘要與 K 線使用相同的高低點及成交量。
function syncTaiexSummary(taiex, extras = []) {
  if (!taiex || !Array.isArray(taiex.candles) || !taiex.candles.length) return taiex;
  const bar = taiex.candles[taiex.candles.length - 1];
  if (!bar || !dayOf(bar.time)) return taiex;
  const day = dayOf(bar.time);
  const highs = [bar.high, bar.open, bar.close];
  const lows = [bar.low, bar.open, bar.close];
  let volume = positive(bar.volume);
  if (positive(taiex.price) && positive(bar.close)
      && Math.abs(Number(taiex.price) - Number(bar.close)) < 0.01) {
    highs.push(taiex.price);
    lows.push(taiex.price);
  }
  const sources = [];
  for (const extra of extras) {
    if (!extra) continue;
    if (extra.candles && Array.isArray(extra.candles)) {
      const same = extra.candles.find((c) => c && dayOf(c.time) === day);
      if (same) sources.push({ candle: same });
    } else if (dayOf(extra.date) === day) {
      sources.push({ quote: extra });
    }
  }
  for (const source of sources) {
    if (source.candle) {
      const c = source.candle;
      // 歷史成交量以同一日已公布的資料優先。
      if (!volume && positive(c.volume)) volume = positive(c.volume);
    }
    const q = source.quote;
    if (q) {
      highs.push(q.high, q.price);
      lows.push(q.low, q.price);
    }
  }
  if (!volume) {
    for (const source of sources) {
      if (source.quote && positive(source.quote.volume)) {
        volume = positive(source.quote.volume);
        break;
      }
    }
  }
  const h = highs.map(positive).filter(Boolean);
  const l = lows.map(positive).filter(Boolean);
  if (h.length) bar.high = Math.max(...h);
  if (l.length) bar.low = Math.min(...l);
  if (volume || bar.volume != null || taiex.volume != null) bar.volume = volume;
  if (positive(bar.high)) taiex.high = bar.high;
  if (positive(bar.low)) taiex.low = bar.low;
  if (bar.volume != null) taiex.volume = bar.volume;
  return taiex;
}

module.exports = { syncTaiexSummary, dayOf };
