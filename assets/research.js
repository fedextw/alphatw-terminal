/* Pure presentation and data-quality helpers shared by the research workspace. */
(function (root) {
  "use strict";
  const zone = "Asia/Taipei";
  const fmt = new Intl.DateTimeFormat("en-CA", {timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"});
  function quoteInfo(quote, status, source, now = Date.now()) {
    const q = quote || {};
    const type = String(q.quoteType || "");
    const day = String(q.date || "").replace(/-/g, "");
    const time = String(q.time || "");
    const valid = /^\d{8}$/.test(day) && /^\d{2}:\d{2}(?::\d{2})?$/.test(time);
    const stamp = valid ? Date.parse(day.slice(0,4)+"-"+day.slice(4,6)+"-"+day.slice(6,8)+"T"+(time.length===5?time+":00":time)+"+08:00") : NaN;
    const mins = Number.isFinite(stamp) ? Math.floor((now-stamp)/60000) : null;
    const parts = valid && fmt.formatToParts(new Date(now)).filter(p=>["year","month","day"].includes(p.type)).reduce((d,p)=>({...d,[p.type]:p.value}),{});
    const today = parts ? parts.year+parts.month+parts.day : "";
    const current = today === day;
    const cache = status === "cache_fallback" || type === "cache";
    const lamp = typeof window !== "undefined" && window.AlphaTWLamp;
    const quality = lamp ? lamp.liveQuoteStatus(q, new Date(now)) : null;
    const isIndex = String(q.code || "") === "t00" || String(q.code || "") === "o00";
    const stockLimit = 180000;
    const confirmed = Boolean(!isIndex && q.lastTradeConfirmed && q.isDelayed === false
      && q.lastTradeConfirmedAt && now - Number(q.lastTradeConfirmedAt) >= -30000
      && now - Number(q.lastTradeConfirmedAt) <= 60000 && current);
    const delayed = q.isDelayed === true || type === "yahoo" || (status === "delayed_fallback" && !q.isDelayed && !(quality && quality.fresh))
      || Boolean(quality && quality.trading && (isIndex ? !quality.fresh : (!current || (now-stamp > stockLimit && !confirmed))));
    const officialTrade = ["last","official","commercial","trade","taiwan-yahoo","cnyes"].includes(type);
    const recent = quality ? quality.fresh : (now-stamp >= -30000 && now-stamp <= 180000);
    // 其他個股延遲時，整體仍顯示警告，但逐檔標示各自的實際狀態。
    const partial = status === "delayed_fallback" && q.isDelayed === false && Boolean(quality && quality.trading && quality.fresh);
    const fresh = !cache && !delayed && (status === "realtime" || partial) && officialTrade && current && mins !== null && recent;
    let label;
    if (cache) label = "行情快取備援";
    else if (delayed) label = "延遲報價";
    else if (q.lastTradeConfirmed) label = "最後成交（多來源一致）";
    else if (fresh) label = "近期成交";
    else if (["bid","ask","bidask"].includes(type)) label = "委託參考價";
    else label = "報價時間待確認／非即時";
    if (mins !== null && current && mins > 3 && !cache) label += " · 約 " + mins + " 分鐘前";
    if (valid && !cache) label += " · " + day.slice(4,6) + "/" + day.slice(6,8) + " " + time.slice(0,5);
    if (source) label += " · " + source;
    return {label, fresh, stamp};
  }
  function revenueBase(stock, format) {
    if (Number.isFinite(stock.revenueLastYear) && stock.revenueLastYear > 0) {
      return "去年同月基期 " + format(stock.revenueLastYear) + " 千元";
    }
    return "去年同月基期未載入，請回查原公告";
  }
  root.AlphaTWResearch = Object.freeze({quoteInfo,revenueBase});
  if (typeof module !== "undefined") module.exports = root.AlphaTWResearch;
})(typeof window === "undefined" ? globalThis : window);
