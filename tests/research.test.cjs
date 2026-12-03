const {test} = require("node:test");
const assert = require("node:assert/strict");
const {quoteInfo,revenueBase} = require("../assets/research");
const now = Date.parse("2026-12-03T10:29:10+08:00");
const q = {time:"10:28:00",date:"20261203",quoteType:"trade"};
test("accepts timestamped official trades only when fresh, never stale, future or indicative",()=>{
  assert.equal(quoteInfo(q,"realtime","TWSE MIS",now).fresh,true);
  for (const x of [{time:"10:23:00"},{time:"10:30:10"},{date:"20261202"},{quoteType:"bidask"},{quoteType:"prev"},{time:""},{quoteType:"commercial_api"}]) 
    assert.equal(quoteInfo({...q,...x},"realtime","TWSE MIS",now).fresh,false);
});
test("delayed and cache statuses remain non-triggerable and do not label fetch time as execution",()=>{
  const yf = quoteInfo({...q,time:"10:09:10",quoteType:"yahoo"},"delayed_fallback","Yahoo",now);
  assert.equal(yf.fresh,false);
  assert.match(yf.label,/延遲報價.*20 分鐘前.*12\/03 10:09.*Yahoo/);
  const cache = quoteInfo(q,"cache_fallback","快照",now);
  assert.equal(cache.fresh,false);
  assert.doesNotMatch(cache.label,/10:28/);
});
test("revenue base never invents missing reference amounts",()=>{
  assert.match(revenueBase({revenueLastYear:240},String),/240 千元/);
  assert.match(revenueBase({revenueLastYear:null},String),/未載入/);
});
test("initial lightweight search index covers all rows without heavy fields",()=>{
  const index=require("../data/search_index.json").stocks;
  const all=require("../data/all_stocks.json").stocks;
  assert.equal(index.length,all.length);
  assert.deepEqual(index.map(s=>s.code),all.map(s=>s.code));
  assert.ok(index.length>2000 && index.some(s=>s.code==="00878"));
  assert.equal(Object.hasOwn(index[0],"riskDetail"),false);
});
