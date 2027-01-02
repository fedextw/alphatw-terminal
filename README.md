# AlphaTW 智選台股終端（雲端自動更新部署包）

## 網站部署頻率

資料抓取、通知、選股紀錄與模擬投資的原有排程維持不變。每次成功抓取後，最新資料先存到 `internal-pending-data` 分支；此分支已在 `vercel.json` 關閉自動部署。下一次抓取會讀回這個分支的最新資料，保留通知去重與投資紀錄。

資料內容實際改變時，`.github/workflows/update.yml` 才會在下列時段把資料合併到 `main` 並部署。僅更新執行檢查時間或通知狀態不會單獨觸發部署。各時段由該時段開始後第一次完成的執行來發布；若當下沒有實際變更，同一時段稍後出現變更仍可發布。

- 交易日（台北時間）：08:00 開盤前、11:30 盤中、16:30 收盤後、21:00 晚間，每個時段最多一次，每天最多四次。
- 週末與證交所休市日：08:00 以後最多一次。
- 每天 00:00–08:00：只保存資料，等待 08:00。
- 盤中股價與模擬投資仍由既有 Vercel 排程及執行時資料覆蓋更新，不需要重新部署。
- 修改程式並推送到 `main` 仍會照常部署。

## 若您使用 AI 代理工具（如 Cursor / Claude Code / 瀏覽器自動化 Agent）
請直接將此資料夾交給您的本機 AI 工具，並貼上以下指令：
> 「請幫我把這個資料夾初始化為 Git 專案，透過 GitHub CLI 建立名為 `alphatw-terminal` 的遠端儲存庫並推送上去，開啟 Actions 讀寫權限並觸發一次 `update.yml`，接著用 Vercel CLI 部署上線並回傳網址給我。」

## 若您手動網頁拖曳上線（3 分鐘免指令）
1. 登入 GitHub 建立新專案 `alphatw-terminal`，點擊 `uploading an existing file`，將解壓縮後的所有檔案與資料夾整批拖曳進去並按下 `Commit changes`。
2. 到 GitHub 專案的 `Settings -> Actions -> General -> Workflow permissions` 勾選 `Read and write permissions` 並儲存，再到 `Actions` 點選 `Run workflow` 執行第一次抓資料。
3. 登入 Vercel 點選 `Add New -> Project`，匯入 `alphatw-terminal`，在 `Environment Variables` 加入 `GEMINI_API_KEY`，按下 `Deploy` 即獲得專屬雲端網址。

## 研究工作台測試版

- 測試分支不發 Telegram／Discord，也不改用正式站的自選資料；自選依目前瀏覽器與網址儲存。「Telegram 測試」已改為 GitHub Actions 預演（不發送）。
- 驗收動線：手機首頁資料時間 → 搜尋 2330 → 個股淨回測與逐筆成交 → 加入自選 → 事件雷達。
- 用 `node --test tests/*.test.cjs`、`pip install -r requirements.txt` 安裝依賴，再用 `python -m unittest discover -s tests -p 'test_*.py'` 執行離線測試。
- 試用版不自動下單。策略與成本為研究模型，不代表獲利。跨裝置同步及事件主動推播不在本版。
- 晨報預定台北時間 08:00 送出。GitHub 排程常晚啟動；手動 `workflow_dispatch` 預設只預演。若要準時送出當天晨報，對預設分支觸發同一個 `update.yml`，並把輸入 `send_morning_briefing` 設為 `true`。程式仍依 `data/notify_state.json` 同一天只送一次。一般手動執行不要勾這個輸入。
- 盤中快照：GitHub `update.yml` 仍排每 10 分鐘，但 GitHub 常整段丟棄排程（例如 2026-12-24 台北早上只在 09:37 跑過一次）。Vercel 要靠 `vercel.json` 的 `crons`（UTC）才會準時打 `/api/intraday-tick`。這個專案在 Hobby 方案，單一 cron 一天只能跑一次，所以改成多筆「每天一次」的排程：週一至週五台北 09:00–13:45 每 15 分鐘一筆，13:40 再補一次。這條路由會更新模擬組合 overlay，也會把全市場盤中報價寫進 overlay；`/data/all_stocks.json` 與首頁名單會套上這層報價。頁面在前景時也會每 10 分鐘補打一次。即時畫面仍以 `/api/quotes` 為準，且不會用較舊時間戳覆蓋較新報價。盤中若全市場清單超過 20 分鐘沒更新，資料燈會轉黃並寫「全市場清單落後 X 分鐘」。


### 選股成績簿（#journal）

- 測試版透過精確來源快照保存首筆名單，公布日與行情交易日分開。預覽不自動跑正式排程；合併後，既有盤後資料流程成功時歸檔並計算成熟部位。
- 固定保留每組原始前十名、理由和分數，不用目前模型倒推舊榜。未滿期或無足夠價格資料不顯示假報酬；策略驗證須使用有日期與來源的實際樣本。

### 全球新聞影響雷達（#news）
- 來源：上市櫃重大訊息、NVIDIA 官方新聞、美歐央行、美國商務部 BIS 聯邦公報、Google News 的台積電／晶片媒體標題。僅涵蓋指定來源與近 14 天，不代表全網。
- 開啟頁面時查詢，頁面在前景時約 10 分鐘更新。部分來源失效時繼續顯示可用結果並標示；不會推播或自動下單。
- 股價方向為規則推估，不等於事實。官方公告、媒體標題與手動試算分開；手動輸入只在瀏覽器判讀。
