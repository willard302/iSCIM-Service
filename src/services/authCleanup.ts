import { authSessionModel } from "../models/authSessionModel.js";
import { emailTokenModel } from "../models/emailTokenModel.js";

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/**
 * 刪除過期的登入 session 與 Email 驗證／重設密碼 token。
 * 建立 session 時只會清掉同帳號的過期資料，不再登入的帳號需靠此定期清理
 */
export const cleanupExpiredAuthData = async () => ({
  sessions: await authSessionModel.deleteExpired(),
  emailTokens: await emailTokenModel.deleteExpired(),
});

/** 啟動時執行一次，之後每小時執行；timer 不阻止行程結束 */
export const startAuthCleanup = () => {
  const run = () => cleanupExpiredAuthData().catch((error: unknown) => {
    console.error("[authCleanup] failed:", error);
  });
  void run();
  setInterval(run, CLEANUP_INTERVAL_MS).unref();
};
