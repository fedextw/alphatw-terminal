const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const html = fs.readFileSync("index.html", "utf8");
const dashboard = html.slice(html.indexOf('id="view-dashboard"'), html.indexOf('id="view-smartmoney"'));
const script = fs.readFileSync("assets/app.js", "utf8");

test("首頁第一屏有兩個篩選結果，其餘市場圖收在摺疊裡", () => {
  assert.match(dashboard, /id="homePotentialCount"/);
  assert.match(dashboard, /id="homeQualityCount"/);
  assert.match(dashboard, /data-home-preset="potential"/);
  assert.match(dashboard, /data-home-preset="quality"/);
  assert.match(dashboard, />看全部</);
  assert.match(dashboard, />今日重點</);
  assert.equal((dashboard.match(/<details class="home-fold"/g) || []).length, 3);
  assert.doesNotMatch(dashboard.slice(0, dashboard.indexOf("home-fold")), /全市場戰情總覽/);
});

test("從首頁按鈕會套用預設並打開規則選股", () => {
  assert.match(script, /function openHomePreset/);
  assert.match(script, /STATE\.screenFilters = \[\.\.\.keys\]/);
  assert.match(script, /switchView\("alpha"\)/);
});

test("手機首頁兩份名單各自成塊，日期列收成一行", () => {
  const css = fs.readFileSync("assets/styles.css", "utf8");
  assert.match(css, /@media \(max-width: 800px\) \{\s*\.home-preset-grid \{ grid-template-columns: 1fr;/);
  assert.doesNotMatch(css, /\.home-preset-grid > section \{ display: contents; \}/);
  assert.match(css, /#sourceDateLine \{ flex: 1 1 100%; white-space: nowrap;/);
  assert.match(script, /evaluateFreshness/);
  assert.match(script, /compactSourceDates/);
  assert.match(html, /id="homePotentialList"/);
  assert.match(html, /id="homeQualityList"/);
  assert.equal((dashboard.match(/id="homePotentialList"/g) || []).length, 1);
  assert.equal((dashboard.match(/id="homeQualityList"/g) || []).length, 1);
});
