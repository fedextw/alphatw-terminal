function formatFriendlyTelegramError(status, desc) {
  const d = String(desc || "");
  if (status === 401 || /unauthorized/i.test(d)) {
    return "Bot Token 無效或格式錯誤，請向 Telegram @BotFather 重新確認 Token。";
  }
  if (/chat not found|bot was blocked|can't initiate conversation|user is deactivated/i.test(d)) {
    return "找不到此 Chat ID 或尚未啟用機器人對話：請先在 Telegram 開啟您的 Bot 並按下「開始 /start」，再確認數字 Chat ID 是否正確。";
  }
  if (/bad request.*chat_id/i.test(d)) {
    return "Chat ID 格式錯誤，請填寫純數字 ID（可向 @userinfobot 查詢）或頻道 @username。";
  }
  return d || `Telegram API 錯誤 (HTTP ${status})`;
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(200).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method Not Allowed (請使用 POST)" });
  }

  try {
    const body = req.body || {};
    const token = String(body.token || process.env.TELEGRAM_BOT_TOKEN || "").trim();
    const chatId = String(body.chatId || process.env.TELEGRAM_CHAT_ID || "").trim();

    if (!token || !chatId) {
      return res.status(400).json({
        ok: false,
        error:
          "尚未提供 Bot Token 或 Chat ID：請於上方輸入欄位填寫，或先在 Vercel 環境變數設定 TELEGRAM_BOT_TOKEN 與 TELEGRAM_CHAT_ID。",
      });
    }

    const nowTw = new Date(Date.now() + 8 * 3600 * 1000)
      .toISOString()
      .replace("T", " ")
      .slice(0, 19);

    const text =
      String(body.text || "").trim() ||
      `🧪 【AlphaTW Pro Max 推播連線測試成功】\n🕒 測試時間：${nowTw} (台灣時間)\n✅ 您的 Telegram Bot 與 Chat ID 運作正常，每日 08:00 將自動為您推播全方面台股分析與精選推薦股！\n🔗 https://alphatw-terminal.vercel.app/`;

    const tgResp = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: text.slice(0, 4000),
          disable_web_page_preview: true,
        }),
      }
    );

    const tgJson = await tgResp.json().catch(() => ({}));
    if (!tgResp.ok || !tgJson.ok) {
      return res.status(tgResp.status >= 400 ? tgResp.status : 400).json({
        ok: false,
        error: formatFriendlyTelegramError(tgResp.status, tgJson.description),
        rawError: tgJson.description || null,
      });
    }

    return res.status(200).json({
      ok: true,
      message: "測試訊息已發送至 Telegram",
      messageId: tgJson.result?.message_id || null,
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: `伺服器連線異常：${err.message}`,
    });
  }
};
