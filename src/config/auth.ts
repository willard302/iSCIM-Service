const DEV_AUTH_SECRET = "iscim-dev-only-auth-secret";

/**
 * 簽發 access token 與 Email 確認憑證的密鑰。更換後所有已登入的裝置都會失效。
 * 正式環境未設定時拒絕啟動；本機開發使用固定的開發用密鑰。
 */
export const getAuthSecret = (): string => {
  const secret = process.env.AUTH_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("AUTH_SECRET is not configured");
  }
  return DEV_AUTH_SECRET;
};

/** 信件連結指向的網頁前端網址；未設定時使用本次請求的網域 */
export const getSiteUrl = () => (process.env.SITE_URL ?? "").trim().replace(/\/+$/, "");

/**
 * 限流用的來源 IP header。X-Forwarded-For 可由用戶端偽造，正式環境只能設定由前方 proxy 覆寫的 header
 * （Render 前方的 Cloudflare 為 `cf-connecting-ip`）；未設定時使用連線的 socket 位址
 */
export const getClientIpHeader = () => (process.env.CLIENT_IP_HEADER ?? "").trim().toLowerCase();
