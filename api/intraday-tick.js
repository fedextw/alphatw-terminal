"use strict";

const fs = require("fs");
const path = require("path");
const { applyIntradayBook, patchSummary, inSession, pickNewerBook, pickNewerSummary, taipeiParts } = require("./_lib/intraday-book");
const { readOverlay, writeOverlay } = require("./_lib/intraday-store");
const { quoteStampMs, misQuoteTime, snapshotPrevClose, resolveYahooPrevClose, applyChange, taipeiYmd } = require("./_lib/quote-session");
const { syncTaiexSummary } = require("./_lib/taiex-summary");
const { fillMissingTaiexVolumes } = require("./_lib/taiex-volume");
const full = require("./_lib/full-market-overlay");
const { fetchFullMarketQuotes } = full;
const Lamp = require("../assets/data-lamp.js");
const { parseStampMs: parseLampStamp } = Lamp;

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
  const price = num(row.z) || num(row.trade && row.trade.z)
    || num(String(row.b || "").split("_")[0]) || num(row.o);
  if (!code || !price) return null;
  return {
    code,
    price,
    prevClose: num(row.y),
    open: num(row.o),
    high: num(row.h),
    low: num(row.l),
    date: String(row.d || "").trim(),
    time: misQuoteTime(row),
    ...((code === "t00" || code === "o00") && (num(row.m) || num(row.v))
      ? { volume: Math.round(num(row.m) || num(row.v)) } : {}),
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
        ...(num(meta.regularMarketVolume) ? { volume: Math.round(num(meta.regularMarketVolume)) } : {}),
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

function cloneData(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function stampMs(value) {
  return parseLampStamp(value);
}

function lastCandleDate(summary) {
  const candles = summary && summary.taiex && summary.taiex.candles;
  return Array.isArray(candles) && candles.length ? String(candles[candles.length - 1].time || "") : "";
}

function chooseSummary(file, overlay) {
  const saved = overlay && overlay.summary;
  if (!saved) return file;
  if (!file) return saved;
  const fileDate = summaryBaseDate(file);
  const savedDate = summaryBaseDate(saved);
  if (fileDate && savedDate && fileDate !== savedDate) {
    return fileDate > savedDate ? file : saved;
  }
  const fileTime = stampMs(file.updatedAt);
  const savedTime = stampMs(saved.updatedAt);
  const chosen = Number.isFinite(savedTime) && (!Number.isFinite(fileTime) || savedTime >= fileTime) ? saved : file;
  const other = chosen === saved ? file : saved;
  if (!other || !other.taiex) return chosen;

  // 每日檔與盤中檔切換時，保留較新交易日的加權指數。
  const chosenDay = lastCandleDate(chosen);
  const otherDay = lastCandleDate(other);
  if (otherDay && otherDay > chosenDay) {
    const next = cloneData(chosen);
    next.taiex = cloneData(other.taiex);
    return next;
  }
  if (otherDay && otherDay === chosenDay && chosen === file) {
    const ot = stampMs(other.taiex.intradayUpdatedAt);
    const ct = stampMs(chosen.updatedAt);
    if (Number.isFinite(ot) && (!Number.isFinite(ct) || ot > ct)) {
      const next = cloneData(chosen);
      next.taiex = cloneData(other.taiex);
      return next;
    }
  }
  return chosen;
}

function summaryBaseDate(summary) {
  if (!summary) return "";
  const h = summary.dataHealth || {};
  return String(h.intradayBaseTradeDate || h.tradeDate || summary.tradeDate || lastCandleDate(summary) || "").slice(0, 10);
}

function refreshNeeded(fileAll, fileSummary, overlay, now, force = false) {
  if (!full.canRefresh(now) || !fileAll) return false;
  const state = full.evaluateMarket(fileAll, overlay, fileSummary, now);
  if (state.official) return false;
  if (force) return true;

  const last = stampMs(overlay && overlay.fullMarketUpdatedAt);
  const attempted = stampMs(overlay && overlay.fullMarketAttemptedAt);
  const age = now.getTime() - last;
  const c = full.clock(now);
  const needsClosing = c.minute >= 13 * 60 + 35
    && Number.isFinite(last)
    && last < Date.parse(c.date + "T13:30:00+08:00");

  if (overlay && overlay.fullMarketVersion === 2 && state.covered
      && state.overlayCount > 0 && age >= 0 && age < full.REFRESH_MS && !needsClosing) {
    return false;
  }
  if (Number.isFinite(attempted) && now.getTime() - attempted >= 0
      && now.getTime() - attempted < 30 * 1000) {
    return false;
  }
  return true;
}

function evaluateOfficialBook(book, now) {
  if (!book) return false;
  const today = taipeiYmd(now);
  return String(book.asOf || "") >= today && String(book.lastTradeDate || "") >= today;
}

function responseCapture() {
  const captured = { code: 200, body: null, headers: {} };
  captured.res = {
    setHeader(k, v) { captured.headers[k] = v; return this; },
    status(code) { captured.code = code; return this; },
    json(body) { captured.body = body; return this; },
  };
  return captured;
}

let refreshInFlight = null;
function runRefresh(req) {
  if (!refreshInFlight) {
    const capture = responseCapture();
    refreshInFlight = update(req, capture.res)
      .then(() => capture)
      .finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}

let lastReadAttempt = 0;
let lastReadOverlay = null;
async function serve(res, kind) {
  let overlay = null;
  try {
    overlay = await readOverlay({ strict: true });
    if (overlay) lastReadOverlay = overlay;
  } catch (err) {
    console.warn("[intraday-tick] overlay read failed:", err.message);
    // 寫入路徑仍然不會使用這份資料；行情讀取只保留此執行個體先前成功讀到的快照。
    overlay = null;
    if (kind !== "book" && lastReadOverlay) overlay = lastReadOverlay;
  }

  const fileAll = readJson("all_stocks.json");
  const fileSummary = readJson("market_summary.json");
  let now = new Date();
  if (refreshNeeded(fileAll, fileSummary, overlay, now)
      && (refreshInFlight || Date.now() - lastReadAttempt >= 30 * 1000)) {
    lastReadAttempt = Date.now();
    try {
      await runRefresh({ method: "GET", query: {} });
      overlay = await readOverlay({ strict: true });
    } catch (err) {
      console.warn("[intraday-tick] automatic read refresh failed:", err.message);
    }
    now = new Date();
  }

  if (kind === "book") {
    const book = pickNewerBook(readJson("ai_team_book.json"), overlay && overlay.book);
    if (!book) {
      res.status(404).json({ ok: false });
      return;
    }
    const next = cloneData(book);
    const c = full.clock(now);
    const priced = stampMs(next.pricedAt);
    const day = full.latestSession(now);
    const reference = c.date === day && c.minute < 13 * 60 + 30
      ? now.getTime() : Date.parse(day + "T13:30:00+08:00");
    const delayed = !Number.isFinite(priced) || String(next.pricedAt || "").slice(0, 10) < day
      || (full.canRefresh(now) && reference - priced > 10 * 60 * 1000);
    next.priceStatus = delayed ? "delayed" : "fresh";
    if (delayed) {
      next.priceNote = "估價資料延遲，正在等待重新取得行情；買賣仍等收盤才記。";
    }
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(next);
    return;
  }

  let payload;
  if (kind === "all") {
    const view = full.buildFullMarketView(fileAll, overlay, fileSummary, now);
    payload = view && view.payload;
  } else {
    payload = full.buildSummaryView(chooseSummary(fileSummary, overlay), fileAll, overlay, fileSummary, now);
    if (payload) await fillMissingTaiexVolumes(payload);
  }
  if (!payload) {
    res.status(404).json({ ok: false });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json(payload);
}

async function update(req, res) {
  const now = new Date();
  const query = req.query || {};
  if (!inSession(now)) {
    res.status(200).json({ ok: true, skipped: "現在不是台股盤中或收盤後更新時段" });
    return;
  }
  try {
    const overlay = await readOverlay({ strict: true });
    const book = pickNewerBook(readJson("ai_team_book.json"), overlay && overlay.book);
    const fileSummary = readJson("market_summary.json");
    const fileAll = readJson("all_stocks.json") || {};
    const summary = chooseSummary(fileSummary, overlay);
    if (!book) {
      res.status(500).json({ ok: false, error: "讀不到模擬組合" });
      return;
    }
    const overlayAge = Date.now() - overlayStampMs(overlay);
    const force = query.force === "1";
    const bookToday = Boolean(overlay && String(overlay.savedAt || "").slice(0, 10) === full.clock(now).date);
    const shouldRefreshQuotes = refreshNeeded(fileAll, fileSummary, overlay, now, force);
    const bookPriced = stampMs(book.pricedAt);
    const closingMissing = full.canRefresh(now) && full.clock(now).minute >= 13 * 60 + 35
      && (!Number.isFinite(bookPriced) || bookPriced < Date.parse(full.clock(now).date + "T13:30:00+08:00"));
    const bookFresh = bookToday && Number.isFinite(overlayAge) && overlayAge >= 0
      && overlayAge < full.REFRESH_MS && !force && !shouldRefreshQuotes && !closingMissing;

    if (bookFresh && !shouldRefreshQuotes) {
      const state = full.evaluateMarket(fileAll, overlay, fileSummary, now);
      res.status(200).json({
        ok: !full.canRefresh(now) || state.covered,
        skipped: "盤中快照仍新或正在等待重試，略過這次寫入",
        updatedAt: overlay.summary?.updatedAt || overlay.savedAt,
        fullMarketUpdatedAt: overlay.fullMarketUpdatedAt || "",
        tradeDate: state.day,
        intradaySyncedCount: state.synced,
      });
      return;
    }

    const report = {};
    const fullPromise = shouldRefreshQuotes
      ? fetchFullMarketQuotes(fileAll.stocks || [], { now, previous: overlay && overlay.quotes, report })
          .then((value) => ({ value }))
          .catch((err) => {
            console.warn("[intraday-tick] full-market overlay failed:", err.message);
            return { value: {} };
          })
      : Promise.resolve(null);

    let map = {};
    let index = null;
    let quotes = (overlay && overlay.quotes) || {};
    let fullMarketUpdatedAt = (overlay && overlay.fullMarketUpdatedAt) || "";
    const indexPromise = !bookFresh
      ? (async () => {
          let official = { map: {}, index: null };
          try {
            official = await fetchMis(["tse_t00.tw", ...((book.holdings || []).map((item) => item.code).filter(Boolean)).map((code) => {
              const stock = (fileAll.stocks || []).find((s) => String(s.code) === String(code));
              return (stock && (stock.exchange === "上櫃" || stock.market === "上櫃") ? "otc_" : "tse_") + code + ".tw";
            })]);
          } catch (err) {
            console.warn("[intraday-tick] MIS failed:", err.message);
          }
          let selected = official.index;
          let fallbackUsed = false;
          if (full.canRefresh(now)) {
            const checkNow = new Date();
            const freshOfficial = selected && full.quoteValid(selected, taipeiYmd(now), checkNow)
              && Lamp.liveQuoteStatus(selected, checkNow).fresh;
            if (!freshOfficial) {
              const fallback = await full.fetchTaiwanIndex(new Date());
              if (fallback && (!selected || !full.quoteValid(selected, taipeiYmd(now), new Date())
                  || quoteStampMs(fallback) > quoteStampMs(selected))) {
                selected = fallback;
                fallbackUsed = true;
              }
            }
            if (!selected || !full.quoteValid(selected, taipeiYmd(now), new Date())) {
              const taiexPrev = snapshotPrevClose({ summary, todayIso: taipeiYmd(now) });
              const fallback = await fetchYahooTick("^TWII", taiexPrev);
              selected = fallback && full.quoteValid(fallback, taipeiYmd(now), new Date()) ? fallback : null;
            }
          }
          return { map: official.map, index: selected, fallbackUsed };
        })()
      : Promise.resolve({ map: {}, index: null, fallbackUsed: false });

    const fullResult = await fullPromise;
    let refreshed = false;
    if (fullResult) {
      const fresh = fullResult.value || {};
      const freshCount = Object.keys(fresh).length;
      if (freshCount > 0) {
        quotes = full.mergeSessionQuotes(quotes, fresh, fileAll.stocks || [], now);
        fullMarketUpdatedAt = full.clock(now).stamp;
        refreshed = true;
      } else {
        quotes = full.mergeSessionQuotes(quotes, {}, fileAll.stocks || [], now);
        console.warn("[intraday-tick] no current full-market quotes; retaining previous verified data");
      }
    } else {
      quotes = full.mergeSessionQuotes(quotes, {}, fileAll.stocks || [], now);
    }

    const indexResult = await indexPromise;
    index = indexResult.index;
    const indexFallback = indexResult.fallbackUsed;
    let marked = { book, changed: false, reason: bookFresh ? "book-fresh" : "no-quotes" };

    if (!bookFresh) {
      const current = new Date();
      const today = taipeiYmd(now);
      const portfolioNow = current;
      if (full.canRefresh(now)) {
        for (const holding of book.holdings || []) {
          const code = String(holding.code);
          const official = indexResult.map[code];
          const market = quotes[code];
          const validOfficial = full.quoteValid(official, today, portfolioNow);
          const validMarket = full.quoteValid(market, today, portfolioNow);
          const checked = validMarket ? stampMs(market.checkedAt || (overlay && overlay.fullMarketUpdatedAt)) : NaN;
          const checkedThisRefresh = refreshed && market.checkedAt
            && stampMs(market.checkedAt) >= stampMs(full.clock(now).stamp);
          const previousAttempt = stampMs(market && market.checkedAt);
          const recentMarket = validMarket && current.getTime() - checked <= full.REFRESH_MS
            && (!shouldRefreshQuotes || checkedThisRefresh)
            && Number.isFinite(previousAttempt);
          if (recentMarket && (!validOfficial || quoteStampMs(market) >= quoteStampMs(official))) {
            map[code] = market;
          } else if (validOfficial && Lamp.liveQuoteStatus(official, current).fresh) {
            map[code] = official;
          }
          const q = map[code];
          const previous = stampMs(holding.intradayQuoteAt);
          if (q && Number.isFinite(previous) && quoteStampMs(q) < previous) delete map[code];
        }

        // 投資組合指數不可倒退。
        const previousIndex = book.intradayIndexAt ? stampMs(book.intradayIndexAt) : NaN;
        if (index && Number.isFinite(previousIndex) && quoteStampMs(index) < previousIndex) index = null;

        const officialClosed = evaluateOfficialBook(book, now);
        if (!officialClosed) {
          marked = applyIntradayBook(book, map, index, now);
          if (marked.changed) {
            for (const holding of marked.book.holdings || []) {
              const q = map[String(holding.code)];
              if (q) {
                const c = full.clock(new Date(quoteStampMs(q)));
                holding.intradayQuoteAt = c.stamp;
              }
            }
            if (index) marked.book.intradayIndexAt = full.clock(new Date(quoteStampMs(index))).stamp;
            delete marked.book.priceStatus;
          }
        }
      } else {
        // 開盤前不把舊報價寫成今天的盤中估價。
        marked = { book, changed: false, reason: "waiting-for-open" };
      }
    }

    if (!marked.changed && !shouldRefreshQuotes) {
      res.status(200).json({ ok: true, skipped: marked.reason || "沒有新報價" });
      return;
    }

    let nextSummary = cloneData(marked.changed
      ? patchSummary(summary || {}, index, Object.keys(map).length, now)
      : (summary || {}));
    if (!marked.changed && full.canRefresh(now) && index && full.quoteValid(index, taipeiYmd(now), now)) {
      const indexMs = quoteStampMs(index);
      const savedIndex = nextSummary.taiex || {};
      const savedDay = lastCandleDate(nextSummary);
      if (savedDay <= taipeiYmd(now) && (!savedIndex.intradayUpdatedAt
          || stampMs(savedIndex.intradayUpdatedAt) <= indexMs + 60 * 1000)) {
        const previousHealth = cloneData(nextSummary.dataHealth || {});
        nextSummary = patchSummary(nextSummary, index, 0, now);
        nextSummary.dataHealth.intradaySyncedCount = previousHealth.intradaySyncedCount || 0;
      }
    }
    if ((marked.changed || indexFallback) && index && nextSummary.taiex) {
      nextSummary.taiex.intradayUpdatedAt = full.clock(now).stamp;
    }
    // 儲存時保留摘要原本的收盤基準日；送出畫面時再依實際報價標示盤中日期。
    if (summary && nextSummary.dataHealth) {
      const baseDate = summaryBaseDate(summary);
      nextSummary.dataHealth.tradeDate = baseDate;
      delete nextSummary.dataHealth.intradayBaseTradeDate;
      nextSummary.tradeDateRoc = baseDate
        ? String(Number(baseDate.slice(0, 4)) - 1911) + baseDate.slice(5, 7) + baseDate.slice(8, 10)
        : nextSummary.tradeDateRoc;
    }
    const nextOverlay = {
      savedAt: marked.changed ? marked.stamp : ((overlay && overlay.savedAt) || ""),
      book: marked.changed ? marked.book : ((overlay && overlay.book) || book),
      summary: nextSummary,
      quotes,
      fullMarketUpdatedAt,
      quoteCount: Object.keys(quotes).length,
      liveIndex: (() => {
        const previous = overlay && overlay.liveIndex;
        if (index && full.quoteValid(index, taipeiYmd(now), new Date())) {
          if (!previous || !full.quoteValid(previous, taipeiYmd(now), new Date())
              || quoteStampMs(index) >= quoteStampMs(previous)) {
            const saved = { ...index, code: "t00" };
            if (previous && full.quoteValid(previous, taipeiYmd(now), new Date())) {
              const highs = [previous.high, index.high, index.price].map(Number).filter((v) => v > 0);
              const lows = [previous.low, index.low, index.price].map(Number).filter((v) => v > 0);
              if (highs.length) saved.high = Math.max(...highs);
              if (lows.length) saved.low = Math.min(...lows);
              if (!(Number(saved.volume) > 0) && Number(previous.volume) > 0) saved.volume = previous.volume;
            }
            return saved;
          }
        }
        return previous || null;
      })(),
      fullMarketVersion: refreshed || (overlay && overlay.fullMarketVersion) ? 2 : 1,
      fullMarketAttemptedAt: shouldRefreshQuotes
        ? full.clock(now).stamp
        : ((overlay && overlay.fullMarketAttemptedAt) || ""),
      fullMarketReport: shouldRefreshQuotes ? report : ((overlay && overlay.fullMarketReport) || null),
    };

    if (refreshed) {
      const view = full.buildFullMarketView(fileAll, nextOverlay, fileSummary, now);
      if (view && nextSummary.breadth) {
        let up = 0, down = 0, flat = 0, limitUp = 0, limitDown = 0, totalValue = 0;
        for (const s of view.payload.stocks) {
          if (s.change > 0) up++;
          else if (s.change < 0) down++;
          else flat++;
          if (s.market !== "ETF" && s.changePct >= 9.5) limitUp++;
          if (s.market !== "ETF" && s.changePct <= -9.5) limitDown++;
          totalValue += Number(s.tradeValue) || 0;
        }
        Object.assign(nextSummary.breadth, {
          up, down, flat, limitUp, limitDown,
          upRatio: Math.round(up / Math.max(up + down, 1) * 1000) / 10,
          totalTradeValueBillion: Math.round(totalValue),
        });
      }
    }

    if (nextSummary.taiex) {
      syncTaiexSummary(nextSummary.taiex, [fileSummary && fileSummary.taiex, nextOverlay.liveIndex]);
    }
    let writeError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await writeOverlay(nextOverlay);
        writeError = null;
        break;
      } catch (err) {
        writeError = err;
        if (err && err.code === "NO_BLOB") break;
      }
    }
    if (writeError) throw writeError;

    const state = full.evaluateMarket(fileAll, nextOverlay, fileSummary, new Date());
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json({
      ok: !full.canRefresh(now) || state.covered,
      pricedAt: (marked.book && marked.book.pricedAt) || "",
      hour: marked.hour,
      hours: ((marked.book && marked.book.hourlyNav) || []).map((row) => row.time),
      equity: marked.book && marked.book.equity,
      updatedAt: nextSummary.updatedAt,
      fullMarketUpdatedAt,
      tradeDate: state.day,
      quoteCount: Object.keys(quotes).length,
      intradaySyncedCount: state.synced,
      sources: (nextOverlay.fullMarketReport && nextOverlay.fullMarketReport.sources) || {},
      taiex: nextSummary.taiex && nextSummary.taiex.price,
    });
  } catch (err) {
    const missing = err && err.code === "NO_BLOB";
    console.warn("[intraday-tick] update failed:", err && err.message);
    res.status(missing ? 500 : 502).json({ ok: false, error: missing ? "缺少雲端儲存" : "盤中更新沒有寫入" });
  }
}

module.exports = async function handler(req, res) {
  const query = req.query || {};
  const kind = String(query.read || "");
  if (kind === "book" || kind === "summary" || kind === "all") {
    await serve(res, kind);
    return;
  }
  if (req.method !== "GET" && req.method !== "POST") {
    res.status(405).json({ ok: false });
    return;
  }
  const result = await runRefresh({ ...req, query });
  for (const [key, value] of Object.entries(result.headers)) res.setHeader(key, value);
  res.status(result.code).json(result.body);
};
