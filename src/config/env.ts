import { existsSync } from "node:fs";

// 本機開發讀取專案根目錄的 .env；已存在的環境變數（部署平台設定的值）優先，不會被覆寫。
// 需在其他模組之前載入：server.ts 第一個 import 此檔。
if (existsSync(".env")) process.loadEnvFile(".env");
