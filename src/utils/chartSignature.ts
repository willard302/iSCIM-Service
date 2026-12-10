import { createHmac, timingSafeEqual } from "node:crypto";
import { getAuthSecret } from "../config/auth.js";

/**
 * 付費分析圖的簽章網址：卡片 API 只發給已解鎖的登入者，圖表 API 驗證簽章後才回傳圖片。
 * App 以 CSS background-image 載圖、帶不了 Authorization header，因此改以網址上的簽章授權。
 * 到期時間取整到 10 分鐘的區間，同一區間內網址不變，瀏覽器快取才有效；有效期為 10～20 分鐘。
 */
const WINDOW_SECONDS = 10 * 60;

const sign = (path: string, exp: number) =>
  createHmac("sha256", getAuthSecret()).update(`chart:${path}:${exp}`).digest("base64url");

export const signChartPath = (path: string, nowMs = Date.now()): string => {
  const exp = (Math.floor(nowMs / 1000 / WINDOW_SECONDS) + 2) * WINDOW_SECONDS;
  return `${path}?exp=${exp}&sig=${sign(path, exp)}`;
};

/** 回傳簽章剩餘秒數；簽章無效或過期時回 0 */
export const verifyChartSignature = (path: string, exp: unknown, sig: unknown, nowMs = Date.now()): number => {
  if (typeof exp !== "string" || typeof sig !== "string" || !/^\d+$/.test(exp)) return 0;

  const remaining = Number(exp) - Math.floor(nowMs / 1000);
  if (remaining <= 0) return 0;

  const expected = Buffer.from(sign(path, Number(exp)));
  const actual = Buffer.from(sig);
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? remaining : 0;
};
