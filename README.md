# 瑞香內部系統整合平台

把 CRM、WMS 與營運工具整合成一個入口：一次登入、一個 sidebar、一套權限，部署在 Cloudflare。

目前平台包含 CRM、倉儲、多媒體管理、營運工具與小香助理，管理站在
<https://platform.rueisiang.com>；員工 HR 站在 <https://hr.rueisiang.com>。

## 架構

```
apps/
  portal/     Vite + React Router SPA（platform 管理前端）
  hr/         Vite + React Router SPA（hr 員工前端）
  api/        Hono on Cloudflare Workers（服務 platform 與 hr 的 API）
packages/
  auth/       權限目錄、OAuth、session、RBAC
  db/         drizzle schema（D1）＋ migrations
  cyberbiz/   CYBERBIZ API client 與 webhook 驗證
  config/     共用 tsconfig
tools/        報表 driver，供 GitHub Actions 或共用 Cloudflare Container 執行；刻意不在 pnpm workspace 裡
  cyberbiz-reports/          CYBERBIZ 出金表與商品銷售報表 driver（純 JS ＋ npm lockfile）
  shopee-sales-report-export/ 蝦皮銷售報表直接上傳、整理與 Drive 上傳服務（純 JS）
```

**platform 與 CDN 共用一個 Worker**：`apps/api/wrangler.toml` 的 `[assets]` 指向 `../portal/dist`，`run_worker_first = true` 先依 hostname 分流。CDN 只提供公開圖片與自動產生的[官網據點 JSON 快照](./tools/cyberbiz-blocks/store-locator/README.md)，platform 的 `/api/*` 進 Hono，其餘交給 Static Assets。多媒體的儲存、快取與設定契約見 [`docs/media-cdn.md`](./docs/media-cdn.md)。`apps/hr` 是獨立的靜態前端部署單位，透過 `VITE_API_BASE_URL` 呼叫共用 API。

**時間欄位一律存 UTC 的 `YYYY-MM-DD HH:MM:SS`**，寫入、讀取與比較各有固定的工具，見 [`docs/database-conventions.md`](./docs/database-conventions.md)。

三個入口（營運平台、HRIS、員工自助）各自服務誰、頁面怎麼分層、新系統放哪裡，見 [`docs/platform-navigation.md`](./docs/platform-navigation.md)。

**安全性全部在 API。** 前端的權限判斷（sidebar 顯示哪些項目、按鈕要不要出現）純粹是外觀——SPA 的 JavaScript 全在使用者手上，藏起來的按鈕不是安全機制。每一條 API 路由都必須自己驗權限。

## 開發

```bash
pnpm install
pnpm dev          # port 自動挑，啟動時會印出來
pnpm build
pnpm typecheck
pnpm test
```

`pnpm dev` 會同時起兩個東西：Vite（前端，有 HMR）與 `apps/api/src/dev/server.ts`
（把 Hono app 接上 node:http，配 node:sqlite 當 D1）。**這裡不用 `wrangler dev`**，
理由見下面那節——這台開發機起不了 workerd。

`pnpm dev` 會先挑好三個沒被占用的 port 再把服務起起來，所以同一台機器可以同時跑很多個
worktree，不必先講好誰用哪一號。第一個起來的會拿到 Portal `5173`、HR `5176`、API `8787`，
之後的往上遞補；實際號碼印在啟動訊息的最前面。要指定就照舊設 `API_PORT`／`PORTAL_PORT`／
`HR_PORT`，有設的一律不會被蓋掉。完整規則見
[`docs/development-workflow.md`](./docs/development-workflow.md)。

**文件寫在哪**：要照著做的步驟在 [`.claude/skills/`](./.claude/skills/)（開通與部署看
`platform-deploy`，出金表與商品銷售報表看 `cyberbiz-reports`）；系統現況與設計在
[`docs/`](./docs/)；還沒做的事在下面的「下一步」。分類規則見
[`docs/development-workflow.md`](./docs/development-workflow.md)。

開啟動訊息印出來的那個「假登入」網址（第一個 session 是 <http://localhost:5173/dev>），選一個身分直接進去，跳過 Google OAuth。hr app 換成 HR 那個 port。種子帳號
涵蓋管理者、主管、一般同仁、檢視者、沒有角色、已停用六種，方便直接比對
不同權限看到的畫面。

資料存在 `apps/api/local.sqlite`（已 gitignore），重開會留著；想重來就把檔案刪掉。

需要金鑰的功能（例如 CYBERBIZ 同步）從 `apps/api/.dev.vars` 讀，格式跟 wrangler 一樣，
一行一個。這個檔也在 .gitignore 裡：

```
CYBERBIZ_API_TOKEN=你的token
GOOGLE_MAPS_API_KEY=Google Maps Platform server key（Places API New + Maps Static API）
UPSTASH_REDIS_REST_URL=https://xxx.upstash.io
UPSTASH_REDIS_REST_TOKEN=你的token
```

HR 員工站本機可使用 `apps/hr/.env.local` 覆寫 `VITE_API_BASE_URL`、`VITE_MAPLIBRE_STYLE_URL` 與 `VITE_LIFF_ID`；本機預設不啟用 LIFF，因 LINE LIFF 必須使用 LINE Developers 登記的 HTTPS endpoint。正式部署由 GitHub repository variables `HR_API_BASE_URL` 與 `HR_LIFF_ID` 注入 API origin 與 LIFF app ID（未設定時分別使用 `https://platform.rueisiang.com/api` 與停用 LIFF）；圖磚 attribution 必須保留。

啟用 LIFF 時，LINE Developers 的 LINE Login channel 必須啟用 `openid` scope，LIFF endpoint 設為 `https://hr.rueisiang.com/`；Cloudflare API Worker 另設非機密變數 `LINE_LIFF_CHANNEL_ID` 為同一 LINE Login channel ID。LINE ID token 由 API 即時向 LINE 驗證，前端不可用 profile 或自行提供的 UID 代替。

Upstash 只影響 CYBERBIZ 商品目錄查詢的速度：沒設定的話用 SKU 連結品項或定時鏡像時
會直接翻官網商品目錄，功能是好的，只是要等幾秒。
`/dev` 那兩條路由是 dev server 自己接的，不在 Hono app 裡，所以正式環境不存在。

資料庫 schema 改動後：

```bash
cd packages/db && pnpm generate    # 產生 migration SQL
```

## 下一步

**這一節是這個 repo 唯一的 TODO 清單。** 做掉一項就從這裡刪掉；過程中發現新的就加進來。
不要在別的文件裡另外開一份待辦（規則見
[`docs/development-workflow.md`](./docs/development-workflow.md)）。

每一項的完成條件都一樣：程式碼、測試、文件與部署／回滾說明四樣齊備。**沒有實機
smoke test 的功能只能標記為「可合併」，不能標記為「已上線」。**

### 會計：內帳

規格見 [`docs/accounting-prd.md`](./docs/accounting-prd.md)。

- [ ] 報公帳併入月薪：核准時可選併入月薪，產生薪資加扣項（掛最近一個未結帳月份），該加扣項在 HRIS 唯讀，
      薪資結帳後員工端顯示已隨月薪發放。
- [ ] 在角色管理開一個「會計」角色，授予 `accounting:*`（非管理者的角色範本只在第一次初始化時建立）。
- [ ] 第二批：會計登記公司直接付的支出、支出列表與匯出 Excel；匯出格式先問會計事務所。
- [ ] 第三批：每月每店的收入減支出，以及帳期結帳與鎖帳。

### 多媒體：正式 CDN 開通與驗收

- [ ] 正式環境驗證據點 JSON 的首次發布、存檔後更新、停用／封存移除與發布失敗重試；確認 CDN 回應後再將新版 block 匯入 Cyberbiz。
- [ ] 確認 `media` bucket、CDN hostname 與 zone 專用 Cache Purge 憑證，依權限目錄重新同步並授權同仁；用正式 CDN 與 CYBERBIZ 外部圖片連結驗證首次顯示、相同 URL 換圖、瀏覽器重新驗證、刪除與 purge 失敗重試。設定契約與回滾邊界見 [`docs/media-cdn.md`](./docs/media-cdn.md)。

### HR：排班、出勤與薪資

產品規格分別見：

- [`docs/hr-navigation-prd.md`](./docs/hr-navigation-prd.md)
- [`docs/hr-employee-setup-prd.md`](./docs/hr-employee-setup-prd.md)
- [`docs/hr-attendance-prd.md`](./docs/hr-attendance-prd.md)
- [`docs/hr-scheduling-prd.md`](./docs/hr-scheduling-prd.md)
- [`docs/hr-leave-prd.md`](./docs/hr-leave-prd.md)
- [`docs/hr-special-workdays-prd.md`](./docs/hr-special-workdays-prd.md)
- [`docs/hr-bonus-prd.md`](./docs/hr-bonus-prd.md)
- [`docs/hr-insurance-setup-prd.md`](./docs/hr-insurance-setup-prd.md)
- [`docs/hr-payroll-settlement-prd.md`](./docs/hr-payroll-settlement-prd.md)

領域模型與共通 SQL 約束見 [`docs/hr-system-design.md`](./docs/hr-system-design.md)；正式實作依各 PRD 與既有 schema 盤點後切片，不以設計文件取代法遵確認。

- [ ] 完成月度人工假勤、給薪比例、人工扣款與假勤統計。
- [ ] 完成特殊上班日常駐規則、按需指派、補貼與薪資明細。
- [ ] 完成多 Scope、多 Policy 累加的獎金計算、明細與歷史快照。
- [ ] 完成薪資項目、個人加班規則、勞健保員工扣款、薪資試算、分批結帳與薪資調整。
- [ ] 敘薪打錯時可以刪除最近一版：限尚未被已結帳薪資批次引用，刪除要留稽核。目前只能再開一版，
      錯的那一版會永遠留在歷史裡。
- [ ] 完成勞健保年度同步、差異預覽、人工更新與失敗提醒。
- [ ] 完成 HR 管理頁面的權限、異常導向、responsive UI 與 API／migration 回歸測試。
- [ ] 完成 `hr.rueisiang.com` 正式 DNS／OAuth redirect／CI 變數設定，並執行 Edge、Chrome 與手機 smoke test。
- [ ] 建立 LINE Login channel／LIFF app、啟用 `openid`、登記 HR HTTPS endpoint，設定 GitHub `HR_LIFF_ID` 與 Cloudflare `LINE_LIFF_CHANNEL_ID`；以 LINE 內建瀏覽器完成首次平台登入、綁定成功轉場、後續自動登入、本人導覽／申請／薪資／通知與 GPS 打卡 smoke test。
- [ ] 以支援人員實機驗證 Email 開通／帳號連結、小香首次綁定、櫃位 GPS 打卡與已發放薪資袋；確認只有兩項本人導覽、其他申請入口及 API 不可用，停用帳號或人員後即時拒絕。
- [ ] 離職待補發款項提供獨立補發批次、付款追蹤與完成紀錄；不得為了補發而重算整月薪資或沿用復職入口。
- [ ] 資遣平均工資由畸零期間、法定排除期日及按日／時／件 60% 保障精準自動重建（目前須補 HR 覆核值）；另覆核舊制退休資格／適用前約定、非月薪特休、補休折現與扣繳規則。
- [ ] 離職預約生效與正式復職建立獨立任職區間，保留原任職與結算歷史。
- [ ] 以真實案例驗證即時離職、待審歷史申請、退保、最後薪資、特休折現、獎金待補發、帳號停權及付款登記。
- [ ] 完成至少兩個完整月份的平行計薪對帳，再正式啟用薪資結算。
- [ ] 完成 0.5 小時加班單位、固定加班金額、30 日制與相關給薪規則的法遵確認。
- [ ] 加班法定計算依平日、休息日、國定假日分別套用倍率；跨午夜的連續加班視為同一個工作日累計。
- [ ] 加班第一級倍率 `1_333_333` 是無條件捨去的 1⅓，金額會比法定下限少不到一元；改成不低於下限的算法。

### 蝦皮：改用 Open API 取數

銷售報表目前是半自動——人要登入賣家中心匯出 xlsx 再上傳。卡在登入的簡訊 OTP。
Open Platform 是另一條路：一次性授權換 refresh token，之後程式續期。POC 的範圍、
資料對照與驗收條件見 [`docs/shopee-open-api-poc.md`](./docs/shopee-open-api-poc.md)。

- [ ] 申請 Shopee Open Platform 開發者帳號，取得 `partner_id` 與 `partner_key`（人類執行）。
- [ ] 決定 T 欄「其他服務費」要不要計入業績——這題會改動驗收基準，沒答案不要開工。
- [ ] 實作「API JSON → orders 列」轉換與 token 續期，用 2026-07 跟既有結果對數字。

### CYBERBIZ：官網訂單回補與現場統一出庫

現場在 CYBERBIZ 統一處理實際出庫；官網接單先扣、出庫再扣會重複計算。訂單回補以
WMS 公司倉數量核對，寫入模式由部署設定決定，未設定時僅觀察。
查詢入口為「倉儲 → 操作紀錄 → 官網訂單回補」。
安全邊界與限制見 [`docs/cyberbiz-order-restock.md`](./docs/cyberbiz-order-restock.md)。
保留現場統一出庫時，不可再疊加蝦皮訂單自動扣 WMS 的另一套帳。

- [ ] 在觀察模式核對官網下單、取消、POS 排除、贈品、實際出倉及調倉的真實單據與庫存數字，完成後才評估啟用 `apply`。
- [ ] 確認 API token 具備讀訂單、讀商品與調整庫存權限，並確認訂單款式與 WMS 公司倉連結一致。
- [ ] 盤點漏接期間的差異與切換基準；不自動回補已出庫的歷史訂單。
- [ ] 驗證外部實體異動與訂單處理的競態，釐清跨系統讀取／差額寫入無法原子化的限制；必要時先完成實體單據入帳再擴大自動回補。
- [ ] 補齊組合品的庫存語意與部分取消／退貨的配對規則；目前遇到這類明細只記錄待確認。

### 報表執行：四個頁面合併成一頁

出金表、商品銷售、官網、蝦皮現在是四個 nav 項目，但它們的「最近執行」都讀同一張
`report_runs`，只是各自用不同條件撈，還要靠 `request_id` 前綴互相排擠。

- [ ] 改成 `/tools/reports/run/<driver>` 加 header bar 切換，以及共用的
      `/tools/reports/log`；前綴排擠換成一個「種類」欄位。header bar 只能顯示使用者
      有權限的分頁；蝦皮那頁是「先上傳檔案再觸發」，形狀跟另外三個不一樣。

### 官網對帳單：還沒驗過的事

- [ ] 有商家自行收款（貨到付款）的期間還沒遇過真檔案。parser 會擋下「拆分表少了那些
      訂單」並要求人工確認，等第一份出現再決定怎麼計入。

### 小香：模型目錄與退役設定驗證

- [ ] 部署後確認 Sandbox 顯示 GPT-6／GPT-6.1、Gemini 3.8；用正式帳號測工具呼叫、圖片輸入及跨 provider fallback，驗證帳號權限與實際用量。Codex 使用 Workers VPC；模型更新不代表正式帳號一定可用。
- [ ] 確認仍可用的 active model／fallback 不被改寫；退役主模型的回落與退役 fallback 的暫停都有提示，可在 Sandbox 重新儲存。若需回滾，先選擇該版 SDK 仍收錄且 provider 實際可用的模型，再回退 Worker；不要回到已退役的 GPT-5.4 mini。

### 小香：HR 本人查詢上線開通

- [ ] 部署後以平台管理者在 Sandbox 的「模擬員工本人」選擇兩位員工，驗證假單／特休隔離、未綁定與未啟用拒絕、查詢後撤銷綁定或管理角色，以及設定頁停用／重新啟用 HR 工具；確認模擬本人可與一般工具在同一個 session 多輪混用、不傳送 LINE，沒選員工或非管理者無法使用 HR 工具。
- [ ] 確認 LINE Login／LIFF 與小香 Messaging API channel 位於同一 LINE Provider，並以 LINE 私訊驗證本人假單、當期特休、解除綁定及群組不可查詢。

### 小香：用對話申請 HR 單據

設計與現況見 [`docs/assistant-sandbox.md`](./docs/assistant-sandbox.md) 的「HR 申請草稿」。

- [ ] 在 LINE 開通：把 `hr_request_draft_get`／`save`／`cancel` 改成已啟用並授權給 channel，用一個測試帳號實機走完「講到齊 → 收到卡片 → 按確認 → HR 頁面出現待審假單」，並確認連按兩下只有一張、按取消不會送出、舊卡片的按鈕失效。送出後那張卡片上的「取消申請」要能收回待審的申請、已核准的收不回。LINE 的 Flex 卡片沒有在實機驗證過。
- [ ] 部署後在 Sandbox 模擬一位員工，從「我想請假」講到出現確認卡片，確認模型一次只問一件事、不會說「已送出」，換成第二種申請時會提醒舊草稿。

### 小香：MCP tools

`mcp` 目前只是 tool registry 上的 surface 標記，除了唯讀的
`POST /api/mcp/cyberbiz-reports` 之外，還沒有通用的 MCP transport adapter。

- [ ] 先決定範圍：把平台內建 tools 暴露成 MCP server，或另外支援外部 MCP server；
      兩者的 authentication、權限與風險不同。
- [ ] 以現有 `ToolContract`、permission 與 surface registry 為基礎，建立 MCP transport、
      tool listing、tool call、timeout、錯誤格式與 audit log。
- [ ] 為 MCP client／server 設定 allowlist、credential 隔離、request size／rate limit 與
      取消機制，不能繞過目前 Sandbox／LINE 的 tool permission。
- [ ] 補上 protocol、權限、錯誤、重試與並行請求 tests，並提供本機與 Cloudflare
      deployment 的設定說明。

接外部 MCP 工具的限制與風險見
[`docs/assistant-multi-account-design.md`](./docs/assistant-multi-account-design.md)。

### 小香：VPC egress 與用量

- [ ] 持續觀察 Sandbox 與 LINE 經 [Workers VPC `cf1:network`](https://developers.cloudflare.com/workers-vpc/configuration/vpc-networks/)
      的 ChatGPT OAuth HTTP／SSE、token refresh、取消與錯誤率。驗收 Sandbox 圖片上傳後的視覺提問與後續引用同圖追問，
      確認 DO 能從現有 NAS storage 取回圖片、納入 context 並完成 Codex 推論；VPC 只改模型 request 的出口，
      不代表圖片儲存已脫離 NAS。
- [ ] 新增 LINE Push API 用量分析，至少顯示 fixed-window 用量、剩餘額度、查詢時間區間
      與群組／事件明細。
- [ ] 建立日／週／月與自訂 duration 的群組、模型、tool 用量分析頁。

### 小香：多帳號與客服

官網客服自己的 LINE 官方帳號、channel／對話兩層工具權限的後續、每個對話的 system prompt
補充，以及客服的身分驗證。設計已經寫好但一行都還沒做，見
[`docs/assistant-multi-account-design.md`](./docs/assistant-multi-account-design.md)。

### 倉儲：R2 bucket

R2 是倉位照片在沒有 NAS 時的 fallback，目前**還沒開通**（要在 Cloudflare 走一次訂閱流程）。
兩種儲存都沒設定時，上傳照片會回「尚未設定照片儲存空間」，地圖與庫存不受影響。
開通步驟見 `platform-deploy` skill 的 5.1。

### Production smoke 與 CYBERBIZ webhook

下列驗收需要正式帳號或 CYBERBIZ 後台權限，不能用本機 fixture 取代；完成後把結果留在
對應 PR／deploy 紀錄，不要把登入 cookie 或外部 payload 貼進 repo。

- [ ] WMS：登入正式站完成單一 CYBERBIZ 品項同步與全部同步，確認數量、安全庫存與操作紀錄。
- [ ] CRM：登入正式站完成客戶列表、標籤與核准的測試客戶寫入 smoke test，確認 target tables 與 CYBERBIZ 回應一致。
- [ ] CYBERBIZ：在後台確認實際啟用的會員、商品／庫存 Webhook Events、endpoint 與驗證設定；再以 production event log 對照是否有漏送。
- [ ] CYBERBIZ 報表 Container runner：先由 Linux CI 建置並驗證 image；取得操作授權後，配置 Cloudflare 報表 secrets，以指定店別與期間驗證登入、2FA、Drive、D1 與 Portal 終態，再決定是否切換 `CYBERBIZ_REPORT_RUNNER_MODE`。切換前保留 GitHub Actions 備援，回滾方式是切回 `github`。

## 出金表：它跑在哪、憑證從哪來

出金表**不在 Worker request 裡跑**。Worker 有執行時間上限，而這個流程要開瀏覽器登
CYBERBIZ、等 2FA 驗證信、下載 xlsx、寫欄位、上傳 Drive——一趟三分半。平台可透過 GitHub
Actions 執行，或在明確啟用後交給共用 ReportRunner DO／Container 序列執行。

目前 `CYBERBIZ_REPORT_RUNNER_MODE` 預設為 `github`；GitHub Actions 是未切換前的執行路徑與備援。
Container 模式需先由管理者配置 Cloudflare secrets 並完成受控 smoke test，不會因部署程式碼自動啟用。共用佇列每筆工作最多執行 60 分鐘；CYBERBIZ driver 會在 55 分鐘先終止子程序，超過 60 分鐘則 DO 強制停止 Container 並釋放佇列，較長期間請分批執行。

| 誰 | 做什麼 | 碰得到憑證嗎 |
|---|---|---|
| 平台（Worker） | 記「有哪些店」「誰按了執行」；依模式觸發 GitHub workflow 或共用 DO | GitHub 模式使用 PAT；Container 模式只把必要報表憑證注入 Container |
| GitHub Actions runner | fallback，真正跑 `tools/cyberbiz-reports/payout/driver.mjs` 或 `sales/driver.mjs` | ✅ GitHub repository secrets |
| ReportRunner DO／Container | Container 模式下序列化執行報表 driver | ✅ Cloudflare Worker secrets 注入；與平台登入 OAuth 分開 |

`tools/` 刻意留在 pnpm workspace 之外（`pnpm-workspace.yaml` 只 glob `apps/*`
與 `packages/*`）：它相依 Playwright，拉進來會讓每個人的 `pnpm install` 都扛一份
只有 runner 用得到的瀏覽器函式庫。它自己用 `npm ci`，CI 另外跑 `node selftest.mjs`。

**店別設定依執行方式決定。** `config.json` 是工具直接執行時的設定（CYBERBIZ 網址、Drive
根目錄、欄位公式與預設店別），由維護者管。平台觸發 workflow 時，Worker 會把 D1 的店別、
scope ID 與 Drive 設定放進 `stores_json`，runner 以這次執行的輸入為準。

### CYBERBIZ 手動上傳

「上傳報表」頁也接受 CYBERBIZ 的原始 XLSX 出金表與商品銷售總表；出金與銷售分別沿用
`tools:payout:run`、`tools:cyberbiz-sales:run` 權限，跳過 CYBERBIZ 自動登入與寄信取檔。
預覽後將原始 XLSX 存入 R2 暫存，由共用 ReportRunner 背景佇列重新解析，取檔後與自動 driver
共用同一條流程：出金補 H～L 對帳欄位與陣列公式、以 XLSX 上傳 Drive、暫存轉檔驗算總計，
最後才匯入 D1；商品銷售保留原始 XLSX，不增加出金欄位。Google 原生試算表只用於暫存驗算，
不取代正式 XLSX。店別由同仁確認，原始內容不能驗證店名。

POS 報表只有單一完整月份才更新 D1；自訂區間（含跨月）只保存 Drive，不改動月報。出金按關帳日期
加總收入金額，重傳更新同日資料、不累加；銷售沿用 SKU 對應並取代該店該月的系統匯入資料，
人工修訂仍優先。來源小數保留供預覽與公式驗算，D1 沿用逐列四捨五入。缺 SKU 或未對應 SKU
會保留原檔並標示未完成，其餘可識別資料仍處理。
出金同名整月檔另存版本、自訂區間同名檔跳過；銷售每次新增原檔，都不覆寫人工對帳檔。

官網半月對帳單沿用 `tools:shop-report:run` 權限，只能上傳到啟用中的官網通路。請下載對帳中心的「對帳單」而不是「訂單明細」，保留完整活頁簿；每次一期（1–15 日或 16 日至月底）。前端與背景共用官網解析規則，驗證總表、訂單與商品拆分表後，原始 XLSX 完整保存至官網 Drive，不加 POS 對帳公式。同一期重傳取代該期銷售與每日淨入帳，兩期重新加總月報，不重複累加；期間、月報 SQL 加總與每日淨入帳在同一 D1 batch 更新，手動／自動並行不會寫回舊總額；同名 Drive 檔新增保存、不覆寫舊檔。此入口不登入 CYBERBIZ，也不會確認帳款，仍須同仁到後台人工確認。

送出後可關閉頁面，回來會接續最近一次手動上傳的狀態；Drive 連結、略過原因與錯誤會出現在
執行面板與持久化摘要，手動工作不會被自動下載頁誤認為 GitHub workflow。共享 Runner 的 POS 狀態入口依資料庫報表種類檢查，不以 `cf-` 前綴代替權限隔離。
此入口需要 R2、ReportRunner、報表專用 Google Drive OAuth 與 D1 ingest token，不需要
CYBERBIZ 登入或 Gmail 憑證，也不受自動下載的 `CYBERBIZ_REPORT_RUNNER_MODE` 選擇影響。
暫存來源在工作結束後清理；Runner 的清理 POST 失敗時，由 DO 直接刪除 R2 並重試，不靠
`expiresAt` 中繼資料當作自動到期刪除。
部署需更新 Worker 與 Runner image；以核准的店別／月份驗證 Drive 檔案、公式總計、D1 與重新開頁
進度後才視為上線。回滾時回復 Worker 與 image；已上傳的版本檔與 D1 資料不會自動刪除。

### 需要哪些 secret

設在**本 repo** 的 Settings → Secrets and variables → Actions：

| Secret | 是什麼 |
|---|---|
| `CYBERBIZ_USERNAME` / `CYBERBIZ_PASSWORD` | CYBERBIZ 後台帳密 |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | OAuth 用戶端（桌面應用程式類型） |
| `GOOGLE_REFRESH_TOKEN` | Drive ＋ Sheets 讀寫 |
| `GMAIL_REFRESH_TOKEN` | Gmail 唯讀（收 2FA 驗證信與報表附件） |

另外 Worker 端的 `GITHUB_TOKEN` 是 GitHub 模式的 fallback 憑證：fine-grained PAT，需給出金與蝦皮所使用 repo 的
**Actions 讀寫**（觸發與查狀態）。目前 `cyberbiz-reports` skill 記錄 GitHub Actions 模式；Container 模式的 Cloudflare secret
開通步驟尚未寫入操作指南，因此不能只靠部署此程式碼啟用。完成獨立的憑證開通與受控 smoke test 前，保留 GitHub Actions secrets 與 workflow。

### 這些憑證掛在哪個 Google 帳號

**寫下來是因為它一點都不明顯，而且過期時第一個要回答的就是這題。**

- GCP 專案 `rueisiang-505215`，擁有者 `rueisiang.soap@gmail.com`——OAuth 用戶端
  （client id / secret）建在這裡，**要用這個帳號登入 Console 才看得到**
- `GOOGLE_REFRESH_TOKEN` 授權給 `rueisiang.soap@gmail.com`：Drive 的「通路銷售紀錄」
  在這個帳號底下
- `GMAIL_REFRESH_TOKEN` 授權給 `eli-lin@ecotech.tw`：2FA 驗證信與 CYBERBIZ 寄來的
  報表附件都進這個信箱

**兩個是不同帳號**，所以下面的指令要帶帳號當提示，免得瀏覽器拿已登入的那個去授權。

### 重新產生 refresh token

```bash
cd tools/cyberbiz-reports
npm ci
node setup.mjs auth  rueisiang.soap@gmail.com   # → GOOGLE_REFRESH_TOKEN
node setup.mjs mail  eli-lin@ecotech.tw         # → GMAIL_REFRESH_TOKEN
```

要跑兩次：scope 不同，Google 給的是兩個不同的 token。`setup.mjs` 會去
`Downloads` 找 `client_secret_*.json`（Console 下載的那份，**應用程式類型要選
「桌面應用程式」**，選 Web 會失敗），把四個值一起寫進 `.env`，你再貼進 GitHub Secrets。

`.env` 已被 gitignore。`mail` 跑完會印出實際授權到的信箱讓你對照。

## 蝦皮銷售報表

蝦皮報表工具位在營運工具底下的「蝦皮銷售報表」。使用者直接上傳從蝦皮下載的加密
xlsx；Worker 先暫存檔案，再交給共用的 ReportRunner Durable Object 佇列，依序重用 Cloudflare
Container 解密、整理並上傳到設定好的 Google Drive，完整月份也會匯入 D1。GitHub Actions
workflow 保留為手動備援。目前不會自動登入蝦皮。
報表工具也可以獨立使用：`node tools/shopee-sales-report-export/driver.mjs --input
<檔案> --password <密碼> --drive-folder-url <Drive資料夾連結>`。

工具輸出的 `業績計算` 以 A 欄訂單編號去重，單筆為 `G-S-U`；`商品銷售統計` 以
`Z＋AA` 合併商品鍵，加總 AH 數量。加密 xlsx 在 Windows 會使用 Microsoft Excel
解密，Linux/GCP 需要安裝 `msoffcrypto-tool`。未來若能以 Email OTP 搭配 Gmail API
穩定完成蝦皮驗證，再另行增加自動匯出流程；目前不會把驗證碼寫入平台或嘗試繞過。

**OAuth 同意畫面還在「測試中」**，所以：

- 兩個帳號都要在「測試使用者」名單裡
- 會看到「Google 尚未驗證這個應用程式」→ 進階 → 繼續前往
- 測試中的 token 官方說法是 7 天到期。若重產出來的 token 過幾天就失效，就是卡在
  這條，要把發布狀態改成「正式版」

## 倉儲需要的兩個外部服務

兩個都是「沒有也能跑，只是少一塊」，不會讓整個系統起不來——這是刻意的，
而且有測試釘著。

| 服務 | 給誰用 | 沒設定會怎樣 | 正式站 |
|---|---|---|---|
| **R2** bucket `rueisiang-platform-uploads` | 倉位的現場照片 | 上傳回「尚未設定照片儲存空間」，地圖與庫存完全正常 | ❌ 還沒開 |
| **Upstash Redis**（`UPSTASH_REDIS_REST_URL` / `_TOKEN`） | 快取 CYBERBIZ 商品目錄一天 | SKU 連結品項或定時鏡像時直接翻官網，慢幾秒但功能正常 | ✅ |

Upstash Redis 是平台的選用快取服務。Workers 開不了原生的 Redis 連線，但 Upstash
的 REST 端點只是一個 HTTPS 請求——那正好是 Worker 做得到的形式。

R2 要先建 bucket：

```bash
npx wrangler r2 bucket create rueisiang-platform-uploads
```

（開通 R2 要在 Cloudflare 完成一次訂閱流程。用量在免費額度內是 $0：10 GB 儲存、
流量不計費，而倉位照片撐死幾百 MB。）

## 這台開發機的兩個限制

**1. Windows on ARM 跑不了 `workerd`。** **任何** wrangler 指令在本機都會失敗，連 `wrangler whoami` 都是（`Unsupported platform: win32 arm64`）——wrangler 一啟動就載入 workerd。這不是設定問題，是這個平台沒有對應的執行檔。

所以本機開發改用 `apps/api/src/dev/server.ts`：Worker 的進入點本來就只是一個 fetch handler，接上 node:http 再配 node:sqlite 當 D1，就能跑真正的路由、真正的 SQL、真正的 migration。部署與 Worker 設定的實機驗證都在 CI（Linux）上做。

因此 `pnpm-workspace.yaml` 裡把 `workerd` 的安裝腳本關掉——開著會讓整個 `pnpm install` 直接失敗。CI 若需要那支執行檔，在部署 workflow 裡單獨處理。

**2. migration 的本機驗證用 `node:sqlite`。** D1 就是 SQLite，所以產生的 migration 可以直接用 Node 24 內建的 `node:sqlite` 套用驗證，不需要 workerd，也不必額外裝套件。
