const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const { createMemoryStore, handleRoom, verifyPassword, wipeRoom } = require("../api/_lib/room-core");

function request(method, body, cookie, extra = {}) {
  return {
    method,
    url: extra.url || "/api/room",
    headers: {
      host: "localhost:8765",
      origin: "http://localhost:8765",
      cookie: cookie || "",
      ...extra.headers,
    },
    body,
  };
}

function cookieFrom(result) {
  const raw = result.headers["Set-Cookie"] || "";
  const match = raw.match(/alphatw_room=([^;]*)/);
  return match ? `alphatw_room=${match[1]}` : "";
}

async function setupBoss(store, clock, password = "boss-pass-1") {
  const result = await handleRoom(request("POST", {
    action: "setup",
    password,
    confirm: password,
  }), store, clock);
  assert.equal(result.status, 200);
  return cookieFrom(result);
}

test("第一次只讓 boss 設定密碼，而且只存雜湊", async () => {
  const store = createMemoryStore();
  const clock = () => 1_700_000_000_000;
  const guest = await handleRoom(request("GET"), store, clock);
  assert.equal(guest.body.needsSetup, true);
  assert.equal(guest.body.authenticated, false);
  assert.equal("messages" in guest.body, false);

  const cookie = await setupBoss(store, clock, "boss-pass-1");
  const saved = await store.getJson("chat/users/boss.json");
  assert.equal(saved.username, "boss");
  assert.equal(saved.passwordHash.startsWith("scrypt$"), true);
  assert.equal(saved.passwordHash.includes("boss-pass-1"), false);
  assert.equal(verifyPassword("boss-pass-1", saved.passwordHash), true);
  assert.match(cookie, /alphatw_room=/);

  const again = await handleRoom(request("POST", {
    action: "setup",
    password: "another-pass-2",
    confirm: "another-pass-2",
  }), store, clock);
  assert.equal(again.status, 409);
});

test("沒登入讀不到訊息，登入後可以發，內容當純文字", async () => {
  const store = createMemoryStore();
  let now = 1_700_000_000_000;
  const clock = () => now;
  const cookie = await setupBoss(store, clock);
  const sent = await handleRoom(request("POST", {
    action: "send",
    text: "<script>alert(1)</script>\n第二行",
  }, cookie), store, clock);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.message.text, "<script>alert(1)</script>\n第二行");
  assert.equal(JSON.stringify(sent.body).includes("blob.vercel-storage.com"), false);

  const hidden = await handleRoom(request("GET"), store, clock);
  assert.equal(hidden.body.authenticated, false);
  assert.equal(JSON.stringify(hidden.body).includes("alert"), false);

  const visible = await handleRoom(request("GET", null, cookie), store, clock);
  assert.equal(visible.body.messages.length, 1);
  assert.equal(visible.body.messages[0].text.includes("<script>"), true);
  assert.equal(visible.body.admin, true);
});

test("太長、太快、同時送出時不會蓋掉別人的訊息", async () => {
  let now = 1_700_000_000_000;
  const clock = () => now;
  const store = createMemoryStore(clock);
  const cookie = await setupBoss(store, clock);
  const long = await handleRoom(request("POST", { action: "send", text: "字".repeat(401) }, cookie), store, clock);
  assert.equal(long.status, 400);

  const first = await handleRoom(request("POST", { action: "send", text: "第一則" }, cookie), store, clock);
  const second = await handleRoom(request("POST", { action: "send", text: "第二則" }, cookie), store, clock);
  assert.equal(first.status, 200);
  assert.equal(second.status, 429);
  now += 5000;
  const third = await handleRoom(request("POST", { action: "send", text: "第三則" }, cookie), store, clock);
  assert.equal(third.status, 200);

  now += 5000;
  const other = await handleRoom(request("POST", {
    action: "createAccount",
    username: "friend",
    password: "friend-pass-1",
  }, cookie), store, clock);
  assert.equal(other.status, 200);
  const login = await handleRoom(request("POST", {
    action: "login",
    username: "friend",
    password: "friend-pass-1",
  }), store, clock);
  const friend = cookieFrom(login);
  const [left, right] = await Promise.all([
    handleRoom(request("POST", { action: "send", text: "甲" }, cookie), store, clock),
    handleRoom(request("POST", { action: "send", text: "乙" }, friend), store, clock),
  ]);
  assert.equal([left.status, right.status].sort().join(), "200,200");
  const messages = await store.list("chat/messages/");
  const texts = [];
  for (const blob of messages) texts.push((await store.getJson(blob.pathname)).text);
  assert.equal(texts.filter((text) => text === "甲" || text === "乙").length, 2);
  const firstBody = await store.getJson(`chat/messages/${first.body.message.id}.json`);
  assert.equal(firstBody.text, "第一則");
});

test("只有 boss 可以刪訊息和幫別人開帳號", async () => {
  const store = createMemoryStore();
  const clock = () => 1_700_000_000_000;
  const boss = await setupBoss(store, clock);
  const sent = await handleRoom(request("POST", { action: "send", text: "待刪" }, boss), store, clock);
  await handleRoom(request("POST", {
    action: "createAccount",
    username: "friend",
    password: "friend-pass-1",
  }, boss), store, clock);
  const login = await handleRoom(request("POST", {
    action: "login",
    username: "friend",
    password: "friend-pass-1",
  }), store, clock);
  const friend = cookieFrom(login);
  const denied = await handleRoom(request("POST", { action: "delete", id: sent.body.message.id }, friend), store, clock);
  assert.equal(denied.status, 403);
  const deniedAccount = await handleRoom(request("POST", {
    action: "createAccount",
    username: "other",
    password: "other-pass-1",
  }, friend), store, clock);
  assert.equal(deniedAccount.status, 403);
  const removed = await handleRoom(request("POST", { action: "delete", id: sent.body.message.id }, boss), store, clock);
  assert.equal(removed.status, 200);
  const left = await handleRoom(request("GET", null, boss), store, clock);
  assert.equal(left.body.messages.length, 0);
  const sneaky = await handleRoom(request("POST", { action: "delete", id: "../users/boss" }, boss), store, clock);
  assert.equal(sneaky.status, 400);
  assert.ok(await store.getJson("chat/users/boss.json"));
});

test("外來網址不能操作，清除時會把帳號和訊息一起刪掉", async () => {
  const store = createMemoryStore();
  const clock = () => 1_700_000_000_000;
  const blocked = await handleRoom({
    method: "POST",
    url: "/api/room",
    headers: { host: "localhost", origin: "https://evil.example" },
    body: { action: "setup", password: "boss-pass-1", confirm: "boss-pass-1" },
  }, store, clock);
  assert.equal(blocked.status, 403);
  await setupBoss(store, clock);
  const removed = await wipeRoom(store);
  assert.ok(removed >= 1);
  const state = await handleRoom(request("GET"), store, clock);
  assert.equal(state.body.needsSetup, true);
});

test("畫面用純文字顯示，儲存用私有模式且每則訊息各一個檔", () => {
  const client = fs.readFileSync("assets/room.js", "utf8");
  const blob = fs.readFileSync("api/_lib/room-blob.js", "utf8");
  const html = fs.readFileSync("index.html", "utf8");
  const workflow = fs.readFileSync(".github/workflows/update.yml", "utf8");
  assert.equal(client.includes("innerHTML"), false);
  assert.match(client, /textContent = message\.text/);
  assert.match(blob, /access: "private"/);
  assert.equal(blob.includes('access: "public"'), false);
  assert.match(blob, /allowOverwrite: false/);
  assert.match(html, /assets\/room\.js/);
  assert.equal(workflow.includes("room"), false);
  const alpha = html.slice(html.indexOf('id="view-aiteam"'), html.indexOf('id="view-journal"'));
  assert.equal(alpha.includes("room-widget"), false);
});
