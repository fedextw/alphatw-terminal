const {test}=require("node:test");
const assert=require("node:assert/strict");
const {stats,sorted}=require("../assets/pick-journal");
const rows=[
 {rank:1,code:"2330",outcomes:{d5:{status:"pending",netReturnPct:null},d20:{status:"pending"}}},
 {rank:2,code:"2317",outcomes:{d5:{status:"realized",netReturnPct:-3,benchmarkGrossReturnPct:-1}}},
 {rank:3,code:"2454",outcomes:{d5:{status:"realized",netReturnPct:1}}},
 {rank:4,code:"2308",outcomes:{d5:{status:"unavailable",netReturnPct:null}}},
];
test("unavailable outcomes are never counted as zero and negative returns remain visible",()=>{
 assert.deepEqual(stats(rows,"d5"),{done:2,total:4,mean:-1,excess:-2,benchmarkCount:1});
 assert.deepEqual(stats(rows,"d20"),{done:0,total:4,mean:null,excess:null,benchmarkCount:0});
});
test("rank and net sorts never change cohort membership or raw data",()=>{
 assert.deepEqual(sorted(rows,"d5","low").map(x=>x.rank),[2,3,1,4]);
 assert.deepEqual(sorted(rows,"d5","high").map(x=>x.rank),[3,2,1,4]);
 assert.deepEqual(rows.map(x=>x.rank),[1,2,3,4]);
});
