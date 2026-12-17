# iSCIM-Service

圖表與公開內容服務。`/api/charts` 的讀取請求（GET）公開，使用者端可直接開啟網址；建立、修改、刪除請求（POST／PUT／DELETE）只供前端專案（tsm-static-2.0）的 server 呼叫，須帶 `X-Charts-Api-Key`（`CHARTS_API_KEY`）。`/api/content` 提供活動、商城、系統音樂、推薦清單、進階卡片目錄、數字 demo 資料、demo 上傳音樂、黃金名單預設名單與地點資料，皆為公開唯讀內容。`/api/auth`、`/api/user` 為會員註冊與登入，資料存於 Postgres（見[會員與認證](#會員與認證-apiauthapiuser)）。

```bash
npm run dev    # 本機開發
npm test       # 編譯並執行測試
npm start      # 編譯並啟動（編譯在 prestart，服務本身直接由 node 執行，才收得到部署平台的 SIGTERM）
```

使用 Node.js 22（`.node-version`）。推送到 `main` 或開 pull request 時，GitHub Actions 會執行 `npm test`（`.github/workflows/test.yml`）。

若與 Nuxt 同機開發，請為此服務指定不同 port，例如 `PORT=3001 npm run dev`。

## 環境變數

見 [.env.example](.env.example)。本機開發時 `npm run dev`／`npm start` 會讀取專案根目錄的 `.env`（已設定的環境變數優先）。正式環境（`NODE_ENV=production`）必須設定 `CHARTS_API_KEY`、`CHART_KEY_SECRET`、`DATABASE_URL`、`AUTH_SECRET` 與 `INTERNAL_API_KEY`，`STORAGE_DIR` 須指向持久磁碟，否則重新部署後產生的圖卡會遺失。

## 數字圖卡組 `/api/charts/numbers`

| 種類 | 用途 | 圖卡組 ID | 保留 |
| --- | --- | --- | --- |
| `today` | 今日頁：以當天日期為生日，同一天全站共用 | `today-{YYYY-MM-DD}` | 到「今天 − `TODAY_CHART_KEEP_DAYS`」 |
| `calculation` | 試算頁：依輸入即時產生，相同輸入共用 | `calc-{HMAC(輸入)}` | 最後存取後 `CALCULATION_CHART_TTL_DAYS` 天 |
| `user` | 個人頁：每位會員各自一份 | `user-{uuid}` | 永久；資料變更時重建並刪除舊的 |

| 方法與路徑 | Request | Response |
| --- | --- | --- |
| `GET /today/:date` | Query `cardIds?`（逗號分隔） | `{ success, result: NumberChartSetResult }` |
| `POST /calculations` | Body `{ birthDate, birthTime?, gender?, cardIds? }` | 同上 |
| `PUT /users/:userId` | Body 同上 | 同上 |
| `DELETE /users/:userId` | 無 | `204`（帳號刪除時呼叫，不存在也回 `204`） |
| `GET /sets/:setId/:fileName` | `user-` 圖卡組需 Query `exp`、`sig`（卡片 API 發出的簽章） | 圖檔；簽章無效或過期 `403`，不在該組 manifest 中時 `404` |

```ts
interface NumberChartSetResult {
  setId: string
  kind: 'today' | 'calculation' | 'user'
  createdAt: string
  cards: { cardId: string; url: string }[]  // url 為 /api/charts/numbers/sets/{setId}/{fileName}
}
```

- `birthDate` 為 `YYYY-MM-DD` 且不晚於明天；`birthTime` 為 `HH:mm`；`gender` 為 `male`／`female`／`other`。姓名不影響圖卡，不收也不存。
- `today` 的日期依使用者裝置時區判定，只接受與 UTC 今日相差一天以內的日期。
- `cardIds` 省略時為全部；未知的 ID 回 `400`。只產生被要求的卡片，之後要求新卡片時才補產生，因此前端只為已解鎖的會員要求付費卡片。
- 同一個圖卡組的請求依序處理，同時多個相同輸入只產生一次。
- 同一個圖卡網址的內容不會改變：`today`、`calculation` 為 `public, max-age=86400, immutable`；`user` 為 `private, max-age=<簽章剩餘秒數>`。
- 過期清理在啟動時與每小時執行一次（`services/numberChartCleanup.ts`）。

儲存結構：

```
storage/numbers/
├─ sets/{setId}/manifest.json、{cardId}.{ext}
└─ users/{userId}.json   # { setId, inputDigest }
```

目前的產生器（`services/numberChartGenerator.ts`）為 demo，依圖卡組種類複製分析對象的範本圖（見[Demo 靜態圖](#demo-靜態圖)）：`today` → `public/charts/today/numbers`、`calculation` → `public/charts/calculation/numbers`、`user` → `public/charts/demo-user-01/numbers`（每位會員各自一組，內容相同）；正式版只需替換 `generateCard`。`cardIds` 可用的 ID 為該種類範本資料夾中的檔名（不含副檔名）。

替換範本圖後，已產生的圖卡組不會自動更新（同一網址內容不變）：`today`、`calculation` 會依保留期限過期重建，`user` 為永久，需清除 `STORAGE_DIR/numbers/` 才會改用新範本。

## Demo 靜態圖

本服務目前為 demo，分析圖表尚未依出生資料產生，**所有帳號依分析對象讀取同一組素材**（對應關係只定義在 `src/models/chartsModel.ts`）：

| 分析對象 | 素材資料夾（`public/charts/` 下） | 使用者端網址 |
| --- | --- | --- |
| 今日 | `today/{category}` | 數字：`today` 圖卡組；五行：`/api/charts/five-elements/today/:fileName` |
| 試算 | `calculation/{category}` | 數字：`calculation` 圖卡組；五行：`/api/charts/five-elements/calculation/:fileName` |
| 會員本人（每位會員） | `demo-user-01/{category}` | 數字：`user` 圖卡組；五行：`/api/charts/five-elements/self/:fileName` |
| 黃金名單成員（每位會員的每位成員） | `demo-user-01/gold-list/demo-member-01/{category}` | `/api/charts/gold-list-member/:category/:fileName` |

- `category`：`numbers`、`five-elements`；檔名為進階卡片目錄（`data/content/cosmos/*.json`）`imageUrl` 的檔名。
- 五行與黃金名單成員的圖：任一張不限等級的贈送卡片使用的圖可公開取得；只被付費或限定等級的卡片使用的圖需卡片 API 發出的簽章（`exp`、`sig`，否則 `403`）；沒有卡片使用的圖 `404`。
- 替換 demo 素材只需換掉對應資料夾中的同名檔案。

另有瀏覽用的靜態圖 API，依資料夾直接取圖：`public/charts/{scope}/{category}/{fileName}`（`scope`：`today`、`calculation`、`demo-user-01`），黃金名單為 `public/charts/demo-user-01/gold-list/{memberId}/{category}/{fileName}`，例如
`GET /api/charts/gold-list/demo-member-01/five-elements/reci.png`。`GET /api/charts` 會列出這些圖檔，黃金名單的項目包含 `scope: "gold-list"` 與 `memberId`。

| 方法與路徑 | Response |
| --- | --- |
| `GET /api/charts` | `{ success, result: { scope, memberId?, category, fileName, url }[] }` |
| `GET /api/charts/:scope/:category/:fileName` | 圖檔；不存在時 `404` |
| `GET /api/charts/gold-list/:memberId/:category/:fileName` | 黃金名單圖檔；不存在時 `404` |
| `GET /api/charts/five-elements/:scope/:fileName` | 五行進階卡片的圖（`scope`：`self`／`today`／`calculation`）；存取規則見上方 |
| `GET /api/charts/gold-list-member/:category/:fileName` | 黃金名單成員分析卡片的圖（`category`：`numbers`／`five-elements`）；存取規則見上方 |

## 公開內容 `/api/content`

內容 JSON 與地點索引保存在 `data/content/`。前端與 App 使用的是同一份資料的前端契約版本（`/api/numbers`、`/api/locations`、`/api/activities` 等，見下方）。

| 方法與路徑 | Request | Response |
| --- | --- | --- |
| `GET /api/content/activities` | 無 | 活動消息 DTO |
| `GET /api/content/store/memberships` | 無 | 會員方案目錄 |
| `GET /api/content/store/point-packs` | 無 | 點數包目錄 |
| `GET /api/content/store/services` | 無 | 服務目錄 |
| `GET /api/content/music/default` | 無 | 依快慢分組的系統音樂 |
| `GET /api/content/music/playlists` | 無 | Numbers、五行與預設個人清單 |
| `GET /api/content/music/uploads` | 無 | 個人上傳音樂（demo，所有會員相同；正式版改為依會員儲存） |
| `GET /api/content/gold-list/default-members` | 無 | 黃金名單初始名單（demo 假名單，新會員第一次讀取時複製；正式版應為空名單） |
| `GET /api/content/cosmos/numbers/advanced-cards` | 無 | 數字進階卡片目錄 |
| `GET /api/content/cosmos/five-elements/advanced-cards` | 無 | 五行進階卡片目錄 |
| `GET /api/content/numbers/profile-metrics` | 無 | 數字指標（demo 固定值，尚未依生日計算） |
| `GET /api/content/numbers/horoscope-images` | 無 | 陽曆／陰曆命盤與脈輪圖（demo，所有人相同） |
| `GET /api/content/numbers/current-horoscope-history` | 無 | 流年命盤歷史紀錄全集（demo；分頁與日期篩選見 `/api/numbers/current-horoscope-history`） |
| `GET /api/content/locations/countries` | 無 | 國家選項 |
| `POST /api/content/locations/cities` | `{ country }` | `{ cities }` |
| `POST /api/content/locations/coordinates` | `{ country, city }` | 城市名稱與座標 |
| `POST /api/content/locations/reverse` | `{ lat, lng }` | 最近城市、國家與座標 |

地點查詢的 POST 僅執行唯讀查詢，不會寫入資料；無效輸入回 `400`，找不到城市座標回 `404`。

tsm-static-2.0 的五行進階卡片以 `/api/charts/five-elements/:scope/:fileName` 取圖、黃金名單成員分析以 `/api/charts/gold-list-member/:category/:fileName` 取圖；數字進階卡片（本人、今日、試算）改用上方的圖卡組。

## 會員與認證 `/api/auth`、`/api/user`

行為與 request／response 依前端專案 tsm-static-2.0 的 `docs/API_CONTRACTS.md`（第 1～2 章與 4.1、4.2），驗收以該專案的契約測試為準：

```bash
# 以記憶體資料庫與檔案寄件匣啟動（不會碰到 .env 的 DATABASE_URL）
DATABASE_URL=pglite:memory MAIL_OUTBOX=file MAIL_OUTBOX_DIR=/tmp/iscim-outbox CLIENT_IP_HEADER=x-forwarded-for PORT=3001 npm start
# 在 tsm-static-2.0 執行
CONTRACT_BASE_URL=http://localhost:3001 CONTRACT_MAIL_OUTBOX_DIR=/tmp/iscim-outbox \
  npx vitest run --config vitest.contract.config.ts tests/contract/auth.contract.test.ts tests/contract/user.contract.test.ts
```

目前實作：Email 註冊、登入（網頁 cookie 與 App token 兩種模式）、登出、`me`、token 換發、Email 確認信、忘記／重設密碼、Google／Apple 登入與社群帳號綁定、`GET /api/user`、`PUT /api/user/update`、變更密碼、刪除帳號（含撤銷 Apple 授權），以及 `GET /api/health`。頭像上傳見[數字、五行、地點、活動與素材](#數字五行地點活動與素材)；刪除帳號時本服務保存的會員資料（含頭像與圖卡）一併刪除。

- 資料表（`accounts`、`profiles`、`auth_sessions`、`email_tokens`）定義在 `src/database/schema.ts`，server 啟動時只建立尚不存在的資料表；變更既有欄位需另外撰寫遷移。資料表欄位為 snake_case，只存在 `src/models/`，對外一律轉為 camelCase 的 `User` 等 DTO。
- 不建立任何預設帳號；demo 與測試用帳號需另外註冊。
- 頻率限制計數存在記憶體，重啟後歸零。
- CORS：`/api/auth`、`/api/user`、`/api/health` 等會員與前端 API 只允許 App 的 origin（`capacitor://localhost`、`https://localhost`、`http://localhost`），不開放 credentials；`/api/content`、`/api/charts`、`/api/assets` 維持任何來源。
- 錯誤回應為 `{ statusCode, statusMessage, message, data? }`（另保留 `success: false`）。

### Google／Apple 登入

- 端點：`POST /api/auth/{google,apple}` 取得授權頁網址、`GET /api/auth/callback`（Google）、`POST /api/auth/apple/callback`（Apple，form_post）、`POST /api/auth/token/{google,apple}`（App 換 token）、`POST /api/user/social-links/:provider` 與 `/complete`（綁定）。流程與帳號對應規則見前端專案 `docs/ARCHITECTURE.md` 的「Google 登入」「Apple 登入」「社群帳號綁定」。
- 需設定 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`；`APPLE_CLIENT_ID`、`APPLE_TEAM_ID`、`APPLE_KEY_ID`、`APPLE_PRIVATE_KEY`。未設定時對應端點回 `501`。
- 回呼網址取自請求網域：App 直接呼叫時為本服務網域；舊版 App 與網頁經前端專案轉送時為前端網域（以帶內部金鑰的 `X-Frontend-Origin` 判斷）。因此 Google Cloud Console 的「已授權的重新導向 URI」與 Apple Services ID 的 Return URLs 兩個網域都要登記：
  - `https://iscim-backend.onrender.com/api/auth/callback`、`https://iscim-backend.onrender.com/api/auth/apple/callback`
  - `https://tsm-static-2-0.onrender.com/api/auth/callback`、`https://tsm-static-2-0.onrender.com/api/auth/apple/callback`
- `state` 與 verifier 以 `AUTH_SECRET` 簽成 10 分鐘有效的 JWT，不寫入資料庫；網頁版 verifier 存在 `google-oauth`／`apple-oauth` cookie。

## 音樂 `/api/music`

與前端專案 `/api/music/*` 相同的契約（前端專案原樣轉送）：公開版為系統音樂與推薦清單（不需登入）；付費版為 demo 上傳音樂、個人播放清單與預約播放，需在商城解鎖音樂療法（`data/content/store-services.json` 的 `musicTherapy`，`durationDays` 天內有效），未解鎖或已到期回 `403`（資料保留，重新解鎖後恢復；存於 `music_playlists`、`music_schedules`，刪除帳號時一併刪除）。曲目一律取自 `data/content/` 的音樂目錄。

## 點數、商城、黃金名單與脈輪檢測

與前端專案相同的契約（前端專案原樣轉送），規則（價格、資格、每日額度、冷卻）與前端專案相同；資料刪除帳號時一併刪除。

| 路徑 | 權限 | 資料表 |
| --- | --- | --- |
| `GET /api/points/transactions` | 登入 | `point_transactions` |
| `/api/points/transfer`、`/transfer/recipient`、`/transfer/favorites[/:code]` | gold 以上 | `point_transactions`、`point_transfer_favorites` |
| `GET`／`POST /api/points/lottery` | 登入 | `lottery_draws` |
| `GET /api/store/memberships`、`/point-packs`、`/services`、`/services/unlocked` | 無 | 商城目錄（`data/content/`）、`service_unlocks` |
| `POST /api/store/services/unlock` | 登入（成員解鎖需 gold 以上） | `service_unlocks` |
| `POST /api/store/memberships/questionnaire` | 登入 | `profiles` |
| `POST /api/store/iap/purchases`、`GET /api/store/transactions` | 登入 | `iap_transactions` |
| `GET`／`PUT /api/gold-list`（最多 1000 名） | gold 以上 | `gold_lists` |
| `/api/chakra-detection`、`/api/chakra-detection/energy` | platinum 以上 | `chakra_detections`、`chakra_energy_detections` |

點數異動一律在資料庫交易中鎖定會員資料列（`SELECT … FOR UPDATE`），餘額、流水帳與解鎖／抽獎／入帳紀錄一起寫入，並行請求不會重複扣點或超用額度。

會員等級由低到高為 `free`、`advanced`、`premium`、`gold`、`gold_plus`、`platinum`、`diamond`；權限、回饋點數與分享回饋上限以 `data/content/store-memberships.json` 為準，修改方案內容時需一併確認 `rewardPoints` 與顯示文字一致。購買會員方案時依 `src/services/referralService.ts` 發放兩層分享回饋。

App 內購買入帳會向 Apple／Google 確認交易，需設定 `APP_STORE_*`（App Store Server API 金鑰）與 `GOOGLE_PLAY_*`（service account）；未設定時該商店回 `501`。

## 數字、五行、地點、活動與素材

與前端專案相同的契約（前端專案原樣轉送；App 可直接呼叫）：

| 路徑 | 權限 | 說明 |
| --- | --- | --- |
| `GET /api/numbers/profile`、`/horoscope-images`、`/current-horoscope-history` | 無（流年命盤與其歷史需 premium 以上） | demo 數字指標、命盤與流年歷史（分頁 10 筆、`date?`、`offset?`） |
| `POST /api/numbers/calculate` | 無（同一 IP 每 5 分鐘 30 次） | 依輸入回傳數字指標 |
| `GET /api/numbers/advanced-cards` | 無 | 本人數字進階卡片；登入且已設定生日時產生 `user` 圖卡組，付費圖為簽章網址 |
| `GET /api/numbers/advanced-cards/today?date=` | 無 | 今日圖卡（日期只接受 UTC 今日前後一天），點數解鎖的卡片一律鎖住 |
| `POST /api/numbers/advanced-cards/calculate` | 無（同一 IP 每 5 分鐘 30 次） | 試算圖卡，點數解鎖的卡片一律鎖住 |
| `GET /api/cosmos/five-elements/advanced-cards?scope=` | 無 | 五行進階卡片，`scope` 預設 `self` |
| `GET /api/gold-list/members/:memberId/analysis` | gold 以上 | 黃金名單成員的數字與五行卡片（依擁有者替該成員解鎖的服務；圖表為所有成員共用的 demo 素材 `demo-member-01`） |
| `GET /api/locations/countries`、`POST /cities`、`/coordinates`、`/reverse` | 無 | 與 `/api/content/locations/*` 相同 |
| `GET /api/activities` | 無 | 與 `/api/content/activities` 相同 |
| `POST`／`DELETE /api/user/avatar` | 登入 | 上傳（multipart `file`，PNG／JPEG／WebP／GIF，依檔案內容判斷，≤5 MB）／刪除頭像；回傳 `{ avatar }` |
| `GET /api/assets/:bucket/*` | 無 | `avatar` 由 `avatars` 資料表讀取；`music_*` 讀取 `public/music/{bucket}/`，沒有的檔案與 `numbers`、`five_elements` 代理 Supabase Storage 的公開網址（皆支援 `Range`） |

- 沒有在商城上架的卡片為會員方案贈送項目，依 `data/content/cosmos/*.json` 的 `minLevel` 開放（未設定者訪客也可看），等級不足時回傳 `requiredLevel`。
- 未解鎖的卡片不回傳 `imageUrl`、`crashHesitation`；付費與限定等級卡片的 `imageUrl` 為簽章網址（以 `AUTH_SECRET` 簽署，有效 10～20 分鐘），App 以 CSS 載圖、帶不了 Authorization header，因此以網址授權。
- 音樂快取 30 天且網址沒有版本：更換音檔內容時請改用新檔名並更新 `data/content/` 的 `src`。音檔會永久留在 git 歷史，只適合放少量、不常更換的檔案。
- 頭像存於資料庫（`avatars`，刪除帳號時一併刪除），不需持久磁碟；會員資料的 `avatar` 為 `/api/assets/avatar/<id>?v=<時間戳>`。
- 頭像網址的 `v` 為上傳時間（毫秒），每次上傳網址都會改變：`v` 為目前版本時回 `public, max-age=31536000, immutable`，其他（舊版本或未帶 `v`）為 `public, max-age=3600`。回應帶 `ETag`、`Last-Modified`，條件式請求未變更時回 `304`，不從資料庫讀出圖檔。
- 刪除帳號時同時刪除會員的 `user` 圖卡組。

## 內部 API `/api/internal`

管理用（server-to-server，不開放 CORS），需帶 `X-Internal-Api-Key`（與 `INTERNAL_API_KEY` 相同）；正式環境未設定金鑰時一律回 `503`，本機開發未設定時不檢查。前端專案的契約測試以此建立種子帳號。

- `GET /profiles?email=` 或 `?inviteCode=`：讀取會員資料（含點數、等級）
- `PUT /profiles/:id/membership`（`{ level, levelExpiresAt, levelFallback }`）：變更會員等級
- `POST /profiles/:id/points`（`{ expectedPoints, nextPoints }` → `{ updated }`）：餘額仍為 `expectedPoints` 時才寫入

帶正確金鑰的請求，`X-Client-IP`（限流的來源 IP）與 `X-Frontend-Origin`（OAuth 回呼與信件連結的網域）才會被採信；前端專案轉送請求（舊版 App 與網頁）時以此代入使用者的 IP 與網域。

App 直接呼叫本服務時沒有這兩個 header，正式環境必須設定：

- `SITE_URL`：信件連結指向的網頁前端，例如 `https://tsm-static-2-0.onrender.com`；未設定時連結會指向本服務網域（沒有網頁）
- `CLIENT_IP_HEADER=cf-connecting-ip`：未設定時所有使用者的限流會算在同一個 proxy IP

兩者未設定時啟動 log 會出現警告。
