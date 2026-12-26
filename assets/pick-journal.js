/* Journal presentation: no historical ranks or modeled prices are calculated in the browser. */
(function (root) {
  "use strict";
  const groupNames = {
    alphaBuy:"強勢研究",hiddenGems:"資優研究",hotEtfs:"熱門 ETF",dividendVault:"股息研究",
    smartMoney:"持股分布",smartMoneyPicks:"持股分布",earlyPositioning:"提早布局",
    ignition:"價量觀察",ignitionPicks:"價量觀察",steadyDividend:"穩健存股",marketCap:"市值型 ETF",
    highDivStrategy:"高股息 ETF",potentialScreen:"潛力股名單",qualityScreen:"優質好股名單"
  };
  const finite = x => typeof x === "number" && Number.isFinite(x);
  const pct = x => finite(x) ? `${x > 0 ? "+" : ""}${x.toFixed(2)}%` : "—";
  const point = x => finite(x) ? `${x > 0 ? "+" : ""}${x.toFixed(2)} 個百分點` : "—";
  const price = x => finite(x) ? x.toLocaleString("zh-TW",{maximumFractionDigits:3}) : "—";
  const compare = x => x?.benchmarkGrossReturnPct ?? x?.benchmarkNetReturnPct;
  let model, parent, stockLink, promise, days = "d5";
  function lampApi() {
    return root.AlphaTWLamp || (typeof globalThis !== "undefined" ? globalThis.AlphaTWLamp : null);
  }
  function isClosedSession(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""))) return false;
    const lamp = lampApi();
    if (lamp && typeof lamp.isTradingDay === "function") return !lamp.isTradingDay(iso);
    const dow = new Date(iso + "T00:00:00Z").getUTCDay();
    return dow === 0 || dow === 6;
  }
  function captureMissNote(raw) {
    const cap = raw && raw.captureStatus;
    if (!cap || cap.status !== "missed") return "";
    const expected = cap.expectedTradeDate;
    if (isClosedSession(expected)) return "";
    const archived = (raw.cohorts || []).some((c) => c && (
      c.sourceTradeDate === expected || (c.publishedDate === expected && c.captureMode !== "observed-seed")
    ));
    if (archived) return "";
    const checked = cap.checkedAt ? String(cap.checkedAt).slice(0, 16).replace("T", " ") : "";
    return ` ${expected} 盤後名單未歸檔（檢查時間：${checked} 台灣時間）。`;
  }

  function stats(rows, horizon) {
    const done = rows.map(x=>x.outcomes?.[horizon]).filter(o=>o?.status==="realized" && finite(o.netReturnPct));
    const excess = done.filter(x=>finite(compare(x))).map(x=>x.netReturnPct-compare(x));
    const mean = a => a.length ? a.reduce((x,y)=>x+y,0)/a.length : null;
    return {
      done:done.length,total:rows.length,mean:mean(done.map(x=>x.netReturnPct)),excess:mean(excess),benchmarkCount:excess.length,
    };
  }
  function sorted(rows, horizon, order) {
    return [...rows].sort((a,b)=>{
      if (order==="rank") return a.rank-b.rank;
      const xa=a.outcomes?.[horizon],xb=b.outcomes?.[horizon];
      const va=xa?.status==="realized" && finite(xa.netReturnPct),vb=xb?.status==="realized" && finite(xb.netReturnPct);
      if (va !== vb) return va ? -1 : 1;
      if (!va || xa.netReturnPct===xb.netReturnPct) return a.rank-b.rank;
      return (xa.netReturnPct-xb.netReturnPct)*(order==="high"?-1:1);
    });
  }
  function make(tag,text,cls) {
    const el=parent.ownerDocument.createElement(tag);
    if (text!=null) el.textContent=String(text);
    if (cls) el.className=cls;
    return el;
  }
  const field = id => parent.querySelector("#"+id);
  function opts(el, pairs, old) {
    el.replaceChildren(...pairs.map(([v,t])=>{const o=make("option",t);o.value=v;return o;}));
    if (pairs.some(x=>x[0]===old)) el.value=old;
    el.disabled=!pairs.length;
  }
  function drawCohort(c) {
    const group = field("journalGroup");
    const groups = Object.entries(c?.groups||{}).filter(([,v])=>Array.isArray(v)&&v.length);
    opts(group, groups.map(([k,v])=>[k,`${groupNames[k] || k}（${v.length}）`]),group.value||"alphaBuy");
    draw();
  }
  function labelReason(outcome) {
    const raw=outcome?.reason || "";
    const local={
      insufficient_sessions:"尚未到達該交易日",awaiting_sessions:"等待足夠交易日",missing_price:"缺少可驗證的交易價格",
      awaiting_entry:"等待下一交易日開盤",awaiting_exit:"等待期末收盤",market_data_unavailable:"行情來源未回傳",
      missing_entry:"進場日缺價或未成交",missing_exit:"期末日缺價或未成交",
    };
    return local[raw] || (/\p{Script=Han}/u.test(raw) ? raw : outcome?.status==="unavailable" ? "缺少可驗證的價格，不納入統計。" : "尚未結算；不假設報酬。");
  }
  function draw() {
    const select=field("journalCohort");
    const cohort=model?.cohorts?.find(c=>c.id===select.value);
    const rows=cohort?.groups?.[field("journalGroup").value]||[];
    const rowsEl=field("journalRows"),kpis=field("journalKpis"),status=field("journalStatus");
    if (!cohort) {
      status.textContent="目前沒有已保存的名單。成績簿不會回頭用今天規則重做舊榜單。";
      rowsEl.replaceChildren();kpis.replaceChildren();return;
    }
    const st=stats(rows,days);
    const unavailable=rows.filter(row=>row.outcomes?.[days]?.status==="unavailable").length;
    const pending = Math.max(0,rows.length-st.done-unavailable);
    status.textContent=`名單公布 ${cohort.publishedDate}（台灣時間）・依據交易日 ${cohort.sourceTradeDate}。已結算 ${st.done} 檔，待結算 ${pending} 檔，資料不足 ${unavailable} 檔。`;
    if (cohort.captureMode === "post-close-mixed") status.textContent += " 盤後混合行情快照（含補齊報價），不是純交易所收盤版。";
    if (cohort.captureMode === "post-close-backfill") status.textContent += " 這份名單是用該交易日收盤資料回補的，鎖定後不再改。";
    const filterRows = rows.filter(row => Array.isArray(row.filtersPassed));
    if (filterRows.length) {
      const hit = filterRows.filter(row => row.filtersPassed.length).length;
      status.textContent += ` 其中 ${hit}/${filterRows.length} 檔在凍結當下有通過至少一項新濾網。`;
    }
    const missedNote = captureMissNote(model);
    if (missedNote) status.textContent += missedNote;
    kpis.replaceChildren(...[
      ["已結算／原始名單",`${st.done} / ${st.total}`],
      ["平均淨報酬（已結算）",pct(st.mean)],
      [`平均超額（比大盤，${st.benchmarkCount} 檔）`,point(st.excess)],
    ].map(([name,val])=>{const el=make("div",name,"journal-kpi");el.append(make("strong",val));return el;}));
    rowsEl.replaceChildren(...sorted(rows,days,field("journalSort").value).map(row=>{
      const o=row.outcomes?.[days];
      const el=make("article",null,"journal-row");
      const identity=make("div");
      const heading=make("button",`#${row.rank}　${row.code} ${row.name||""}`,"btn btn-ghost");
      heading.type="button";
      heading.addEventListener("click",()=>stockLink?.(row.code));
      identity.append(heading,make("p",`${[row.exchange,row.sector].filter(Boolean).join(" · ")}${finite(row.score)?` · ${row.scoreLabel || "原始分數"} ${row.score}`:""}`));
      const detail=make("details");
      detail.append(make("summary","原始入選線索"));
      for (const why of Array.isArray(row.reasons)?row.reasons:[]) detail.append(make("p",why));
      if (Array.isArray(row.filtersPassed)) {
        detail.append(make("p", row.filtersPassed.length ? `凍結當下通過：${row.filtersPassed.join("、")}` : "凍結當下沒有通過新濾網。"));
        if (row.filterTags?.length) detail.append(make("p", `標記：${row.filterTags.join("、")}`));
      }
      if (!detail.querySelector("p")) detail.append(make("p","原始快照未提供額外線索。"));
      const result=make("div");
      const done=o?.status==="realized" && finite(o.netReturnPct);
      if (done) {
        result.append(make("div","淨 "+pct(o.netReturnPct),`journal-result ${o.netReturnPct>0?"positive":o.netReturnPct<0?"negative":""}`),
          make("p",`毛 ${pct(o.grossReturnPct)} ｜ 大盤 ${pct(compare(o))}`),
          make("p",`${o.entryDate} 開 ${price(o.entryPrice)} → ${o.exitDate} 收 ${price(o.exitPrice)}`));
      } else {
        result.append(make("div",o?.status==="unavailable"?"資料不足":"待結算","journal-result pending"),make("p",labelReason(o)));
        if (o?.entryDate && finite(o.entryPrice)) result.append(make("p",`${o.entryDate} 進場參考 ${price(o.entryPrice)}`));
      }
      el.append(identity,detail,result);
      return el;
    }));
  }
  function showMethod(m) {
    const notes = [
      "從名單實際公布後的下一個台灣交易日開盤起算，以第 5／20 個交易日收盤估算；休市不算。大盤為同期間加權價格指數（不扣費）。",
      "淨報酬使用示例手續費、賣出稅和滑價；不代表個人券商費率，不含股息與公司行動調整，缺價不補算。未結算或缺價不納入平均。",
      "這是原始名單追蹤，不是已證明獲利的交易策略。每個日期只歸檔一次，不用今天模型倒算舊日排名。"
    ];
    const fee=m?.fees;
    if (fee && ["commissionPerSidePct","stockSellTaxPct","etfSellTaxPct","slippagePerSidePct"].every(k=>finite(fee[k]))) {
      notes.push(`模型成本：每邊手續費 ${fee.commissionPerSidePct}%，每邊滑價 ${fee.slippagePerSidePct}%；賣出稅股票 ${fee.stockSellTaxPct}%、ETF ${fee.etfSellTaxPct}%。`);
    }
    const el=field("journalMethod");el.replaceChildren(...notes.map(t=>make("p",t)));
    const sources=make("p","價格來源：");
    for (const [name,url] of Object.entries(m?.sources || {})) {
      if (!/^https:\/\/(?:www\.)?(?:twse\.com\.tw|tpex\.org\.tw)\//.test(url)) continue;
      const link=make("a",name);link.href=url;link.target="_blank";link.rel="noopener noreferrer";
      sources.append(link,"　");
    }
    if (sources.querySelector("a")) el.append(sources);
  }
  function load() {
    if (promise) return promise;
    field("journalStatus").textContent="正在讀取已保存的名單…";
    field("journalRetry").hidden=true;
    promise=fetch("/data/pick_journal.json",{cache:"no-store"}).then(resp=>{
      if (!resp.ok) throw new Error("journal fetch failed");
      return resp.json();
    }).then(raw=>{
      if (!Array.isArray(raw.cohorts)) throw new Error("invalid journal");
      model=raw;
      const select=field("journalCohort");
      const label = (c) => c.captureMode === "observed-seed"
        ? `${c.publishedDate} 觀察種子（行情 ${c.sourceTradeDate}）`
        : c.captureMode === "post-close-backfill" ? `${c.publishedDate} 收盤回補` : c.publishedDate;
      opts(select,raw.cohorts.map(c=>[c.id,label(c)]),select.value);
      showMethod(raw.methodology);
      drawCohort(raw.cohorts.find(c=>c.id===select.value));
    }).catch(()=>{
      field("journalStatus").textContent="成績簿資料暫時無法讀取，請重試。";
      field("journalRetry").hidden=false;
      promise=null;
    });
    return promise;
  }
  function open(el, link) {
    if (!el) return;
    parent=el; stockLink=link;
    if (!el.dataset.journalBound) {
      el.dataset.journalBound="true";
      field("journalCohort").addEventListener("change",()=>drawCohort(model?.cohorts.find(c=>c.id===field("journalCohort").value)));
      field("journalGroup").addEventListener("change",draw);
      field("journalSort").addEventListener("change",draw);
      field("journalRetry").addEventListener("click",load);
      const buttons=[...el.querySelectorAll("[data-journal-days]")];
      buttons.forEach(button=>button.addEventListener("click",()=>{
        days=button.dataset.journalDays;
        buttons.forEach(b=>b.setAttribute("aria-pressed",String(b===button)));
        draw();
      }));
    }
    return model ? draw() : load();
  }
  /* TRACK_1213：某一類名單（潛力股／優質好股）所有已存檔名單，第 5 個交易日的平均表現。沒存過就回 null。 */
  function presetTrack(raw, group, min) {
    if (!raw || !Array.isArray(raw.cohorts)) return null;
    const rows = raw.cohorts.flatMap(c => Array.isArray(c.groups?.[group]) ? c.groups[group] : []);
    const st = stats(rows, "d5");
    const need = min || 20;
    return {listed:rows.length, done:st.done, mean:st.mean, excess:st.excess, benchmarkCount:st.benchmarkCount, min:need,
      enough: st.done >= need && st.mean != null};
  }
  root.AlphaTWJournal={open,presetTrack};
  if (typeof module !== "undefined") module.exports={stats,sorted,pct,presetTrack,captureMissNote,isClosedSession};
})(typeof window === "undefined" ? globalThis : window);
