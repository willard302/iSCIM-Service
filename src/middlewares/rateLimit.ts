import type { NextFunction, Request, Response } from "express";
import { getClientIpHeader } from "../config/auth.js";
import { HttpError } from "../utils/httpError.js";
import { isInternalRequest } from "./internalKey.js";

const MINUTE = 60 * 1000;

/** 公開的認證端點會執行 bcrypt、建立帳號或寄信，限制同一 IP 的請求次數（契約 1.3）；試算端點同樣限流 */
const RATE_LIMITS: Record<string, { limit: number; windowMs: number }> = {
  "/api/auth/signin": { limit: 10, windowMs: 5 * MINUTE },
  "/api/auth/token": { limit: 10, windowMs: 5 * MINUTE },
  "/api/auth/signup": { limit: 5, windowMs: 15 * MINUTE },
  "/api/auth/token/refresh": { limit: 30, windowMs: 5 * MINUTE },
  // 會寄信的端點另有每個帳號 60 秒的冷卻，這裡限制同一 IP 對多個信箱大量寄信
  "/api/auth/confirmation/resend": { limit: 5, windowMs: 15 * MINUTE },
  "/api/auth/confirmation/verify": { limit: 20, windowMs: 5 * MINUTE },
  "/api/auth/password/forgot": { limit: 5, windowMs: 15 * MINUTE },
  "/api/auth/password/reset": { limit: 10, windowMs: 5 * MINUTE },
  "/api/auth/google": { limit: 20, windowMs: 5 * MINUTE },
  "/api/auth/token/google": { limit: 10, windowMs: 5 * MINUTE },
  "/api/auth/apple": { limit: 20, windowMs: 5 * MINUTE },
  "/api/auth/token/apple": { limit: 10, windowMs: 5 * MINUTE },
  "/api/user/social-links/google": { limit: 20, windowMs: 5 * MINUTE },
  "/api/user/social-links/google/complete": { limit: 10, windowMs: 5 * MINUTE },
  "/api/user/social-links/apple": { limit: 20, windowMs: 5 * MINUTE },
  "/api/user/social-links/apple/complete": { limit: 10, windowMs: 5 * MINUTE },
  // 試算會產生圖卡，限制同一 IP 的請求次數避免被濫用
  "/api/numbers/calculate": { limit: 30, windowMs: 5 * MINUTE },
  "/api/numbers/advanced-cards/calculate": { limit: 30, windowMs: 5 * MINUTE },
};

interface RateLimitWindow {
  count: number;
  resetAt: number;
}

// 計數只存在本行程記憶體：部署在單一 instance 時有效，重啟後歸零
const windows = new Map<string, RateLimitWindow>();

const removeExpiredWindows = (now: number) => {
  for (const [id, window] of windows) {
    if (window.resetAt <= now) windows.delete(id);
  }
};

/**
 * 前端專案 server 轉送的請求（帶內部金鑰）以其轉送的使用者 IP（`X-Client-IP`）計算，否則所有使用者都會被算成
 * 前端專案 server 的 IP；其他請求只讀取 `CLIENT_IP_HEADER` 指定、由前方 proxy 覆寫的 header
 */
const getClientIp = (req: Request) => {
  const forwardedIp = isInternalRequest(req) ? req.get("x-client-ip")?.trim() : "";
  if (forwardedIp) return forwardedIp;

  const header = getClientIpHeader();
  const headerValue = header ? req.get(header)?.split(",")[0]?.trim() : "";
  return headerValue || req.socket.remoteAddress || "unknown";
};

/** 以來源 IP 做固定時間窗的次數限制，超過時回傳 429 與 Retry-After */
export const authRateLimit = (req: Request, res: Response, next: NextFunction) => {
  if (req.method !== "POST") return next();

  const path = req.path.replace(/\/+$/, "");
  const rule = RATE_LIMITS[path];
  if (!rule) return next();

  const now = Date.now();
  const id = `${path}:${getClientIp(req)}`;
  if (windows.size > 10_000) removeExpiredWindows(now);

  let window = windows.get(id);
  if (!window || window.resetAt <= now) {
    window = { count: 0, resetAt: now + rule.windowMs };
    windows.set(id, window);
  }

  window.count += 1;
  if (window.count > rule.limit) {
    res.setHeader("Retry-After", String(Math.ceil((window.resetAt - now) / 1000)));
    return next(new HttpError(429, "Too many requests. Please try again later."));
  }
  next();
};

export const resetRateLimits = () => windows.clear();
