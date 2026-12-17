import "./config/env.js";
import app from "./app.js";
import { getAuthSecret, getClientIpHeader, getSiteUrl } from "./config/auth.js";
import { getChartKeySecret } from "./config/numberCharts.js";
import { closeDb, getDb } from "./database/db.js";
import { startAuthCleanup } from "./services/authCleanup.js";
import { startNumberChartCleanup } from "./services/numberChartCleanup.js";

const isProduction = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT ?? 3000);

// 正式環境缺少金鑰或連不上資料庫時於啟動時失敗，不要等到第一次請求
getChartKeySecret();
getAuthSecret();
await getDb();
startNumberChartCleanup();
startAuthCleanup();

// App 直接呼叫本服務：未設定時信件連結會指向本服務網域、所有使用者的限流會算在同一個 proxy IP
if (isProduction && !getSiteUrl()) console.warn("⚠️ SITE_URL is not configured; email links will point to this service's domain.");
if (isProduction && !getClientIpHeader()) console.warn("⚠️ CLIENT_IP_HEADER is not configured; rate limits will use the proxy's IP.");

const server = app.listen(port, "0.0.0.0", () => console.log(
  isProduction ? `✅ Server running on port ${port}` : `🧪 Dev server running at http://localhost:${port}`
));

/** 部署平台重啟時送出 SIGTERM 後通常等約 30 秒才強制結束，須在此之前收尾 */
const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;

/**
 * 優雅關閉：停止接受新連線、等進行中的請求完成，再關閉資料庫連線池。
 * 逾時仍未完成時強制結束，避免卡住部署
 */
const shutdown = (signal: NodeJS.Signals) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received; shutting down…`);

  setTimeout(() => {
    console.error("[server] Shutdown timed out; forcing exit.");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();

  server.close(async (error) => {
    if (error) console.error("[server] Failed to close HTTP server:", error);
    try {
      await closeDb();
    } catch (dbError) {
      console.error("[server] Failed to close database:", dbError);
    }
    process.exit(error ? 1 : 0);
  });
  // 閒置的 keep-alive 連線不會自行結束，關閉它們讓 server.close 能完成
  server.closeIdleConnections();
};

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
