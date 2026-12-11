(function () {
  const NICK_KEY = "alphatw_room_nick";
  const CLIENT_KEY = "alphatw_room_client";

  const widget = document.createElement("div");
  widget.className = "room-widget";
  const panel = document.createElement("section");
  panel.className = "room-panel";
  panel.id = "roomPanel";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "聊天室");

  const head = document.createElement("div");
  head.className = "room-head";
  const title = document.createElement("strong");
  title.textContent = "聊天室";
  const close = document.createElement("button");
  close.type = "button";
  close.className = "room-text-btn";
  close.textContent = "關閉";
  head.append(title, close);

  const status = document.createElement("p");
  status.className = "room-status";
  status.hidden = true;

  const nickForm = document.createElement("form");
  nickForm.className = "room-nick";
  const nickInput = document.createElement("input");
  nickInput.className = "input";
  nickInput.id = "roomNick";
  nickInput.maxLength = 20;
  nickInput.placeholder = "名稱，可用中文";
  nickInput.autocomplete = "nickname";
  const nickButton = document.createElement("button");
  nickButton.type = "submit";
  nickButton.className = "btn btn-ghost btn-sm";
  nickButton.textContent = "使用";
  nickForm.append(nickInput, nickButton);

  const list = document.createElement("div");
  list.className = "room-list";

  const composer = document.createElement("form");
  composer.className = "room-composer";
  const input = document.createElement("textarea");
  input.className = "input";
  input.maxLength = 400;
  input.rows = 2;
  input.placeholder = "輸入訊息，最多 400 字";
  const send = document.createElement("button");
  send.type = "submit";
  send.className = "btn btn-primary";
  send.textContent = "送出";
  composer.append(input, send);

  const adminLink = document.createElement("button");
  adminLink.type = "button";
  adminLink.className = "room-admin-link";
  adminLink.textContent = "管理員登入";
  const adminForm = document.createElement("form");
  adminForm.className = "room-admin";
  adminForm.hidden = true;
  const adminPassword = document.createElement("input");
  adminPassword.className = "input";
  adminPassword.type = "password";
  adminPassword.autocomplete = "current-password";
  adminPassword.placeholder = "管理員密碼";
  const adminButton = document.createElement("button");
  adminButton.type = "submit";
  adminButton.className = "btn btn-ghost btn-sm";
  adminButton.textContent = "登入";
  adminForm.append(adminPassword, adminButton);

  panel.append(head, nickForm, status, list, composer, adminLink, adminForm);
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "room-toggle";
  toggle.textContent = "聊天室";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "roomPanel");
  widget.append(panel, toggle);
  document.body.append(widget);

  let timer = 0;
  let since = "";
  let admin = false;
  const seen = new Set();
  nickInput.value = loadNick();

  function loadNick() {
    try { return localStorage.getItem(NICK_KEY) || ""; } catch { return ""; }
  }
  function saveNick(value) {
    try { localStorage.setItem(NICK_KEY, value); } catch {}
  }
  function clientId() {
    try {
      let id = localStorage.getItem(CLIENT_KEY) || "";
      if (!/^[a-f0-9]{32}$/.test(id)) {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        id = [...bytes].map((item) => item.toString(16).padStart(2, "0")).join("");
        localStorage.setItem(CLIENT_KEY, id);
      }
      return id;
    } catch {
      return "";
    }
  }
  function setStatus(text) {
    status.textContent = text || "";
    status.hidden = !text;
  }
  function formatTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("zh-TW", {
      timeZone: "Asia/Taipei",
      hour12: false,
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  function addMessage(message) {
    if (!message || seen.has(message.id)) return;
    seen.add(message.id);
    const row = document.createElement("article");
    row.className = "room-msg";
    const meta = document.createElement("div");
    meta.className = "room-msg-meta";
    const name = document.createElement("strong");
    name.textContent = message.nickname || message.username || "";
    const time = document.createElement("time");
    time.dateTime = message.createdAt || "";
    time.textContent = formatTime(message.createdAt);
    meta.append(name, time);
    if (admin) {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "room-text-btn";
      remove.textContent = "刪除";
      remove.addEventListener("click", () => deleteMessage(message.id, row));
      meta.append(remove);
    }
    const body = document.createElement("p");
    body.textContent = message.text || "";
    row.append(meta, body);
    list.append(row);
    list.scrollTop = list.scrollHeight;
  }
  async function call(action, payload) {
    const response = await fetch("/api/room", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, clientId: clientId(), ...payload }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "沒有完成");
    return data;
  }
  async function refresh() {
    const query = since ? `?since=${encodeURIComponent(since)}` : "";
    const response = await fetch(`/api/room${query}`, { cache: "no-store", credentials: "same-origin" });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "暫時讀不到訊息");
    const wasAdmin = admin;
    admin = Boolean(data.admin);
    if (wasAdmin !== admin) {
      seen.clear();
      list.replaceChildren();
      since = "";
      if (query) return refresh();
    }
    adminLink.hidden = admin;
    adminForm.hidden = admin || adminForm.hidden;
    for (const message of data.messages || []) {
      addMessage(message);
      if (!since || message.id > since) since = message.id;
    }
  }
  function startPolling() {
    clearInterval(timer);
    timer = setInterval(() => {
      if (!document.hidden && !panel.hidden) refresh().catch(() => setStatus("暫時讀不到新訊息"));
    }, 5000);
  }
  function openPanel() {
    panel.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    refresh().catch(() => setStatus("暫時連不上聊天室"));
    startPolling();
  }
  function closePanel() {
    panel.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    clearInterval(timer);
  }
  function currentNick() {
    const nick = nickInput.value.trim();
    if (!nick || nick.length > 20 || /[\s\u0000-\u001F\u007F]/.test(nick)) return "";
    saveNick(nick);
    nickInput.value = nick;
    return nick;
  }

  toggle.addEventListener("click", () => (panel.hidden ? openPanel() : closePanel()));
  close.addEventListener("click", closePanel);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) closePanel();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearInterval(timer);
    else if (!panel.hidden) startPolling();
  });
  nickForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!currentNick()) setStatus("請設定 1 到 20 字的名稱，不能有空白");
    else setStatus("名稱已記住，這台裝置下次會沿用");
  });
  composer.addEventListener("submit", async (event) => {
    event.preventDefault();
    const nickname = currentNick();
    if (!nickname) {
      setStatus("請先設定名稱再發言");
      nickInput.focus();
      return;
    }
    setStatus("");
    try {
      const data = await call("send", { nickname, text: input.value });
      input.value = "";
      addMessage(data.message);
      if (data.message?.id) since = data.message.id;
    } catch (error) {
      setStatus(error.message);
    }
  });
  adminLink.addEventListener("click", () => {
    adminForm.hidden = !adminForm.hidden;
    if (!adminForm.hidden) adminPassword.focus();
  });
  adminForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus("");
    try {
      await call("adminLogin", { password: adminPassword.value });
      adminPassword.value = "";
      adminForm.hidden = true;
      since = "";
      seen.clear();
      list.replaceChildren();
      await refresh();
    } catch (error) {
      setStatus(error.message);
    }
  });
  async function deleteMessage(id, row) {
    if (!window.confirm("刪除這則訊息？")) return;
    try {
      await call("delete", { id });
      row.remove();
      seen.delete(id);
    } catch (error) {
      setStatus(error.message);
    }
  }
})();
