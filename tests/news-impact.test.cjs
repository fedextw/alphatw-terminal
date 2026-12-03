const {test}=require("node:test");
const assert=require("node:assert/strict");
const {analyze}=require("../assets/news-impact-rules");
const {selectItems}=require("../assets/news-impact");
const {parsePayload,compile,link,SOURCES}=require("../api/news-impact")._test;

test("only a clear direct recipient receives a directional chip-order assessment",()=>{
  for(const title of ["台積電取得晶片開發訂單","晶片開發訂單由台積電取得","TSMC wins a major chip contract"]){
    const a=analyze(title,{kind:"official"});
    assert.equal(a.direction,"up");assert.deepEqual(a.impacts.map(x=>x.code),["2330"]);
    assert.match(a.check,/金額/);
  }
  const a=analyze("台積電流失先進製程訂單",{kind:"media"});
  assert.equal(a.direction,"down");assert.match(a.level,/待查證/);
});
test("does not promote mentions, supplier actions, rumors, or product news to a stock signal",()=>{
  for(const s of ["台積電發展先進晶片","台積電的供應商獲得訂單","傳台積電取得晶片訂單","台積電尚未取得訂單","TSMC could win a chip order","NVIDIA announces new chip","台積電取消供應商訂單","TSMC CEO wins award","TSMC's customer wins a chip order"]){
    const r=analyze(s,{kind:"media"});assert.equal(r.direction,"unknown",s);
    assert.equal(r.impacts.length,0);
  }
});
test("rates classify only explicit action and never auto-assign individual stocks",()=>{
  const a=analyze("Fed lowers interest rates by 25 basis points",{kind:"official"});
  assert.equal(a.direction,"up");assert.equal(a.stocks.length,0);assert.equal(a.impacts[1].direction,"mixed");
  assert.equal(analyze("Federal Reserve issues FOMC statement",{kind:"official"}).direction,"unknown");
});
test("export final rule allows mixed exposures and no unsupported individual names",()=>{
 const a=analyze("Final rule: new semiconductor export controls",{kind:"official"});
 assert.equal(a.direction,"mixed");assert.equal(a.stocks.length,0);
});
test("RSS parsing decodes only bounded titles and strips media source suffix",()=>{
 const pub=new Date("2026-12-03T02:00:00Z").toUTCString();
 const s=SOURCES.find(x=>x.id==="media");
 const xml=`<rss><channel><item><title>TSMC wins a chip order &amp; ramps up - Example Press</title><source>Example Press</source><description>Not passed from media</description><link>https://news.google.com/rss/articles/abcd</link><pubDate>${pub}</pubDate></item></channel></rss>`;
 const [a]=parsePayload(xml,s,Date.parse(pub));
 assert.equal(a.title,"TSMC wins a chip order & ramps up");assert.equal(a.publisher,"Example Press");
 assert.equal(a.context,"");assert.equal(link("javascript:alert(1)",s),s.site);
});
test("dedupe and exclude stale input; partial provider failure doesn't erase results",()=>{
 const now=Date.parse("2026-12-03T02:00:00Z");const s=SOURCES[2];
 const a={title:"NVIDIA announces new chip",date:new Date(now).toISOString(),url:s.site};
 const gone={...a,title:"TSMC wins a chip order",date:"2026-01-01T00:00:00Z"};
 assert.equal(compile([[s,{state:"cached",items:[a,a,gone]}],[SOURCES[3],{state:"unavailable",items:[]}]],now).length,1);
});
test("topic, direction, ticker and local watchlist filters compose",()=>{
 const pos={title:"TSMC wins a chip order",impact:analyze("TSMC wins a chip order")};
 const other={title:"NVIDIA chip",impact:analyze("NVIDIA chip")};
 assert.deepEqual(selectItems([pos,other],{topic:"半導體與 AI",direction:"up",query:"2330",watch:new Set(["2330"])}),[pos]);
 assert.deepEqual(selectItems([pos,other],{watch:new Set(["00878"])}),[]);
});


test("explicit official cloud commercialization is an indirect industry scenario only",()=>{
 const text="NVIDIA and AWS Bring Vera Rubin to General Availability on Amazon EC2";
 const a=analyze(text,{kind:"official"});
 assert.equal(a.direction,"up");
 assert.equal(a.stocks.length,0);
 assert.match(a.impacts[0].name,/AI 伺服器/);
 assert.equal(analyze(text,{kind:"media"}).direction,"unknown");
 assert.equal(analyze("Additions to the Entity List",{kind:"official",policyFinal:true}).direction,"mixed");
});
