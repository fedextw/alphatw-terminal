const {analyze}=require("../assets/news-impact-rules");
const {normalizeRow,SOURCES:EXCHANGES}=require("./event-radar")._test;

const SOURCES=[
 {id:"twse",label:"證交所｜上市重大訊息",type:"tw",kind:"official",url:EXCHANGES[0].url,site:"https://mops.twse.com.tw/",exchange:EXCHANGES[0]},
 {id:"tpex",label:"櫃買中心｜上櫃重大訊息",type:"tw",kind:"official",url:EXCHANGES[1].url,site:"https://mops.twse.com.tw/",exchange:EXCHANGES[1]},
 {id:"nvidia",label:"NVIDIA 官方新聞",type:"rss",kind:"official",url:"https://nvidianews.nvidia.com/rss.xml",site:"https://nvidianews.nvidia.com/",hosts:["nvidianews.nvidia.com","www.nvidia.com"]},
 {id:"fed",label:"美國聯準會｜貨幣政策",type:"rss",kind:"official",url:"https://www.federalreserve.gov/feeds/press_monetary.xml",site:"https://www.federalreserve.gov/feeds/feeds.htm",hosts:["www.federalreserve.gov","federalreserve.gov"]},
 {id:"ecb",label:"歐洲央行｜新聞稿",type:"rss",kind:"official",url:"https://www.ecb.europa.eu/rss/press.html",site:"https://www.ecb.europa.eu/",hosts:["www.ecb.europa.eu","ecb.europa.eu"]},
 {id:"bis-us",label:"美國商務部 BIS｜聯邦公報",type:"bis",kind:"official",url:"https://www.federalregister.gov/api/v1/documents.json?per_page=16&conditions%5Bagencies%5D%5B%5D=industry-and-security-bureau",site:"https://www.federalregister.gov/agencies/industry-and-security-bureau",hosts:["www.federalregister.gov","federalregister.gov"]},
 {id:"media",label:"媒體標題｜全球晶片與台積電",type:"rss",kind:"media",url:"https://news.google.com/rss/search?q=semiconductor%20TSMC%20when%3A7d&hl=en-US&gl=US&ceid=US%3Aen",site:"https://news.google.com/",hosts:["news.google.com"]},
];
const TTL=10*60e3, MAX_STALE=3*60*60e3, MAX_BYTES=512*1024;
const latest=new Map(), inflight=new Map(), cooldown=new Map();
const administrative=/董事會(?:召開|日期|通過財務報告)|董事異動|獨立董事|股東常會(?:召開|日期)|受邀參加.*法人說明會|例行性公告|每月資金貸與及背書|背書保證.*達/i;
const decode=s=>String(s||"").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,"$1").replace(/&#(x[\da-f]+|\d+);|&(amp|quot|apos|lt|gt|nbsp);/gi,(all,n,k)=>{
  if(k) return ({amp:"&",quot:'"',apos:"'",lt:"<",gt:">",nbsp:" "})[k.toLowerCase()]||"";
  const p=n[0].toLowerCase()==="x"?parseInt(n.slice(1),16):Number(n);
  return Number.isInteger(p)&&p>0&&p<=0x10ffff&&!(p>=0xd800&&p<=0xdfff)?String.fromCodePoint(p):"";
});
const clean=(value,n=360)=>decode(value).replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim().slice(0,n);
const tag=(s,n)=>new RegExp("<"+n+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+n+">","i").exec(s)?.[1]||"";
function link(value,src) {
 try {const u=new URL(decode(value).trim()); return u.protocol==="https:"&&src.hosts?.includes(u.hostname)&&!u.username&&!u.password?u.href:src.site;} catch{return src.site;}
}
function at(value,now=Date.now()) {
  const tick=Date.parse(value);
  return Number.isFinite(tick)&&tick<=now+12*3600e3&&tick>=now-14*86400e3?new Date(tick).toISOString():null;
}
function parsePayload(body,src,now=Date.now()) {
  if (src.type==="rss") {
    if (!/<rss[\s>]/i.test(body) || !/<channel[\s>]/i.test(body)) throw Error("invalid RSS");
    return [...body.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].slice(0,60).flatMap(([,item])=>{
      const date=at(clean(tag(item,"pubDate")),now);
      const publisher=src.kind==="media"?clean(tag(item,"source"),55):null;
      let title=clean(tag(item,"title"));
      if(publisher&&title.endsWith(" - "+publisher))title=title.slice(0,-3-publisher.length);
      if(!date||!title)return [];
      return [{title,date,url:link(tag(item,"link"),src),publisher,
               context:src.kind==="official"?clean(tag(item,"description"),500):""}];
    });
  }
  const raw=JSON.parse(body);
  if(src.type==="tw"){
    if(!Array.isArray(raw))throw Error("invalid exchange payload");
    return raw.slice(0,600).flatMap(row=>{
      if(!row || typeof row!=="object")return [];
      const parsed=normalizeRow(row,src.exchange);
      if(!parsed || administrative.test(parsed.title))return [];
      // Missing publication clock is kept as date-only instead of implying a real time.
      const date=at(parsed.date+"T"+(parsed.time||"00:00:00")+"+08:00",now);
      return date?[{title:parsed.title,date,dateOnly:!parsed.time,asPublished:parsed.date,url:src.site,issuer:{code:parsed.code,name:parsed.name}}]:[];
    });
  }
  if(src.type==="bis"){
    if(!Array.isArray(raw.results))throw Error("invalid federal register payload");
    return raw.results.slice(0,25).flatMap(row=>{
      const date=at(String(row.publication_date||"")+"T00:00:00-05:00",now);
      const title=clean(row.title);
      return date&&title?[{title,date,dateOnly:true,asPublished:row.publication_date,policyFinal:row.type==="Rule",url:link(row.html_url,src),context:clean(row.abstract,500)}]:[];
    });
  }
  return [];
}
async function readCapped(res){
  const rd=res.body?.getReader();
  if(!rd)throw Error("missing body");
  let out="",bytes=0;
  const d=new TextDecoder();
  while(true){
    const {done,value}=await rd.read();
    if(done)return out+d.decode();
    bytes+=value.byteLength;
    if(bytes>MAX_BYTES){await rd.cancel();throw Error("response too large");}
    out+=d.decode(value,{stream:true});
  }
}
async function load(src,now=Date.now()){
 const old=latest.get(src.id);
 if(old && now-old.fetchedAt<TTL)return {...old,state:"ok"};
 if(inflight.has(src.id))return inflight.get(src.id);
 const fallback=()=>old&&now-old.fetchedAt<MAX_STALE?{...old,state:"cached"}:{state:"unavailable",items:[],fetchedAt:null};
 if((cooldown.get(src.id)||0)>now)return fallback();
 const p=(async()=>{
  try{
    const res=await fetch(src.url,{signal:AbortSignal.timeout(6200),redirect:"error",headers:{Accept:src.type==="rss"?"application/rss+xml,application/xml,text/xml":"application/json"}});
    if(!res.ok)throw Error("feed unavailable");
    const items=parsePayload(await readCapped(res),src,now);
    const bundle={items,fetchedAt:Date.now(),state:"ok"};
    latest.set(src.id,bundle);cooldown.delete(src.id);return bundle;
  }catch{cooldown.set(src.id,Date.now()+45000);return fallback();}
 })();
 inflight.set(src.id,p);
 try{return await p;}finally{inflight.delete(src.id);}
}
function compile(results,now) {
 const seen=new Set();
 const all=results.flatMap(([src,x])=>x.items.map(item=>({src,state:x.state,item})))
   .sort((a,b)=>b.item.date.localeCompare(a.item.date)||(a.src.kind==="official"?0:1)-(b.src.kind==="official"?0:1));
 const enriched=all.flatMap(({src,state,item})=>{
   if(Date.parse(item.date)<now-14*86400e3)return [];
   const impact=analyze(item.title,{kind:src.kind,issuer:item.issuer,context:item.context,policyFinal:item.policyFinal});
   if(!impact.topics.length&&!impact.stocks.length)return [];
   const key=item.title.normalize("NFKC").toLowerCase().replace(/[\p{P}\s]/gu,"");
   if(seen.has(key))return [];
   seen.add(key);
   const {context,issuer,policyFinal,...publicItem}=item;
   return [{...publicItem,source:src.label,kind:src.kind,state,impact}];
 });
 // Keep enough room for different publishers and both direct and indirect events.
 const cap=new Map();
 const worth = x => (x.impact.direction!=="unknown"?2:0)+(x.kind==="official"?1:0);
 return enriched.sort((a,b)=>worth(b)-worth(a)||b.date.localeCompare(a.date))
   .filter(x=>{const n=cap.get(x.source)||0;cap.set(x.source,n+1);return n<18;}).slice(0,90);
}
async function handler(req,res) {
 if(req.method!=="GET") {res.setHeader("Allow","GET");return res.status(405).json({error:"METHOD_NOT_ALLOWED"});}
 const now=Date.now();
 const results=await Promise.all(SOURCES.map(async src=>[src,await load(src,now)]));
 const sources=results.map(([src,x])=>({id:src.id,label:src.label,url:src.site,kind:src.kind,state:x.state,checkedAt:x.fetchedAt?new Date(x.fetchedAt).toISOString():null}));
 res.setHeader("Cache-Control","no-store");
 res.setHeader("Vercel-CDN-Cache-Control","public, s-maxage=300, stale-while-revalidate=120");
 return res.status(sources.every(s=>s.state==="unavailable")?503:200).json({items:compile(results,now),sources,checkedAt:new Date(now).toISOString(),rangeDays:14});
}
module.exports=handler;
module.exports._test={parsePayload,compile,link,SOURCES};
