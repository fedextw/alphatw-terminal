(function (root) {
  "use strict";
  const WORDS={up:"可能偏多",down:"可能偏空",mixed:"多空皆有",unknown:"方向待確認"};
  const STATUS={ok:"可用",cached:"快取備援",unavailable:"暫時無法連線"};
  const TZ=new Intl.DateTimeFormat("zh-TW",{timeZone:"Asia/Taipei",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  let parent,hooks,payload,promise,loadedAt=0,visible=10,refreshTimer;
  const find=id=>parent.querySelector("#"+id);
  function element(tag,text,css){
    const e=parent.ownerDocument.createElement(tag);
    if(text!=null)e.textContent=String(text);
    if(css)e.className=css;
    return e;
  }
  function anchor(url,text) {
    try{
      const parsed=new URL(url);
      if(parsed.protocol!=="https:"||parsed.username||parsed.password)return null;
      const a=element("a",text);a.href=parsed.href;a.target="_blank";a.rel="noopener noreferrer";return a;
    }catch{return null;}
  }
  function time(value){const d=new Date(value); return value&&Number.isFinite(+d)?TZ.format(d):"時間未回傳";}
  function card(item,isDemo=false){
    const i=item.impact;
    const c=element("article",null,"news-card");
    const meta=element("div",null,"news-card-meta");
    meta.append(element("span",WORDS[i.direction]||WORDS.unknown,"news-dir "+(WORDS[i.direction]?i.direction:"unknown")),
      element("span",isDemo?"文字情境｜未查證":item.kind==="official"?"官方來源｜方向仍是推估":"媒體標題｜需查證"));
    if(!isDemo&&item.state==="cached")meta.append(element("span","來源快取備援"));
    if(!isDemo)meta.append(element("span",item.dateOnly?(item.asPublished||item.date?.slice(0,10))+"（來源日期）":time(item.date)+"（台灣）"));
    c.append(meta,element("h2",i.headline));
    if(!isDemo)c.append(element("p",i.direction==="unknown"?item.title:(i.topics||[]).join("・")));
    const impacts=element("div",null,"news-stocks");
    for(const x of i.impacts){
      if(x.code)continue;
      impacts.append(element("span",`${x.name}：${WORDS[x.direction]||WORDS.unknown}（${x.relation}）`));
    }
    for(const s of i.stocks){
      const b=element("button",`${s.code} ${s.name} ›`,"btn btn-ghost btn-sm");
      b.type="button";b.setAttribute("aria-label",`查看 ${s.code} ${s.name}個股`);b.title=s.relation||"原文提及";
      b.addEventListener("click",()=>hooks.openStock?.(s.code));impacts.append(b);
    }
    if(impacts.hasChildNodes())c.append(impacts);
    c.append(element("p",i.why),element("p",`接著查：${i.check}`));
    if(!isDemo){
      const extra=element("details");
      extra.append(element("summary","原文、來源與判讀範圍"),
        element("p",item.title),element("p",`來源：${item.publisher?`${item.publisher}（Google News 索引）`:item.source}｜${i.level}`),element("p",i.horizon));
      const a=anchor(item.url,item.kind==="media"?"開啟媒體原文索引 ↗":"開啟公告或官方查詢 ↗");
      if(a)extra.append(a);c.append(extra);
    }
    return c;
  }
  function selectItems(data,{topic="",direction="",query="",watch=null}={}) {
    const q=query.trim().toLowerCase();
    return data.filter(x=>(!topic||x.impact.topics.includes(topic))&&(!direction||x.impact.direction===direction)&&
      (!q||[x.title,x.impact.headline,...x.impact.stocks.flatMap(s=>[s.code,s.name]),...x.impact.impacts.map(s=>s.name)].some(s=>String(s).toLowerCase().includes(q)))&&
      (!watch||x.impact.stocks.some(s=>watch.has(s.code))));
  }
  function draw(){
    if(!payload)return;
    const feed=find("newsFeed"),holder=find("newsSources"),watch=find("newsWatch").checked;
    const all=payload.items||[];
    const items=selectItems(all,{topic:find("newsTopic").value,direction:find("newsDirection").value,query:find("newsQuery").value,
      watch:watch?new Set(hooks.watchlist?.()||[]):null});
    holder.replaceChildren(...(payload.sources||[]).map(s=>{
      const li=element("li"),a=anchor(s.url,s.label);
      li.append(a||element("span",s.label),`：${STATUS[s.state]||"待確認"}${s.checkedAt?" · "+time(s.checkedAt):""}`);return li;
    }));
    const unavailable=(payload.sources||[]).filter(s=>s.state==="unavailable").length;
    const cached=(payload.sources||[]).filter(s=>s.state==="cached").length;
    find("newsStatus").textContent=`近 ${payload.rangeDays||14} 天｜符合 ${items.length} 則（顯示 ${Math.min(items.length,visible)} 則）｜最後檢查 ${time(payload.checkedAt)}`+
      (unavailable||cached?`｜${unavailable} 個來源暫時無法連線、${cached} 個使用快取`:"");
    feed.replaceChildren(...items.slice(0,visible).map(x=>card(x)));
    if(!items.length)feed.append(element("p",unavailable?"目前沒有符合的項目，部分來源無法連線，並不代表市場沒有新聞。":"目前沒有符合的項目，請調整篩選條件。","card"));
    find("newsMore").hidden=items.length<=visible;
  }
  async function load(force=false){
    if(promise)return promise;
    if(payload&&!force&&Date.now()-loadedAt<5*60e3){draw();return;}
    const b=find("newsRefresh");b.disabled=true;find("newsStatus").textContent="正在檢查新聞來源…";
    promise=(async()=>{
      try{
        const r=await fetch("/api/news-impact",{signal:AbortSignal.timeout(10500),cache:"no-store"});
        const next=await r.json();
        if(![200,503].includes(r.status)||!Array.isArray(next.items)||!Array.isArray(next.sources))throw Error("invalid");
        payload=next; loadedAt=r.ok?Date.now():0;
        const topic=find("newsTopic"),old=topic.value;
        const choices=[...new Set(payload.items.flatMap(x=>x.impact.topics))].sort();
        topic.replaceChildren(new Option("全部主題",""),...choices.map(s=>new Option(s,s)));
        if(choices.includes(old))topic.value=old;
        draw();
      }catch{
        find("newsStatus").textContent="暫時讀不到新聞雷達；請按更新重試。"+(payload?" 下方保留上次結果。":"");
      }finally{b.disabled=false;promise=null;}
    })();
    return promise;
  }
  function open(target,io) {
    parent=target;hooks=io;
    if(!parent.dataset.newsBound){
      parent.dataset.newsBound="1";
      for(const id of ["newsTopic","newsDirection","newsQuery","newsWatch"])find(id).addEventListener(id==="newsQuery"?"input":"change",()=>{visible=10;draw();});
      find("newsRefresh").addEventListener("click",()=>load(true));
      find("newsMore").addEventListener("click",()=>{visible+=10;draw();});
      find("newsTryExample").addEventListener("click",()=>{find("newsTryTitle").value="晶片開發訂單由台積電取得";find("newsTryForm").requestSubmit();});
      find("newsTryForm").addEventListener("submit",e=>{
        e.preventDefault();const title=find("newsTryTitle").value.trim();if(!title)return;
        find("newsTryResult").replaceChildren(card({title,impact:root.AlphaTWNewsRules.analyze(title)},true));
      });
    }
    if(!refreshTimer)refreshTimer=window.setInterval(()=>{
      if(parent.classList.contains("active")&&!document.hidden)load();
    },10*60e3);
    return load();
  }
  root.AlphaTWNews={open};
  if(typeof module!=="undefined")module.exports={selectItems};
})(typeof window==="undefined"?globalThis:window);
