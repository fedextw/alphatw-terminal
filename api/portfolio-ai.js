const MODEL_FALLBACK_CHAIN = [
  { name: "gemini-3.5-flash", timeoutMs: 14000 },
  { name: "gemini-3.5-flash-lite", timeoutMs: 9000 },
  { name: "gemini-flash-lite-latest", timeoutMs: 9000 },
  { name: "gemini-3.1-flash-lite", timeoutMs: 9000 },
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
      error: "尚未在 Vercel 設定 GEMINI_API_KEY 環境變數",
    });
  }

  try {
    const { wish, capital, unitMode, count, candidates } = req.body || {};
    if (!wish || !Array.isArray(candidates) || candidates.length === 0) {
      return res.status(400).json({ error: "請輸入您的投資許願需求並提供候選股票池" });
    }

    const desiredCount = Math.max(3, Math.min(8, Number(count) || 5));
    const prompt = `你是 AlphaTW 機構級台股量化投組經理。請根據使用者的自然語言需求，嚴格只從下方【候選股票池】中挑選 ${desiredCount} 檔最適合的台股/ETF 組成投資組合。

【使用者需求】
- 投資許願：${wish}
- 預計投入本金：NT$ ${Number(capital || 300000).toLocaleString()}
- 買進模式：${unitMode === "lot" ? "僅買整張 (1,000股倍數，單張價格必須符合分配預算)" : "整張 + 零股精準配置"}
- 風險分散規則：同一非 ETF 產業最多 2 檔、權重合計不超過 40%；所有標的權重加總必須等於 100。

【候選股票池（只能從這些 code 挑選，不可編造不存在的代號）】
${JSON.stringify(candidates.slice(0, 65))}

請嚴格只回傳純 JSON 物件（不要加上 markdown 程式碼區塊符號），格式如下：
{
  "strategyTitle": "為此客製化投組取一個簡短名稱（10字以內）",
  "summary": "2句繁體中文說明為何這樣搭配能滿足使用者的許願需求",
  "picks": [
    {
      "code": "股票代號",
      "role": "角色標籤（如：核心存股 / AI成長 / 大戶佈局 / 防禦ETF）",
      "weight": 25,
      "reason": "一句話具體推薦理由（含殖利率/YoY/大戶等亮點，25字以內）"
    }
  ]
}`;

    const payload = JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.3,
      },
    });

    let lastStatus = 500;
    let lastError = "Gemini AI 許願池呼叫失敗";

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
          const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
          const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
          const parsed = JSON.parse(cleaned);
          if (!parsed || !Array.isArray(parsed.picks) || parsed.picks.length === 0) {
            throw new Error("AI 回傳格式缺少 picks 陣列");
          }
          return res.status(200).json({ ...parsed, model });
        }
        lastStatus = response.status;
        lastError = data?.error?.message || `Gemini API 錯誤 (${response.status})`;
        if (![404, 429, 500, 503].includes(response.status)) {
          return res.status(response.status).json({ error: lastError });
        }
      } catch (innerErr) {
        lastError = innerErr.name === "AbortError" ? `模型 ${model} 逾時` : innerErr.message;
      } finally {
        clearTimeout(timer);
      }
    }

    return res.status(lastStatus).json({ error: lastError });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
