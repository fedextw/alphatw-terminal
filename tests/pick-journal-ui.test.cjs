const {test}=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
global.AlphaTWLamp=require("../assets/data-lamp");
const {stats,sorted,captureMissNote,isClosedSession}=require("../assets/pick-journal");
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
test("國定假日休市不把成績簿標成盤後名單未歸檔",()=>{
  assert.equal(isClosedSession("2026-12-25"), true);
  assert.equal(isClosedSession("2026-12-24"), false);
  const holidayMiss={
    captureStatus:{status:"missed",expectedTradeDate:"2026-12-25",checkedAt:"2026-12-26T13:42:01+08:00"},
    cohorts:[{publishedDate:"2026-12-24",sourceTradeDate:"2026-12-24",captureMode:"post-close"}],
  };
  assert.equal(captureMissNote(holidayMiss), "");
  const realMiss={
    captureStatus:{status:"missed",expectedTradeDate:"2026-12-24",checkedAt:"2026-12-24T18:00:00+08:00"},
    cohorts:[],
  };
  assert.match(captureMissNote(realMiss), /2026-12-24 盤後名單未歸檔/);
  const live=JSON.parse(fs.readFileSync("data/pick_journal.json","utf8"));
  assert.equal(captureMissNote(live), "");
});
