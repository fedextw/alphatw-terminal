const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const html = fs.readFileSync("index.html", "utf8");
const script = fs.readFileSync("assets/app.js", "utf8");
const dashboard = html.slice(html.indexOf('id="view-dashboard"'), html.indexOf('id="view-smartmoney"'));

test("選單、首頁小連結和模擬頁都在", () => {
  assert.match(html, /data-view="aiteam"/);
  assert.match(html, /AI 團隊 30 萬實戰/);
  assert.match(html, /id="view-aiteam"/);
  assert.match(html, /id="aiTeamBody"/);
  assert.match(script, /團隊操作規則/);
  assert.match(dashboard, /class="home-book-link"/);
  assert.equal((dashboard.match(/<details class="home-fold"/g) || []).length, 3);
});

test("打開這一頁會讀模擬組合", () => {
  assert.match(script, /function renderAiTeam/);
  assert.match(script, /\/data\/ai_team_book\.json/);
  assert.match(script, /viewName === "aiteam"/);
});
