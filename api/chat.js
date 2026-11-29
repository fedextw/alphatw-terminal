module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    return res.status(200).end();
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "尚未在 Vercel 設定 GEMINI_API_KEY 環境變數（請至 Vercel Settings → Environment Variables 新增並重新部署）",
    });
  }

  try {
    const { prompt, marketContext, stockContext } = req.body || {};
    if (!prompt) {
      return res.status(400).json({ error: "請輸入要詢問的分析問題" });
    }

    const systemInstruction = stockContext
      ? `你是 AlphaTW 機構級台股量化分析師。請使用繁體中文，針對使用者指定的單一個股，結合即時技術指標（K線、MA5/20/60、RSI、MACD、量比）、估值與營收成長數據，輸出精煉且具操作性的機構級投資診斷報告，包含：1. 核心多空結論 2. 基本面與估值體質 3. 技術面與籌碼動能 4. 分批進場/停利/停損操作建議 5. 主要風險提示。請善用條列與粗體重點。`
      : `你是 AlphaTW 機構級台股與全球總經策略師。請使用繁體中文，結合提供的即時全球指數、台股大盤騰落、產業資金流向與精選強勢股數據，從宏觀聯動、產業輪動、選股策略與風險控管給出具體、結構化的投資分析，並於文末提醒投資風險。`;

    const contextBlock = stockContext
      ? `【個股 360° 即時量化數據】\n${JSON.stringify(stockContext)}`
      : `【最新全球與台股市場快照】\n${JSON.stringify(marketContext || {})}`;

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
                  text: `${systemInstruction}\n\n${contextBlock}\n\n【用戶提問】\n${prompt}`,
                },
              ],
            },
          ],
        }),
      }
    );

    const data = await response.json();
    if (!response.ok) {
      return res
        .status(response.status)
        .json({ error: data.error?.message || "Gemini API 呼叫失敗" });
    }

    const reply =
      data?.candidates?.[0]?.content?.parts?.[0]?.text || "無法產生分析內容。";
    return res.status(200).json({ reply });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
