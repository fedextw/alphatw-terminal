module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "尚未在 Vercel 設定 GEMINI_API_KEY 環境變數" });
  }

  try {
    const { prompt, marketContext } = req.body || {};
    if (!prompt) {
      return res.status(400).json({ error: "請輸入問題" });
    }

    const systemInstruction = `你是 AlphaTW 專業台股與全球總經分析師。請使用繁體中文，結合提供的即時市場數據，從基本面、技術面、全球聯動與風險控管給出具體、結構化的投資分析，並於文末提醒投資風險。`;

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `${systemInstruction}\n\n【最新市場快照】\n${JSON.stringify(marketContext || {})}\n\n【用戶提問】\n${prompt}`,
                },
              ],
            },
          ],
        }),
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.error?.message || "Gemini API 錯誤" });
    }

    const reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || "無法產生分析內容。";
    return res.status(200).json({ reply });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
