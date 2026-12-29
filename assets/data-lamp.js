/* 資料燈號與預期收盤日（2026-12-13）。瀏覽器與 node 測試共用。
 * 判斷標準：
 *  1. 「應有的最新收盤日」＝最近一個已經收完盤、且資料該更新的營業日。營業日＝非週六日、非證交所休市日。
 *     營業日 18:00 以前，應有的是「前一個營業日」（收盤資料約 15:30、16:30 更新，排程有時延遲，給到 18:00）；18:00 以後應有的是當天。
 *     週末、休市日整天都以「前一個營業日」為準，所以假日不會誤報過期。
 *  2. 上市、上櫃兩邊的收盤日期，只要有一邊比「應有的收盤日」舊，就亮紅燈；兩邊都不舊亮綠燈。
 * 休市日清單來源：證交所 OpenAPI「市場開休市日期」116 年表（2027）＋證交所公告 2026-12-25 行憲紀念日休市。2028 年起要補。 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AlphaTWLamp = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const GRACE_HOUR = 18;
  const HOLIDAYS = new Set([
    "2026-12-25",
    "2027-01-01", "2027-02-02", "2027-02-03", "2027-02-04", "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09", "2027-02-10",
    "2027-02-28", "2027-03-01", "2027-04-04", "2027-04-05", "2027-04-06", "2027-04-30", "2027-05-01", "2027-06-09", "2027-09-15", "2027-09-28",
    "2027-10-10", "2027-10-11", "2027-10-25", "2027-12-24", "2027-12-25", "2027-12-31",
  ]);
  function taipei(now) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(now || new Date());
    const get = (type) => parts.find((p) => p.type === type).value;
    return { iso: get("year") + "-" + get("month") + "-" + get("day"), hour: Number(get("hour")) };
  }
  function addDays(iso, n) {
    const d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function isTradingDay(iso) {
    const dow = new Date(iso + "T00:00:00Z").getUTCDay();
    return dow !== 0 && dow !== 6 && !HOLIDAYS.has(iso);
  }
  function expectedTradeDate(now) {
    const t = taipei(now);
    let cur = isTradingDay(t.iso) && t.hour >= GRACE_HOUR ? t.iso : addDays(t.iso, -1);
    for (let i = 0; i < 20 && !isTradingDay(cur); i++) cur = addDays(cur, -1);
    return cur;
  }
  function overlayCoversMarket(synced, total) {
    return total > 0 && synced >= Math.ceil(total * 0.9);
  }
  function taipeiClock(now) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Taipei", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(now || new Date());
    const get = (type) => parts.find((p) => p.type === type).value;
    return { weekday: get("weekday"), hm: Number(get("hour")) * 60 + Number(get("minute")) };
  }
  function isMarketOpen(now, closeMinute) {
    const day = taipei(now);
    if (!isTradingDay(day.iso)) return false;
    const t = taipeiClock(now);
    const close = Number.isFinite(closeMinute) ? closeMinute : 13 * 60 + 30;
    return t.hm >= 9 * 60 && t.hm <= close;
  }
  function inTradingHours(now) {
    return isMarketOpen(now, 13 * 60 + 30);
  }
  function parseStampMs(value) {
    const raw = String(value || "");
    const m = raw.match(/(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?/);
    if (!m) return NaN;
    return Date.parse(m[1] + "T" + m[2] + ":" + (m[3] || "00") + "+08:00");
  }
  function lagMinutes(stamp, now) {
    const ms = parseStampMs(stamp);
    if (!Number.isFinite(ms)) return null;
    return Math.max(0, Math.floor(((now || new Date()).getTime() - ms) / 60000));
  }
  function evaluateFreshness(opts) {
    const now = (opts && opts.now) || new Date();
    const trading = opts && typeof opts.trading === "boolean" ? opts.trading : inTradingHours(now);
    const fullMarketAt = (opts && (opts.fullMarketAt || opts.fullMarketUpdatedAt)) || "";
    const liveAt = (opts && (opts.liveAt || opts.liveQuoteAt)) || "";
    const closeLamp = (opts && opts.closeLamp) || null;
    const dh = opts && opts.dataHealth;
    const day = taipei(now).iso;
    const minuteOfDay = taipeiClock(now).hm;
    const afterOpen = isTradingDay(day) && minuteOfDay >= 9 * 60;
    if (dh && !afterOpen && dh.intradayStatus && dh.intradayStatus !== "fresh" && dh.intradayStatus !== "closed") {
      return { ok: false, tone: "bad", lagMinutes: lagMinutes(fullMarketAt, now),
        label: "全市場資料過期", title: "全市場清單還沒有更新到最近一個交易日，正在等待重新取得行情。", fullMarketAt, liveAt };
    }
    if (dh && afterOpen) {
      const coverage = dh.fullMarketCoverage;
      const date = dh.tradeDate || (coverage && dh.intradayTradeDate) || "";
      const stamp = parseStampMs(fullMarketAt);
      const reference = Math.min(now.getTime(), Date.parse(day + "T13:30:00+08:00"));
      const closedOfficial = dh.intradayStatus === "closed";
      const bad = dh.intradayStatus
        ? (dh.intradayStatus !== "fresh" && !closedOfficial)
        : (date !== day || !overlayCoversMarket(Number(dh.intradaySyncedCount || 0), Number(dh.totalSecurities || 0)));
      const expired = !closedOfficial && (!Number.isFinite(stamp) || reference - stamp > 20 * 60 * 1000);
      if (bad || expired || date !== day) {
        const count = coverage
          ? "目前確認更新 " + coverage.synced + " / " + coverage.total + " 檔。"
          : "";
        const elapsed = lagMinutes(fullMarketAt, now);
        return {
          ok: false,
          tone: date === day && coverage && coverage.synced > 0 ? "warn" : "bad",
          lagMinutes: elapsed,
          label: date !== day ? "盤中資料過期" : (expired ? (elapsed == null ? "資料狀態不明" : "全市場清單落後 " + elapsed + " 分鐘") : (dh.delayedQuotesDetected ? "全市場報價延遲" : "盤中資料不完整")),
          title: "全市場清單需要 " + day + " 的盤中報價。" + count + "系統會自動重試。",
          fullMarketAt, liveAt,
        };
      }
    }
    const lag = lagMinutes(fullMarketAt, now);
    if (trading && lag != null && lag > 20) {
      return {
        ok: false,
        tone: "warn",
        lagMinutes: lag,
        label: "全市場清單落後 " + lag + " 分鐘",
        title: "盤中全市場清單已超過 20 分鐘沒更新。畫面上的個股報價仍會盡量用即時行情覆蓋。",
        fullMarketAt, liveAt,
      };
    }
    if (closeLamp && closeLamp.ok === false) {
      return {
        ok: false,
        tone: "bad",
        lagMinutes: lag,
        label: closeLamp.label || "資料過期",
        title: closeLamp.title || "收盤資料還沒更新到應有的日期。",
        fullMarketAt, liveAt,
      };
    }
    const shownStamp = dh && fullMarketAt ? fullMarketAt : (liveAt || fullMarketAt);
    const clock = String(shownStamp).match(/(?:^|[ T])(\d{2}:\d{2})(?::\d{2})?/);
    return {
      ok: true,
      tone: "ok",
      lagMinutes: lag,
      label: "資料新鮮",
      title: clock
        ? "盤中報價與全市場清單都在可用範圍內（最近 " + clock[1] + "）。"
        : "盤中報價與全市場清單都在可用範圍內。",
      fullMarketAt, liveAt,
    };
  }
  function compactSourceDates(bits) {
    const rows = Array.isArray(bits) ? bits.filter((item) => item && item[1]) : [];
    const short = (value) => {
      const s = String(value || "");
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.slice(5).replace("-", "/");
      if (/^\d{4}-\d{2}$/.test(s)) return s.slice(5) + "月";
      if (/^\d{4}Q[1-4]$/.test(s)) return s.slice(4);
      return s;
    };
    const twse = rows.find((item) => item[0] === "上市");
    const tpex = rows.find((item) => item[0] === "上櫃");
    const out = [];
    if (twse && tpex && twse[1] === tpex[1]) out.push("上市櫃 " + short(twse[1]));
    else {
      if (twse) out.push("上市 " + short(twse[1]));
      if (tpex) out.push("上櫃 " + short(tpex[1]));
    }
    rows.forEach((item) => {
      if (item[0] === "上市" || item[0] === "上櫃") return;
      out.push(item[0] + " " + short(item[1]));
    });
    return out.join(" · ");
  }
  function evaluate(dh, now) {
    const expected = expectedTradeDate(now);
    const src = (dh && dh.sources) || {};
    const dateOf = (k) => (src[k] && (src[k].dataDate || src[k].sourceTradeDate)) || "";
    // 2026-12-15：證交所收盤檔（STOCK_DAY_ALL）有時晚上仍停在前一天，更新程式會用盤後同步把全市場價格補到當天，
    // 並把 dataHealth.tradeDate 記成補到的那一天。這時上市的來源日期仍是舊的，不能拿來判斷過期。
    // 只有「補到的檔數涵蓋幾乎全市場（至少九成）」時，才把落後的那一邊視為已補到 tradeDate。
    const synced = Number((dh && dh.intradaySyncedCount) || 0);
    const total = Number((dh && dh.totalSecurities) || 0);
    const syncedDate = overlayCoversMarket(synced, total) ? ((dh && dh.tradeDate) || "") : "";
    const official = ["twseQuotes", "tpexQuotes"].map(dateOf).filter(Boolean)
      .map((d) => (syncedDate && syncedDate > d ? syncedDate : d)).sort();
    const oldest = official[0] || (dh && dh.tradeDate) || "";
    const md = (s) => (s ? s.slice(5).replace("-", "/") : "--");
    if (!oldest) return { ok: false, expected, oldest, label: "資料狀態不明", title: "讀不到收盤日期，請稍後再看。" };
    const ok = oldest >= expected;
    return {
      ok, expected, oldest,
      label: ok ? "資料正常" : "資料過期",
      title: ok
        ? "上市、上櫃收盤資料都已到 " + md(oldest) + "（應有的最新收盤日 " + md(expected) + "）。"
        : "收盤資料還停在 " + md(oldest) + "，應該已更新到 " + md(expected) + "。",
    };
  }
  function liveQuoteStatus(q, now) {
    now = now || new Date();
    const rawDay = String((q && q.date) || "").replace(/-/g, "");
    let time = String((q && q.time) || "");
    if (/^\d{2}:\d{2}$/.test(time)) time += ":00";
    const day = /^\d{8}$/.test(rawDay) ? rawDay.slice(0,4)+"-"+rawDay.slice(4,6)+"-"+rawDay.slice(6,8) : "";
    const stamp = day && /^\d{2}:\d{2}:\d{2}$/.test(time) ? Date.parse(day+"T"+time+"+08:00") : NaN;
    const age = now.getTime() - stamp;
    let reference = now.getTime();
    const today = taipei(now).iso;
    // 收盤集合競價期間，容許競價開始前不久的最後報價。
    if (today === day && Number.isFinite(stamp)) {
      const auction = Date.parse(today+"T13:25:00+08:00");
      const close = Date.parse(today+"T13:30:00+08:00");
      const endAuction = Date.parse(today+"T13:36:00+08:00");
      if (now.getTime() >= auction && now.getTime() < endAuction) {
        if (stamp >= close) reference = Math.min(reference, stamp);
        else if (stamp >= auction - 60000) reference = Math.min(reference, auction);
      }
    }
    const trading = isMarketOpen(now, 13*60+35);
    const fresh = Boolean(q && Number(q.price)>0 && Number.isFinite(stamp)
      && day === today && age >= -30000 && reference-stamp <= 60000);
    return { fresh, trading, ageSeconds: Number.isFinite(age) ? Math.max(0, Math.floor(age/1000)) : null };
  }

  return {
    liveQuoteStatus,
    evaluate, overlayCoversMarket, expectedTradeDate, isTradingDay, HOLIDAYS, GRACE_HOUR,
    evaluateFreshness, inTradingHours, isMarketOpen, lagMinutes, parseStampMs, compactSourceDates,
  };
});
