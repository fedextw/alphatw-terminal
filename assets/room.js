(function () {
  const widget = document.createElement("div");
  widget.className = "room-widget";

  const panel = document.createElement("section");
  panel.className = "room-panel";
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

  const setup = document.createElement("form");
  setup.className = "room-form";
  setup.hidden = true;
  const setupNote = document.createElement("p");
  setupNote.textContent = "第一次使用。請為管理員帳號 boss 設定密碼。密碼只會轉成雜湊保存，之後不會再顯示。";
  const setupPassword = field("密碼", "password", "roomSetupPassword");
  const setupConfirm = field("再輸入一次", "password", "roomSetupConfirm");
  const setupButton = document.createElement("button");
  setupButton.type = "submit";
  setupButton.className = "btn btn-primary";
  setupButton.textContent = "設定密碼並進入";
  setup.append(setupNote, setupPassword.label, setupConfirm.label, setupButton);

  const login = document.createElement("form");
  login.className = "room-form";
  login.hidden = true;
  const loginNote = document.createElement("p");
  loginNote.textContent = "要登入才看得到訊息，也才能發言。";
  const loginName = field("帳號", "text", "roomLoginName");
  const loginPassword = field("密碼", "password", "roomLoginPassword");
  const loginButton = document.createElement("button");
  loginButton.type = "submit";
  loginButton.className = "btn btn-primary";
  loginButton.textContent = "進入";
  login.append(loginNote, loginName.label, loginPassword.label, loginButton);

  const chat = document.createElement("div");
  chat.className = "room-chat";
  chat.hidden = true;
  const who = document.createElement("p");
  who.className = "room-who";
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
  const accounts = document.createElement("details");
  accounts.className = "room-accounts";
  accounts.hidden = true;
  const accountSummary = document.createElement("summary");
  accountSummary.textContent = "幫別人開帳號";
  const accountForm = document.createElement("form");
  accountForm.className = "room-form";
  const accountNote = document.createElement("p");
  accountNote.textContent = "密碼請另外告訴對方，這裡不會再顯示。";
  const accountName = field("新帳號", "text", "roomAccountName");
  const accountPassword = field("新密碼", "password", "roomAccountPassword");
  const accountButton = document.createElement("button");
  accountButton.type = "submit";
  accountButton.className = "btn btn-ghost btn-sm";
  accountButton.textContent = "建立帳號";
  accountForm.append(accountNote, accountName.label, accountPassword.label, accountButton);
  accounts.append(accountSummary, accountForm);
  const logout = document.createElement("button");
  logout.type = "button";
  logout.className = "room-text-btn";
  logout.textContent = "登出";
  chat.append(who, list, composer, accounts, logout);

  panel.append(head, status, setup, login, chat);

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "room-toggle";
  toggle.textContent = "聊天室";
  toggle.setAttribute("aria-expanded", "false");
  toggle.setAttribute("aria-controls", "roomPanel");
  panel.id = "roomPanel";

  widget.append(panel, toggle);
  document.body.append(widget);

  let timer = 0;
  let since = "";
  let admin = false;
  const seen = new Set();

  function field(labelText, type, id) {
    const label = document.createElement("label");
    label.textContent = labelText;
    const control = document.createElement("input");
    control.className = "input";
    control.type = type;
    control.id = id;
    control.autocomplete = type === "password" ? "current-password" : "username";
    label.append(control);
    return { label, control };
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
    name.textContent = message.username || "";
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

  function show(mode) {
    setup.hidden = mode !== "setup";
    login.hidden = mode !== "login";
    chat.hidden = mode !== "chat";
  }

  async function call(action, payload) {
    const response = await fetch("/api/room", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...payload }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) throw new Error(data.error || "沒有完成");
    return data;
  }

  async function refresh() {
    const query = since ? `?since=${encodeURIComponent(since)}` : "";
    const response = await fetch(`/api/room${query}`, { cache: "no-store", credentials: "same-origin" });
    const data = await response.json().catch(() => ({}));
    if (!data.authenticated) {
      admin = false;
      since = "";
      seen.clear();
      list.replaceChildren();
      show(data.needsSetup ? "setup" : "login");
      setStatus("");
      return;
    }
    admin = Boolean(data.admin);
    who.textContent = admin ? `${data.username}（管理員）` : data.username;
    accounts.hidden = !admin;
    show("chat");
    setStatus("");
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

  toggle.addEventListener("click", () => (panel.hidden ? openPanel() : closePanel()));
  close.addEventListener("click", closePanel);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) closePanel();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearInterval(timer);
    else if (!panel.hidden) startPolling();
  });

  setup.addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus("");
    try {
      await call("setup", { password: setupPassword.control.value, confirm: setupConfirm.control.value });
      setup.reset();
      since = "";
      await refresh();
    } catch (error) {
      setStatus(error.message);
    }
  });

  login.addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus("");
    try {
      await call("login", { username: loginName.control.value, password: loginPassword.control.value });
      login.reset();
      since = "";
      seen.clear();
      list.replaceChildren();
      await refresh();
    } catch (error) {
      setStatus(error.message);
    }
  });

  composer.addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus("");
    try {
      const data = await call("send", { text: input.value });
      input.value = "";
      addMessage(data.message);
      if (data.message?.id) since = data.message.id;
    } catch (error) {
      setStatus(error.message);
    }
  });

  accountForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus("");
    try {
      const data = await call("createAccount", {
        username: accountName.control.value,
        password: accountPassword.control.value,
      });
      accountForm.reset();
      setStatus(`已建立帳號 ${data.username}`);
    } catch (error) {
      setStatus(error.message);
    }
  });

  logout.addEventListener("click", async () => {
    try {
      await call("logout", {});
    } catch {}
    since = "";
    seen.clear();
    list.replaceChildren();
    await refresh();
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
