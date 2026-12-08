import "./config/env.js";
import app from "./app.js";
import { getAuthSecret } from "./config/auth.js";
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

app.listen(port, "0.0.0.0", () => console.log(
  isProduction ? `✅ Server running on port ${port}` : `🧪 Dev server running at http://localhost:${port}`
));
