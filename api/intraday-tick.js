"use strict";

const fs = require("fs");
const path = require("path");
const { applyIntradayBook, patchSummary, inSession, pickNewerBook, pickNewerSummary, taipeiParts } = require("./_lib/intraday-book");
const { readOverlay, writeOverlay } = require("./_lib/intraday-store");
const { quoteStampMs, snapshotPrevClose, resolveYahooPrevClose, applyChange, taipeiYmd } = require("./_lib/quote-session");
const {
  fetchFullMarketQuotes,
  applyQuotesToAllStocks,
  applyQuotesToSummary,
  overlayIsNewer,
  pickFullMarketStamp,
} = require("./_lib/full-market-overlay");

function readJson(name) {
  const candidates = [
    path.join(process.cwd(), "data", name),
    path.join(__dirname, "..", "data", name),
  ];
  for (const file of candidates) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  return null;
}

function num(value) {
  const parsed = Number(String(value || "").replace(/,/g, ""));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function parseRow(row) {
  const code = String(row.c || "").trim();
  const price = num(row.z) || num(String(row.b || "").split("_")[0]) || num(row.o);
  if (!code || !price) return null;
  return {
    code,
    price,
    prevClose: num(row.y),
    open: num(row.o),
    high: num(row.h),
    low: num(row.l),
    date: String(row.d || "").trim(),
    time: String(row.t || "").trim(),
  };
}

async function fetchWithTimeout(url, opts = {}, timeoutMs = 3500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMis(channels) {
  const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(channels.join("|"))}&json=1&delay=0&_=${Date.now()}`;
  const headers = {
    "User-Agent": "Mozilla/5.0",
    Referer: "https://mis.twse.com.tw/stock/fibest.jsp",
  };
  let resp;
  try {
    resp = await fetchWithTimeout(url, { headers }, 3200);
  } catch (err) {
    resp = await fetchWithTimeout(url, { headers }, 2400);
  }
  if (!resp.ok) throw new Error("行情來源暫時沒有回應");
  const json = await resp.json();
  const map = {};
  let index = null;
  for (const raw of json.msgArray || []) {
    const row = parseRow(raw);
    if (!row) continue;
    if (row.code === "t00") index = row;
    else map[row.code] = row;
  }
  return { map, index };
}

async function fetchYahooTick(symbol, snapshotPrev) {
  const hosts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"];
  for (const host of hosts) {
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`;
      const resp = await fetchWithTimeout(url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" } }, 2800);
      if (!resp.ok) continue;
      const data = await resp.json();
      const result = data?.chart?.result?.[0];
      if (!result) continue;
      const meta = result.meta || {};
      const price = num(meta.regularMarketPrice);
      if (!price) continue;
      const prevClose = resolveYahooPrevClose({
        meta,
        timestamps: result.timestamp || [],
        rawCloses: result.indicators?.quote?.[0]?.close || [],
        price,
        snapshotPrevClose: snapshotPrev,
      });
      const moved = applyChange(price, prevClose);
      const ts = Number(meta.regularMarketTime || 0);
      let date = "";
      let time = "";
      if (ts > 0) {
        const d = new Date((ts + 8 * 3600) * 1000);
        date = d.toISOString().slice(0, 10).replace(/-/g, "");
        time = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")}`;
      }
      return {
        price: moved.price,
        prevClose: moved.prevClose,
        open: num(meta.regularMarketOpen) || moved.price,
        high: num(meta.regularMarketDayHigh) || moved.price,
        low: num(meta.regularMarketDayLow) || moved.price,
        date,
        time,
      };
    } catch {
      // Try backup host.
    }
  }
  return null;
}

function overlayStampMs(overlay) {
  const raw = String((overlay && (overlay.savedAt || overlay.book?.pricedAt || overlay.summary?.updatedAt)) || "");
  const m = raw.match(/(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
  if (!m) return NaN;
  return Date.parse(`${m[1]}T${m[2]}:00+08:00`);
}

function incomingStampMs(index, map) {
  const stamps = [];
  if (index) stamps.push(quoteStampMs(index));
  for (const row of Object.values(map || {})) stamps.push(quoteStampMs(row));
  const valid = stamps.filter((n) => Number.isFinite(n));
  return valid.length ? Math.max(...valid) : NaN;
}

function fileFullMarketStamp() {
  const all = readJson("all_stocks.json");
  return (all && (all.updatedAt || (all.dataHealth && all.dataHealth.updatedAt))) || "";
}

function withFullMarketMeta(summary, overlay) {
  if (!summary) return summary;
  const next = JSON.parse(JSON.stringify(summary));
  const fileStamp = fileFullMarketStamp();
  const overlayStamp = overlay && overlay.fullMarketUpdatedAt;
  const stamp = pickFullMarketStamp(fileStamp, overlayStamp);
  next.dataHealth = next.dataHealth || {};
  next.dataHealth.fullMarketUpdatedAt = stamp;
  if (overlay && overlay.quotes && overlayIsNewer(fileStamp, overlayStamp)) {
    return applyQuotesToSummary(next, overlay.quotes, stamp);
  }
  return next;
}

async function serve(res, kind) {
  const overlay = await readOverlay();
  if (kind === "book") {
    const book = pickNewerBook(readJson("ai_team_book.json"), overlay && overlay.book);
    if (!book) {
      res.status(404).json({ ok: false });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(book);
    return;
  }
  if (kind === "all") {
    const fileAll = readJson("all_stocks.json");
    if (!fileAll) {
      res.status(404).json({ ok: false });
      return;
    }
    const fileStamp = fileAll.updatedAt || (fileAll.dataHealth && fileAll.dataHealth.updatedAt) || "";
    const payload = overlay && overlay.quotes && overlayIsNewer(fileStamp, overlay.fullMarketUpdatedAt)
      ? applyQuotesToAllStocks(fileAll, overlay.quotes, overlay.fullMarketUpdatedAt)
      : fileAll;
    if (payload && payload.dataHealth) payload.dataHealth.fullMarketUpdatedAt = pickFullMarketStamp(fileStamp, overlay && overlay.fullMarketUpdatedAt);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(payload);
    return;
  }
  const summary = withFullMarketMeta(
    pickNewerSummary(readJson("market_summary.json"), overlay && overlay.summary),
    overlay,
  );
  if (!summary) {
    res.status(404).json({ ok: false });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(summary);
}

module.exports = async function handler(req, res) {
  const kind = String((req.query && req.query.read) || "");
  if (kind === "book" || kind === "summary" || kind === "all") {
    await serve(res, kind);
    return;
  }
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ ok: false });
    return;
  }
  const now = new Date();
  if (!inSession(now)) {
    res.status(200).json({ ok: true, skipped: "現在不是台股盤中或收盤後更新時段" });
    return;
  }
  try {
    const overlay = await readOverlay();
    const book = pickNewerBook(readJson("ai_team_book.json"), overlay && overlay.book);
    const summary = pickNewerSummary(readJson("market_summary.json"), overlay && overlay.summary);
    if (!book) {
      res.status(500).json({ ok: false, error: "讀不到模擬組合" });
      return;
    }
    const overlayAge = Date.now() - overlayStampMs(overlay);
    const quotesAge = Date.now() - overlayStampMs({ savedAt: overlay && overlay.fullMarketUpdatedAt });
    const bookFresh = Number.isFinite(overlayAge) && overlayAge >= 0 && overlayAge < 8 * 60 * 1000 && req.query.force !== "1";
    const quotesFresh = Number.isFinite(quotesAge) && quotesAge >= 0 && quotesAge < 8 * 60 * 1000 && req.query.force !== "1";
    if (bookFresh && quotesFresh) {
      res.status(200).json({
        ok: true,
        skipped: "盤中快照仍新，略過這次寫入",
        updatedAt: overlay.summary?.updatedAt || overlay.savedAt,
        fullMarketUpdatedAt: overlay.fullMarketUpdatedAt || "",
      });
      return;
    }
    const codes = (book.holdings || []).map((item) => item.code).filter(Boolean);
    let map = {};
    let index = null;
    if (!bookFresh) {
      try {
        ({ map, index } = await fetchMis(["tse_t00.tw", ...codes.map((code) => `tse_${code}.tw`)]));
      } catch (err) {
        console.warn("[intraday-tick] MIS failed:", err.message);
      }
      if (!index || !Object.keys(map).length) {
        const today = taipeiYmd(now);
        const taiexPrev = snapshotPrevClose({ summary, todayIso: today });
        const yfIndex = await fetchYahooTick("^TWII", taiexPrev);
        if (yfIndex) index = yfIndex;
        const settled = await Promise.allSettled(
          codes.slice(0, 12).map(async (code) => {
            const tick = await fetchYahooTick(`${code}.TW`, null);
            return tick ? { code, ...tick } : null;
          })
        );
        settled.forEach((item) => {
          if (item.status === "fulfilled" && item.value) map[item.value.code] = item.value;
        });
      }
    }
    const incomingMs = incomingStampMs(index, map);
    const currentMs = overlayStampMs(overlay);
    const bookQuotesOlder = Number.isFinite(incomingMs) && Number.isFinite(currentMs) && incomingMs < currentMs;
    const marked = (!bookFresh && !bookQuotesOlder)
      ? applyIntradayBook(book, map, index, now)
      : { book, changed: false, reason: bookFresh ? "book-fresh" : "older-quotes" };

    let quotes = (overlay && overlay.quotes) || {};
    let fullMarketUpdatedAt = (overlay && overlay.fullMarketUpdatedAt) || "";
    let quoteCount = Object.keys(quotes).length;
    if (!quotesFresh) {
      const fileAll = readJson("all_stocks.json") || {};
      try {
        const freshQuotes = await fetchFullMarketQuotes(fileAll.stocks || []);
        const freshCount = Object.keys(freshQuotes).length;
        if (freshCount >= Math.ceil(((fileAll.stocks || []).length || 0) * 0.5)) {
          quotes = freshQuotes;
          quoteCount = freshCount;
          const t = taipeiParts(now);
          fullMarketUpdatedAt = `${t.stamp} (台灣時間)`;
        } else {
          console.warn("[intraday-tick] full-market overlay too small:", freshCount);
        }
      } catch (err) {
        console.warn("[intraday-tick] full-market overlay failed:", err.message);
      }
    }

    if (!marked.changed && fullMarketUpdatedAt === ((overlay && overlay.fullMarketUpdatedAt) || "")) {
      res.status(200).json({ ok: true, skipped: marked.reason || "沒有新報價" });
      return;
    }
    const nextSummary = marked.changed
      ? patchSummary(summary || {}, index, Object.keys(map).length, now)
      : (summary || overlay.summary || {});
    const stampedSummary = applyQuotesToSummary(nextSummary, quotes, fullMarketUpdatedAt || fileFullMarketStamp());
    await writeOverlay({
      savedAt: marked.changed ? marked.stamp : ((overlay && overlay.savedAt) || fullMarketUpdatedAt),
      book: marked.changed ? marked.book : ((overlay && overlay.book) || book),
      summary: stampedSummary,
      quotes,
      fullMarketUpdatedAt,
      quoteCount,
    });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      ok: true,
      pricedAt: (marked.book && marked.book.pricedAt) || "",
      hour: marked.hour,
      hours: ((marked.book && marked.book.hourlyNav) || []).map((row) => row.time),
      equity: marked.book && marked.book.equity,
      updatedAt: stampedSummary.updatedAt,
      fullMarketUpdatedAt,
      quoteCount,
      taiex: stampedSummary.taiex && stampedSummary.taiex.price,
    });
  } catch (err) {
    const missing = err && err.code === "NO_BLOB";
    res.status(missing ? 500 : 502).json({ ok: false, error: missing ? "缺少雲端儲存" : "盤中更新沒有寫入" });
  }
};
