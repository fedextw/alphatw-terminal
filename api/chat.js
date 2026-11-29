const MODEL_FALLBACK_CHAIN = [
  { name: "gemini-3.5-flash", timeoutMs: 12000 },
  { name: "gemini-3.5-flash-lite", timeoutMs: 8000 },
  { name: "gemini-flash-lite-latest", timeoutMs: 8000 },
  { name: "gemini-3.1-flash-lite", timeoutMs: 8000 },
];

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

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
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
      ? `你是 AlphaTW 機構級台股量化分析師。請使用繁體中文，針對使用者指定的單一個股，結合即時技術指標（K線、MA5/20/60、RSI、MACD、量比）、估值、營收成長與大戶籌碼（400張/千張大戶持股、三大法人買賣超、融資增減），輸出精煉且具操作性的機構級投資診斷報告，包含：1. 核心多空結論 2. 基本面與大戶籌碼體質 3. 技術面與量價動能 4. 分批進場/停利/停損操作建議 5. 主要風險提示。請善用條列與粗體重點。`
      : `你是 AlphaTW 機構級台股與全球總經策略師。請使用繁體中文，結合提供的即時全球指數、台股大盤騰落、產業資金流向與精選強勢股數據，從宏觀聯動、產業輪動、選股策略與風險控管給出具體、結構化的投資分析，並於文末提醒投資風險。`;

    const contextBlock = stockContext
      ? `【個股 360° 即時量化與籌碼數據】\n${JSON.stringify(stockContext)}`
      : `【最新全球與台股市場快照】\n${JSON.stringify(marketContext || {})}`;

    const payload = JSON.stringify({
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
    });

    let lastStatus = 500;
    let lastError = "Gemini API 呼叫失敗";

    for (const { name: model, timeoutMs } of MODEL_FALLBACK_CHAIN) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: payload,
            signal: ac.signal,
          }
        );

        const data = await response.json();
        if (response.ok) {
          const reply =
            data?.candidates?.[0]?.content?.parts?.[0]?.text || "無法產生分析內容。";
          return res.status(200).json({ reply, model });
        }

        lastStatus = response.status;
        lastError = data?.error?.message || `Gemini API 錯誤 (${response.status})`;

        if (![404, 429, 500, 503].includes(response.status)) {
          return res.status(response.status).json({ error: lastError });
        }
      } catch (innerErr) {
        lastError = innerErr.name === "AbortError" ? `模型 ${model} 回應逾時` : innerErr.message;
      } finally {
        clearTimeout(timer);
      }
    }

    return res.status(lastStatus).json({ error: lastError });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
