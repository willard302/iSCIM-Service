import "./config/env.js";
import app from "./app.js";
import { getAuthSecret, getClientIpHeader, getSiteUrl } from "./config/auth.js";
import { getChartKeySecret } from "./config/numberCharts.js";
import { getDb } from "./database/db.js";
import { startNumberChartCleanup } from "./services/numberChartCleanup.js";

const isProduction = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT ?? 3000);

// 正式環境缺少金鑰或連不上資料庫時於啟動時失敗，不要等到第一次請求
getChartKeySecret();
getAuthSecret();
await getDb();
startNumberChartCleanup();

// App 直接呼叫本服務：未設定時信件連結會指向本服務網域、所有使用者的限流會算在同一個 proxy IP
if (isProduction && !getSiteUrl()) console.warn("⚠️ SITE_URL is not configured; email links will point to this service's domain.");
if (isProduction && !getClientIpHeader()) console.warn("⚠️ CLIENT_IP_HEADER is not configured; rate limits will use the proxy's IP.");

app.listen(port, "0.0.0.0", () => console.log(
  isProduction ? `✅ Server running on port ${port}` : `🧪 Dev server running at http://localhost:${port}`
));
