const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../api/event-radar.js');
const {_test: {normalizedDate, normalizeRow, SOURCES}} = api;
const {_test: {sortEvents, collectLocalEvents, codesFrom}} = require('../assets/event-radar.js');

test('parses Taiwanese dates and rejects invalid calendar values', () => {
  for (const [raw,expected] of [['115/12/03','2026-12-03'],['2026-12-03','2026-12-03'],['1150230',''],['1150012',''],['', '']]) {
    assert.equal(normalizedDate(raw),expected);
  }
  assert.equal(normalizedDate('11510',true),'2026-10');
});
const notice = {'公司代號':'2330','公司名稱':'台積電','主旨 ':'公告法人說明會','發言日期':'1151202','發言時間':'95631','說明':'1.召開法人說明會之日期：115/12/6'};
const rev = {'公司代號':'2330','公司名稱':'台積電','出表日期':'1151117','資料年月':'11510','營業收入-當月營收':'120,000','營業收入-去年當月營收':'80,000','營業收入-去年同月增減(%)':'50'};

test('keeps real meeting and announcement dates separate',()=> {
  const row=normalizeRow(notice,SOURCES[0]);
  assert.equal(row.type,'法說公告');
  assert.equal(row.date,'2026-12-02');
  assert.equal(row.scheduled,'2026-12-06');
  assert.equal(row.time,'09:56:31');
  assert.equal(normalizeRow({...notice,'說明':'日期待公布','事實發生日':'1151203'},SOURCES[0]).scheduled,null);
  assert.equal(normalizeRow({Date:'1151202','發言日期':'1151201',SecuritiesCompanyCode:'6126',CompanyName:'信音','主旨':'股東會公告','發言時間':'337'},SOURCES[1]).time,'00:03:37');
});
test('parses monthly baseline and preserves unavailable values',()=> {
  const row=normalizeRow(rev,SOURCES[2]);
  assert.deepEqual([row.period,row.date,row.amount,row.previousYear,row.yoy],['2026-10','2026-11-17',120000,80000,50]);
  assert.equal(normalizeRow({...rev,'營業收入-去年當月營收':'-','營業收入-去年同月增減(%)':''},SOURCES[2]).previousYear,null);
  assert.equal(normalizeRow({...rev,'資料年月':'11513'},SOURCES[2]),null);
});
test('does not create exchange warnings from price volatility labels',()=>{
  const stocks = new Map([
    ['2330',{name:'台積電',riskFlags:['⚠️ 追高注意']}],
    ['6126',{name:'信音',exchange:'上櫃',riskFlags:['🚨 處置股','⚠️ 注意股']}],
  ]);
  const list=collectLocalEvents(['2330','6126'],stocks,{exDividendCalendar:[{code:'2330',exDate:'2026-12-12',cashDividend:5},{code:'2330',exDate:'2026-12-12',cashDividend:5},{code:'8888',exDate:'2026-12-12'}],dataHealth:{sources:{riskWarnings:{usedCache:true,lastSuccessAt:'2026-12-02 01:00:00'}}}});
  assert.equal(list.length,3);
  assert.equal(list[0].type,'除權息');
  assert.equal(list[1].dateKind,'快照核對');
  assert.match(list[1].detail,/快取/);
  assert.match(list[1].sourceUrl,/^https:\/\/www\.tpex\.org\.tw\//);
  assert.equal(sortEvents(list,'2026-12-03')[0].scheduled,'2026-12-12');
  assert.deepEqual(codesFrom(['2330','2330',{code:'00878'},'bad','anything.com']),['2330','00878']);
});

function capture() {
  return {code:0,h:{},data:null,setHeader(k,v){this.h[k]=v;},status(code){this.code=code;return this;},json(data){this.data=data;return this;}};
}
test('route filters official data and preserves partial-source errors without invented values',async()=>{
  const nativeFetch=global.fetch;
  global.fetch=async (url)=>{
    if(url.includes('t187ap04_L')) return {ok:true,json:async()=>[notice,notice,{...notice,'公司代號':'2303'}]};
    if(url.includes('t187ap05_L')) return {ok:true,json:async()=>[rev]};
    if(url.includes('t187ap04_O')) return {ok:true,json:async()=>[]};
    if(url.includes('t187ap05_O')) return {ok:false};
    throw Error('unexpected URL');
  };
  try {
    const res=capture();
    await api({method:'GET',query:{codes:'2330,00878'}},res);
    assert.equal(res.code,200);
    assert.equal(res.h['Cache-Control'],'private, no-store');
    assert.equal(res.data.events.length,2);
    assert.ok(res.data.events.every(e=>e.code==='2330'));
    assert.equal(res.data.sources.find(s=>s.id==='tpex-revenue').status,'unavailable');
    const bad=capture();
    await api({method:'GET',query:{codes:'2330,not-a-code'}},bad);
    assert.equal(bad.code,400);
    const post=capture();
    await api({method:'POST'},post);
    assert.equal(post.code,405);
    assert.equal(post.h.Allow,'GET');
  } finally {global.fetch=nativeFetch;}
});

test('browser renderer shows local events first, then official data, with safe category filters',async()=>{
  const vm=require('node:vm');
  const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../assets/event-radar.js'),'utf8');
  class Element {
    constructor(tag){this.tag=tag;this.style={};this.childNodes=[];this.events={};this.attributes={};this.value='';}
    set textContent(t){this.value=t;this.childNodes=[];}
    get textContent(){return this.value+this.childNodes.map(x=>x instanceof Element?x.textContent:x).join(' ');}
    append(...list){this.childNodes.push(...list);}
    replaceChildren(...list){this.childNodes=list;}
    setAttribute(k,v){this.attributes[k]=v;}
    addEventListener(k,v){this.events[k]=v;}
    querySelector(){return null;}
    find(tag,text){
      if(this.tag===tag&&this.textContent===text) return this;
      for(const e of this.childNodes) if(e instanceof Element){const a=e.find(tag,text);if(a) return a;}
      return null;
    }
  }
  const root=new Element('section');
  let resolve; const response=new Promise(p=>{resolve=p;});
  let requested;
  const window={document:{createElement:tag=>new Element(tag)},fetch:url=>{requested=url;return response;}};
  vm.runInNewContext(source,{window,URL,AbortSignal});
  window.AlphaTWEventRadar.render(root,{watchlist:['2330'],stocks:[],summary:{exDividendCalendar:[{code:'2330',name:'台積電',exDate:'2026-12-12',cashDividend:5}]}});
  assert.match(root.textContent,/自選股事件雷達/);
  assert.match(root.textContent,/每股現金 5 元/);
  assert.equal(requested,'/api/event-radar?codes=2330');
  resolve({ok:true,json:async()=>({events:[{...normalizeRow(notice,SOURCES[0]),title:'<unsafe-test>',sourceUrl:'javascript:ignored'}],sources:[{label:'上市重大訊息',status:'cached'}]})});
  await new Promise(p=>setImmediate(p));
  assert.match(root.textContent,/部分資料源未更新/);
  assert.match(root.textContent,/<unsafe-test>/);
  assert.equal(root.find('a','證交所 OpenAPI'),null);
  assert.equal(root.find('span','證交所 OpenAPI').tag,'span');
  root.find('button','法說公告').events.click();
  assert.doesNotMatch(root.textContent,/每股現金 5 元/);
  assert.match(root.textContent,/會議 2026-12-06/);
});
