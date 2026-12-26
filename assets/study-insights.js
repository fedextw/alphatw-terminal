/* AlphaTW 選股名單變動白話、AI 團隊本週摘要、未來 48 小時重點事件提醒
 * 所有計算完全以站上公開與帳本資料為準，不編造數字、不推算公告日期。 */
(function (global) {
  "use strict";

  const PRESET_META = {
    potential: {
      label: "潛力股",
      groupKey: "potentialScreen",
      reqKeys: ["excludeLandmines", "revenueGrowth", "trendUp", "noChase", "instStreak"],
    },
    quality: {
      label: "優質好股",
      groupKey: "qualityScreen",
      reqKeys: ["excludeLandmines", "revenueGrowth", "trendUp", "noChase", "profitQuality"],
    },
  };

  const safeDate = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? String(value) : "");

  function taipeiToday(now = new Date()) {
    const ms = now instanceof Date ? now.getTime() : Date.now();
    return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function calendarDayDiff(targetIso, baseIso) {
    const a = safeDate(targetIso);
    const b = safeDate(baseIso);
    if (!a || !b) return null;
    const [ay, am, ad] = a.split("-").map(Number);
    const [by, bm, bd] = b.split("-").map(Number);
    return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86400000);
  }

  function isoWeekMonday(dateIso) {
    const d = safeDate(dateIso);
    if (!d) return "";
    const [y, m, day] = d.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, day));
    const offset = (dt.getUTCDay() + 6) % 7;
    dt.setUTCDate(dt.getUTCDate() - offset);
    return dt.toISOString().slice(0, 10);
  }

  function toStockMap(stocks) {
    if (stocks && typeof stocks.get === "function") return stocks;
    const map = new Map();
    for (const s of Array.isArray(stocks) ? stocks : []) {
      if (s && s.code != null) map.set(String(s.code), s);
    }
    return map;
  }

  function buildAddedReason(preset, stock) {
    const base = preset === "potential"
      ? "站上均線且未追高、法人連買轉強"
      : "營收與獲利品質達標、趨勢向上";
    const extras = [];
    const rev = Number(stock?.revYoY);
    if (Number.isFinite(rev) && rev > 0) {
      extras.push(`月營收年增 +${rev.toFixed(1)}%`);
    }
    const inst = Number(stock?.instNetLots);
    if (preset === "potential" && Number.isFinite(inst) && inst > 0) {
      extras.push(`法人買超 ${Math.round(inst)} 張`);
    } else {
      const pe = Number(stock?.pe);
      if (Number.isFinite(pe) && pe > 0 && pe <= 25) {
        extras.push(`本益比 ${pe.toFixed(1)} 倍`);
      }
    }
    return extras.length ? `${base}（${extras.join("、")}）` : base;
  }

  function missingKeyPhrase(key, liveStock) {
    if (key === "excludeLandmines") {
      const flags = (liveStock?.riskFlags || []).map(String);
      if (flags.some((f) => f.includes("處置") || f.includes("全額交割") || f.includes("注意"))) {
        return "列入注意或處置名單";
      }
      return "成交量不足或觸發風險排除";
    }
    if (key === "trendUp") return "跌破均線、趨勢轉弱";
    if (key === "instStreak") return "法人連續買超中斷";
    if (key === "noChase") return "短線漲幅偏離均線過大（不追高）";
    if (key === "revenueGrowth") return "月營收成長未連續達標";
    if (key === "profitQuality") return "獲利品質未達標";
    return "條件不再符合";
  }

  function buildRemovedReason(preset, liveStock, reqKeys) {
    if (!liveStock) return "目前未符合全部條件，暫時退出名單";
    const passed = Array.isArray(liveStock.screenPassed) ? liveStock.screenPassed : [];
    const missing = reqKeys.filter((k) => !passed.includes(k));
    if (!missing.length) return "排序或條件變動，暫時退出名單";
    const phrases = missing.slice(0, 2).map((k) => missingKeyPhrase(k, liveStock));
    return `${phrases.join("且")}，暫時退出名單`;
  }

  function computeScreenDiff(preset, summary, journal, allStocks) {
    const meta = PRESET_META[preset];
    if (!meta) return null;
    const screen = summary?.screen || {};
    const currentList = Array.isArray(screen[preset]) ? screen[preset] : [];
    const currentDate = safeDate(screen.latestPriceDate);
    const cohorts = Array.isArray(journal?.cohorts) ? journal.cohorts : [];
    const prevCohort = cohorts.find((c) => {
      const group = c?.groups?.[meta.groupKey];
      const cDate = safeDate(c?.sourceTradeDate);
      if (!Array.isArray(group) || !cDate) return false;
      return currentDate ? cDate < currentDate : true;
    });
    if (!prevCohort) return null;

    const prevList = prevCohort.groups[meta.groupKey] || [];
    const curCodes = new Set(currentList.map((s) => String(s.code)));
    const prevCodes = new Set(prevList.map((s) => String(s.code)));
    const stockMap = toStockMap(allStocks);

    const added = currentList
      .filter((s) => !prevCodes.has(String(s.code)))
      .map((s) => {
        const live = stockMap.get(String(s.code)) || s;
        return {
          code: String(s.code),
          name: s.name || live.name || String(s.code),
          price: live.price ?? s.price ?? null,
          changePct: live.changePct ?? s.changePct ?? null,
          reason: buildAddedReason(preset, live),
        };
      });

    const removed = prevList
      .filter((s) => !curCodes.has(String(s.code)))
      .map((s) => {
        const live = stockMap.get(String(s.code)) || null;
        return {
          code: String(s.code),
          name: s.name || live?.name || String(s.code),
          price: live?.price ?? s.price ?? null,
          changePct: live?.changePct ?? null,
          reason: buildRemovedReason(preset, live, meta.reqKeys),
        };
      });

    return {
      preset,
      label: meta.label,
      currentDate,
      prevDate: safeDate(prevCohort.sourceTradeDate),
      added,
      removed,
      addedCodes: new Set(added.map((s) => s.code)),
    };
  }

  function computeAiTeamWeeklySummary(book) {
    if (!book || typeof book !== "object") return null;
    const asOf = safeDate(book.asOf);
    const weekStart = asOf ? isoWeekMonday(asOf) : "";
    const trades = Array.isArray(book.trades) ? book.trades : [];
    const weekTrades = weekStart
      ? trades.filter((t) => {
          const d = safeDate(t?.date);
          return d && d >= weekStart && d <= asOf;
        })
      : [];
    const buyCount = weekTrades.filter((t) => t.side === "買進").length;
    const sellCount = weekTrades.filter((t) => t.side === "賣出").length;

    const startCash = Number(book.startCash);
    const equity = Number(book.equity);
    const totalPnl = Number.isFinite(startCash) && startCash > 0 && Number.isFinite(equity) && equity > 0
      ? equity - startCash
      : null;
    const returnPct = Number.isFinite(Number(book.returnPct)) ? Number(book.returnPct) : null;
    const taiexReturnPct = Number.isFinite(Number(book.taiexReturnPct)) ? Number(book.taiexReturnPct) : null;
    const vsTaiexPct = returnPct != null && taiexReturnPct != null ? returnPct - taiexReturnPct : null;

    const nav = (Array.isArray(book.navHistory) ? book.navHistory : []).filter(
      (r) => r && safeDate(r.date) && Number(r.equity) > 0
    );
    let weekPnl = null;
    let weekPnlPct = null;
    if (weekStart && Number.isFinite(equity) && equity > 0) {
      const beforeWeek = nav.filter((r) => r.date < weekStart).at(-1);
      const baseEquity = beforeWeek
        ? Number(beforeWeek.equity)
        : (Number.isFinite(startCash) && startCash > 0 ? startCash : null);
      if (baseEquity && baseEquity > 0) {
        weekPnl = equity - baseEquity;
        weekPnlPct = (weekPnl / baseEquity) * 100;
      }
    }

    const holdings = (Array.isArray(book.holdings) ? book.holdings : []).filter(
      (h) => h && Number(h.price) > 0
    );
    let closestStop = null;
    let closestTarget = null;
    for (const h of holdings) {
      const price = Number(h.price);
      const stop = Number(h.stopPrice);
      const target = Number(h.targetPrice);
      if (stop > 0) {
        const gapPct = ((price - stop) / price) * 100;
        if (!closestStop || gapPct < closestStop.gapPct) {
          closestStop = {
            code: String(h.code),
            name: h.name || String(h.code),
            price,
            stopPrice: stop,
            gapPct,
            breached: gapPct <= 0,
            near: gapPct > 0 && gapPct <= 5,
          };
        }
      }
      if (target > 0) {
        const gapPct = ((target - price) / price) * 100;
        if (!closestTarget || gapPct < closestTarget.gapPct) {
          closestTarget = {
            code: String(h.code),
            name: h.name || String(h.code),
            price,
            targetPrice: target,
            gapPct,
            reached: gapPct <= 0,
            near: gapPct > 0 && gapPct <= 5,
          };
        }
      }
    }

    return {
      asOf,
      weekStart,
      buyCount,
      sellCount,
      tradeCount: weekTrades.length,
      weekPnl,
      weekPnlPct,
      totalPnl,
      returnPct,
      taiexReturnPct,
      vsTaiexPct,
      holdingCount: holdings.length,
      closestStop,
      closestTarget,
    };
  }

  function holdingSlice(item) {
    return {
      code: String(item.code),
      name: item.name || String(item.code),
      pnl: Number(item.pnl),
      pnlPct: Number.isFinite(Number(item.pnlPct)) ? Number(item.pnlPct) : null,
    };
  }

  function computeAiTeamBenchmarkCard(book) {
    if (!book || typeof book !== "object") return null;
    const equity = Number(book.equity);
    const returnPct = Number.isFinite(Number(book.returnPct)) ? Number(book.returnPct) : null;
    const taiexReturnPct = Number.isFinite(Number(book.taiexReturnPct)) ? Number(book.taiexReturnPct) : null;
    if (!(equity > 0) || returnPct == null) return null;
    const vsTaiexPct = taiexReturnPct != null ? returnPct - taiexReturnPct : null;
    const holdings = (Array.isArray(book.holdings) ? book.holdings : [])
      .filter((h) => h && h.code && Number.isFinite(Number(h.pnl)));
    const ranked = [...holdings].sort((a, b) => Number(a.pnl) - Number(b.pnl) || String(a.code).localeCompare(String(b.code)));
    return {
      equity,
      returnPct,
      taiexReturnPct,
      vsTaiexPct,
      pricedAt: book.pricedAt || "",
      asOf: safeDate(book.asOf),
      drags: ranked.filter((h) => Number(h.pnl) < 0).slice(0, 3).map(holdingSlice),
      helps: [...ranked].reverse().filter((h) => Number(h.pnl) > 0).slice(0, 2).map(holdingSlice),
    };
  }

  function nextRevenueDeadline(period) {
    if (!/^\d{4}-\d{2}$/.test(String(period || ""))) return null;
    const [y, m] = String(period).split("-").map(Number);
    const nextMonth = m === 12 ? 1 : m + 1;
    const dlMonth = m === 12 ? 2 : m === 11 ? 1 : m + 2;
    const dlYear = m === 11 || m === 12 ? y + 1 : y;
    const date = `${dlYear}-${String(dlMonth).padStart(2, "0")}-10`;
    return { date, nextMonth, dlMonth };
  }

  function collectUpcoming48hEvents(events, today = taipeiToday()) {
    const baseDay = safeDate(today);
    if (!baseDay || !Array.isArray(events)) return [];
    const whenText = (d) => (d === 0 ? "今天" : d === 1 ? "明天" : "後天");
    const out = [];
    const seen = new Set();

    const pushItem = (item) => {
      const key = `${item.code}|${item.type}|${item.date}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(item);
    };

    const latestRevByCode = new Map();
    for (const ev of events) {
      if (!ev || !ev.code) continue;
      const code = String(ev.code);
      const name = ev.name || code;
      if (ev.type === "法說公告") {
        const dt = safeDate(ev.scheduled);
        const diff = calendarDayDiff(dt, baseDay);
        if (diff !== null && diff >= 0 && diff <= 2) {
          pushItem({
            code,
            name,
            type: "法說會",
            date: dt,
            daysAhead: diff,
            whenLabel: whenText(diff),
            detail: ev.title || "法人說明會",
          });
        }
      } else if (ev.type === "除權息") {
        const dt = safeDate(ev.scheduled || ev.date);
        const diff = calendarDayDiff(dt, baseDay);
        if (diff !== null && diff >= 0 && diff <= 2) {
          pushItem({
            code,
            name,
            type: "除權息",
            date: dt,
            daysAhead: diff,
            whenLabel: whenText(diff),
            detail: ev.detail || ev.title || "除權息日",
          });
        }
      } else if (ev.type === "月營收" && /^\d{4}-\d{2}$/.test(ev.period || "")) {
        const cur = latestRevByCode.get(code);
        if (!cur || ev.period > cur.period) latestRevByCode.set(code, ev);
      }
    }

    for (const [code, rev] of latestRevByCode.entries()) {
      const dl = nextRevenueDeadline(rev.period);
      if (!dl) continue;
      const diff = calendarDayDiff(dl.date, baseDay);
      if (diff !== null && diff >= 0 && diff <= 2) {
        pushItem({
          code,
          name: rev.name || code,
          type: "月營收期限",
          date: dl.date,
          daysAhead: diff,
          whenLabel: whenText(diff),
          detail: `${dl.nextMonth} 月營收最晚 ${dl.dlMonth}/10 前公布（法定期限）`,
        });
      }
    }

    out.sort((a, b) => a.daysAhead - b.daysAhead || a.code.localeCompare(b.code) || a.type.localeCompare(b.type));
    return out;
  }

  const api = {
    computeScreenDiff,
    computeAiTeamWeeklySummary,
    computeAiTeamBenchmarkCard,
    collectUpcoming48hEvents,
    calendarDayDiff,
    isoWeekMonday,
    taipeiToday,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.AlphaTWStudyInsights = api;
})(typeof window !== "undefined" ? window : globalThis);
