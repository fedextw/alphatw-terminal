/* Watchlist radar. Keep issuer content text-only, and links limited to exchange sites. */
(function (global) {
  'use strict';
  const TW_NOTICE = 'https://www.twse.com.tw/zh/announcement/notice.html';
  const TW_DISPOSAL = 'https://www.twse.com.tw/announcement/punish?response=html';
  const TW_DIVIDEND = 'https://www.twse.com.tw/zh/announcement/ex-right/twt48u.html';
  const TP_NOTICE = 'https://www.tpex.org.tw/openapi/v1/tpex_trading_warning_information';
  const TP_DISPOSAL = 'https://www.tpex.org.tw/openapi/v1/tpex_disposal_information';
  const MOPS = 'https://mops.twse.com.tw/';
  const CODE_RE = /^[0-9]{4,6}[A-Z]?$/;
  const TYPES = ['全部', '重大訊息', '法說公告', '月營收', '除權息', '注意／處置'];
  const requestCache = new Map(), rendering = new WeakMap();
  const safeDate = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value||'')) ? String(value) : '';
  const startOfTaiwanDate = () => new Date(Date.now()+8*3600*1000).toISOString().slice(0,10);
  const format = new Intl.NumberFormat('zh-TW', {maximumFractionDigits:2});
  const formatRevenue = v => v != null && Number.isFinite(Number(v)) ? format.format(Number(v))+' 仟元' : '未提供';
  function codesFrom(list) {
    return [...new Set((Array.isArray(list)?list:[]).map(s=>String(s?.code ?? s).trim().toUpperCase()).filter(c=>CODE_RE.test(c)))];
  }
  function stockMap(stocks) {
    if (stocks && typeof stocks.get==='function') return stocks;
    return new Map((Array.isArray(stocks)?stocks:[]).map(s=>[String(s.code),s]));
  }
  function collectLocalEvents(codes, stocks, summary) {
    const wanted = new Set(codes);
    const stockLookup = stockMap(stocks);
    const events=[], seen=new Set();
    const addDiv = (row) => {
      const code=String(row.code||'');
      const date=safeDate(row.exDate);
      if (!wanted.has(code)||!date||seen.has(code+' '+date)) return;
      seen.add(code+' '+date);
      const cash=Number(row.cashDividend);
      const stock=Number(row.stockDividend);
      const desc=[cash>0?'每股現金 '+format.format(cash)+' 元':'',stock>0?'股票股利 '+format.format(stock):''].filter(Boolean);
      events.push({code,name:row.name||stockLookup.get(code)?.name||'',type:'除權息',title:row.exType?'除權息（'+row.exType+'）':'除權息',date,
        scheduled:date, detail:desc.join(' · ')||'詳細股利以公告為準',source:'除權息預告快照',sourceUrl:TW_DIVIDEND});
    };
    for (const row of summary?.exDividendCalendar||[]) addDiv(row);
    for (const code of wanted) {
      const s=stockLookup.get(code);
      if (!s) continue;
      const risk=s.riskFlags||[];
      const tpex=s.exchange==='上櫃'||s.market==='上櫃';
      const status=summary?.dataHealth?.sources?.riskWarnings;
      const checked=safeDate(String(status?.lastSuccessAt||'').slice(0,10));
      const provideRisk=(title, url)=>{
        events.push({code,name:s.name,type:'注意／處置',title,date:checked,dateKind:'快照核對',detail:
          (status?.usedCache?'上次可用快取 · ':'系統快照 · ')+(title==='處置股'?'請查官方處置期間及措施。':'請查官方公告日期及原因。'),
          source:tpex?'櫃買中心':'證交所',sourceUrl:url});
      };
      if (risk.some(f=>/^\s*(?:🚨\s*)?處置股\s*$/.test(f))) provideRisk('處置股',tpex?TP_DISPOSAL:TW_DISPOSAL);
      if (risk.some(f=>/^\s*(?:⚠️?\s*)?注意股\s*$/.test(f))) provideRisk('注意股',tpex?TP_NOTICE:TW_NOTICE);
    }
    return events;
  }

  function sortEvents(events, today=startOfTaiwanDate()) {
    return events.slice().sort((a,b)=>{
      const aDay=a.scheduled||a.date||a.period||'', bDay=b.scheduled||b.date||b.period||'';
      const aNext=Boolean(a.scheduled&&a.scheduled>=today), bNext=Boolean(b.scheduled&&b.scheduled>=today);
      if (aNext!==bNext) return Number(bNext)-Number(aNext);
      return aNext?aDay.localeCompare(bDay):bDay.localeCompare(aDay)||(b.time||'').localeCompare(a.time||'');
    });
  }

  function request(codes) {
    const key=codes.slice().sort().join(',');
    const old=requestCache.get(key);
    if (old && old.until>Date.now()) return old.promise;
    const entry={until:Date.now()+3*60*1000};
    entry.promise=global.fetch('/api/event-radar?codes='+encodeURIComponent(key), {signal:AbortSignal.timeout(17_000)})
      .then(res=>{if(!res.ok) throw new Error('event source unavailable'); return res.json();})
      .then(data=>{if(!Array.isArray(data?.events)||!Array.isArray(data?.sources)) throw new Error('invalid response'); return data;})
      .catch(error=>{entry.until=Date.now()+30_000; throw error;});
    if(requestCache.size>=24) requestCache.delete(requestCache.keys().next().value);
    requestCache.set(key,entry);
    return entry.promise;
  }

  function elem(tag,text='',className='') {
    const el=global.document.createElement(tag);
    if(text) el.textContent=text;
    if(className) el.className=className;
    return el;
  }
  function makeLink(text,href) {
    try {
      const url=new URL(href);
      if(url.protocol!=='https:'||!/(^|\.)(twse\.com\.tw|tpex\.org\.tw)$/.test(url.hostname)) return elem('span',text);
      const link=elem('a',text,'text-accent');
      link.href=url.href;
      link.target='_blank';
      link.rel='noopener noreferrer';
      return link;
    } catch { return elem('span',text); }
  }
  function build(state) {
    const {root,codes,local,upstream,phase}=state;
    const head=elem('header','','card-header');
    head.append(elem('h2','自選股事件雷達','card-title'));
    const sub=elem('p',codes.length?'依自選股整理近期公告、最新一期營收與除權息，不代表完整的上市櫃歷史。':'先加入一檔自選股，這裡會整理它的公司事件。','text-secondary');
    if(!codes.length){root.replaceChildren(head,sub);return;}
    const tabs=elem('div','','seg-tabs');
    tabs.style.cssText='display:flex;gap:6px;flex-wrap:wrap';
    tabs.setAttribute('aria-label','篩選事件類型');
    for (const name of TYPES) {
      const selected=state.active===name;
      const b=elem('button',name,'btn btn-sm '+(selected?'btn-primary':'btn-ghost'));
      b.type='button';
      b.setAttribute('aria-pressed',String(selected));
      b.addEventListener('click',()=>{state.active=name;state.limit=14;build(state);root.querySelector('[aria-pressed="true"]')?.focus();});
      tabs.append(b);
    }
    const studyInsights=global.AlphaTWStudyInsights||(typeof require==='function'?require('./study-insights.js'):null);
    const allMerged=[...local,...(upstream?.events||[])];
    const upcoming48h=studyInsights?.collectUpcoming48hEvents?studyInsights.collectUpcoming48hEvents(allMerged):[];
    let upcomingBox=null;
    if(upcoming48h.length){
      upcomingBox=elem('section','','upcoming-48h-box');
      upcomingBox.setAttribute('aria-label','未來 48 小時重點事件');
      const uTitle=elem('div','未來 48 小時重點事件（'+upcoming48h.length+' 筆）','upcoming-48h-title');
      const uList=elem('ul','','upcoming-48h-list');
      for(const item of upcoming48h){
        const uli=elem('li');
        const whenBadge=elem('span',item.whenLabel,'badge upcoming-48h-when');
        const typeBadge=elem('span',item.type,'badge badge-accent');
        const txt=elem('span',' '+item.code+' '+item.name+'・'+item.date+'・'+item.detail);
        uli.append(whenBadge,typeBadge,txt);
        uList.append(uli);
      }
      upcomingBox.append(uTitle,uList);
    }
    const feed=elem('ul');
    feed.style.cssText='display:grid;gap:8px;padding:0;list-style:none;margin:12px 0';
    const available=sortEvents([...local,...(upstream?.events||[])]).filter(e=>state.active==='全部'||e.type===state.active);
    for (const row of available.slice(0,state.limit)){
      const li=elem('li','','card');
      li.style.cssText='padding:10px 12px;margin:0;min-width:0';
      const title=elem('div','','text-primary');
      const type=elem('span',row.type,'badge badge-accent');
      type.style.marginRight='8px';
      title.append(type,elem('strong',row.code+' '+(row.name||'')));
      const info=elem('div',row.title,'text-primary');
      info.style.cssText='margin:4px 0;overflow-wrap:anywhere';
      const detail=row.type==='月營收'
        ? ['本期 '+formatRevenue(row.amount),'去年同期 '+formatRevenue(row.previousYear),row.yoy==null?'':'年增率 '+(row.yoy>0?'+':'')+format.format(row.yoy)+'%'].filter(Boolean).join(' · ')
        : row.detail||'';
      const pieces=[];
      if(row.scheduled&&row.type==='法說公告') pieces.push('會議 '+row.scheduled);
      if(row.date) pieces.push((row.type==='月營收'?'出表':row.dateKind|| (row.type==='除權息'?'除權息日':'公告'))+' '+row.date+(row.time?' '+row.time:''));
      if(detail) pieces.push(detail);
      const meta=elem('div',pieces.join(' · '),'text-secondary');
      meta.style.cssText='font-size:.85rem;margin-bottom:4px;overflow-wrap:anywhere';
      const via=makeLink(row.source||'官方來源',row.sourceUrl);
      via.style.fontSize='.85rem';
      li.append(title,info,meta,via);
      feed.append(li);
    }
    if(!available.length) feed.append(elem('li',phase==='loading'?'正在讀取公告…':'目前已取得的資料沒有這類相符事件。','text-muted'));
    const status=elem('p','','text-muted');
    status.setAttribute('role','status');
    status.style.cssText='font-size:.85rem;margin:8px 0';
    if (phase==='loading') status.textContent='讀取證交所與櫃買中心的公告中…';
    else if(phase==='error') status.textContent='暫時無法載入公司公告，仍可查看已取得的除權息與風險快照。';
    else if (upstream) {
      const unavailable=upstream.sources.filter(s=>s.status!=='ok');
      status.textContent=unavailable.length?'部分資料源未更新：'+unavailable.map(s=>s.label+(s.status==='cached'?'（備援快取）':'（暫無資料）')).join('、'):'公司公告與最新一期營收已載入。';
    }
    if(state.originalLength>codes.length) status.append(' 這次只顯示前 '+codes.length+' 檔自選股。');
    const refs=elem('p');
    refs.style.cssText='font-size:.85rem;margin:6px 0 0';
    refs.append('官方查詢：',makeLink('公開資訊觀測站',MOPS),' · ',makeLink('證交所除權息預告',TW_DIVIDEND));
    const more=elem('button','再顯示 14 筆','btn btn-ghost btn-sm');
    more.type='button';
    more.addEventListener('click',()=>{state.limit+=14;build(state);root.querySelector('ul li:nth-child('+(state.limit-13)+')')?.scrollIntoView({block:'nearest'});});
    root.replaceChildren(head,sub,...(upcomingBox?[upcomingBox]:[]),tabs,feed,...(available.length>state.limit?[more]:[]),status,refs);
  }
  function render(root,{watchlist,stocks,summary}={}) {
    if(!root||!global.document) return;
    const all=codesFrom(watchlist), codes=all.slice(0,40);
    const key=codes.join(',');
    const local=collectLocalEvents(codes,stocks,summary);
    let state=rendering.get(root);
    if(state&&state.key===key&&Date.now()<state.refreshAt){
      const localKey=JSON.stringify(local);
      if(state.localKey!==localKey){state.local=local;state.localKey=localKey;build(state);}
      return;
    }
    state={root,key,codes,originalLength:all.length,local,localKey:JSON.stringify(local),active:state?.active||'全部',
      limit:14,upstream:null,phase:codes.length?'loading':'ready',refreshAt:Date.now()+3*60*1000};
    rendering.set(root,state);
    build(state);
    if(!codes.length) return;
    request(codes).then(data=>{
      if(rendering.get(root)!==state) return;
      state.upstream=data;state.phase='ready';build(state);
    }).catch(()=>{
      if(rendering.get(root)!==state) return;
      state.phase='error';state.refreshAt=Date.now()+30_000;build(state);
    });
  }
  const api={render};
  if (typeof module!=='undefined'&&module.exports) module.exports={...api,_test:{collectLocalEvents,sortEvents,codesFrom}};
  else global.AlphaTWEventRadar=api;
})(typeof window!=='undefined'?window:globalThis);
