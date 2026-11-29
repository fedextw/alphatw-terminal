# AlphaTW 智選台股終端（雲端自動更新部署包）

## 若您使用 AI 代理工具（如 Cursor / Claude Code / 瀏覽器自動化 Agent）
請直接將此資料夾交給您的本機 AI 工具，並貼上以下指令：
> 「請幫我把這個資料夾初始化為 Git 專案，透過 GitHub CLI 建立名為 `alphatw-terminal` 的遠端儲存庫並推送上去，開啟 Actions 讀寫權限並觸發一次 `update.yml`，接著用 Vercel CLI 部署上線並回傳網址給我。」

## 若您手動網頁拖曳上線（3 分鐘免指令）
1. 登入 GitHub 建立新專案 `alphatw-terminal`，點擊 `uploading an existing file`，將解壓縮後的所有檔案與資料夾整批拖曳進去並按下 `Commit changes`。
2. 到 GitHub 專案的 `Settings -> Actions -> General -> Workflow permissions` 勾選 `Read and write permissions` 並儲存，再到 `Actions` 點選 `Run workflow` 執行第一次抓資料。
3. 登入 Vercel 點選 `Add New -> Project`，匯入 `alphatw-terminal`，在 `Environment Variables` 加入 `GEMINI_API_KEY`，按下 `Deploy` 即獲得專屬雲端網址。
