import type { NextFunction, Request, Response } from "express";
import { isHttps } from "../utils/http.js";

/**
 * 本服務只回應 JSON、圖片與音樂（OAuth 為轉址），不提供網頁，因此採用最嚴格的設定：
 * - CSP `default-src 'none'; sandbox`：直接開啟回應時不執行任何腳本（例如會員上傳的 SVG 頭像內嵌的 script）
 * - `frame-ancestors 'none'`／`X-Frame-Options`：不可被其他網頁嵌入
 * - `nosniff`：瀏覽器不得猜測內容類型，只依 Content-Type 處理
 * - `Cross-Origin-Resource-Policy: cross-origin`：App 與前端網頁在其他網域，需能載入圖片與音樂
 * - HSTS：只在 HTTPS 請求加上，本機 HTTP 開發不受影響
 * 未使用 helmet：其預設的 `Cross-Origin-Resource-Policy: same-origin` 會讓 App 無法載入圖片。
 */
export const securityHeaders = (req: Request, res: Response, next: NextFunction) => {
  res.set({
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "cross-origin",
  });
  if (isHttps(req)) res.set("Strict-Transport-Security", "max-age=31536000");
  next();
};
