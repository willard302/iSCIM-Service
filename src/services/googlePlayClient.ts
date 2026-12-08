import { createHash } from "node:crypto";
import jwt from "jsonwebtoken";
import { getGooglePlayCredentials, type GooglePlayCredentials } from "../config/iap.js";
import type { IapStoreTransaction } from "../types/store.js";

const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3";
const SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const ASSERTION_MAX_AGE_SECONDS = 60 * 60;
// access token 到期前提早更新，避免請求途中過期
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

/** `purchases.products.get` 的回應（ProductPurchase），只列出使用的欄位 */
interface ProductPurchase {
  /** 0 已購買、1 已取消、2 待付款 */
  purchaseState?: unknown;
  orderId?: unknown;
  purchaseTimeMillis?: unknown;
  obfuscatedExternalAccountId?: unknown;
  /** 0 測試購買（授權測試人員）；正式購買沒有此欄位 */
  purchaseType?: unknown;
}

let cachedToken: { value: string; expiresAt: number } | null = null;

/** 以 service account 簽發 JWT assertion 換取 OAuth access token，到期前重複使用 */
const getAccessToken = async (credentials: GooglePlayCredentials, now = Date.now()) => {
  if (cachedToken && cachedToken.expiresAt - TOKEN_REFRESH_MARGIN_MS > now) return cachedToken.value;

  const assertion = jwt.sign({ scope: SCOPE }, credentials.privateKey, {
    algorithm: "RS256",
    issuer: credentials.clientEmail,
    audience: TOKEN_ENDPOINT,
    expiresIn: ASSERTION_MAX_AGE_SECONDS,
  });

  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`googlePlayClient.getAccessToken failed: HTTP ${response.status}`);

  const body = await response.json() as { access_token?: unknown; expires_in?: unknown };
  if (typeof body.access_token !== "string") throw new Error("googlePlayClient.getAccessToken failed: access token is missing.");

  const expiresInSeconds = typeof body.expires_in === "number" ? body.expires_in : 3600;
  cachedToken = { value: body.access_token, expiresAt: now + expiresInSeconds * 1000 };
  return cachedToken.value;
};

const PURCHASE_STATUS: Record<number, IapStoreTransaction["status"]> = { 0: "purchased", 1: "revoked", 2: "pending" };

const toTransaction = (productId: string, purchaseToken: string, raw: ProductPurchase): IapStoreTransaction | null => {
  const status = typeof raw.purchaseState === "number" ? PURCHASE_STATUS[raw.purchaseState] : undefined;
  const purchasedAtMs = Number(raw.purchaseTimeMillis);
  if (!status || !Number.isFinite(purchasedAtMs)) return null;

  return {
    store: "play_store",
    // 授權測試人員的購買可能沒有 order ID；purchase token 每筆購買唯一，改以雜湊代替
    transactionId: typeof raw.orderId === "string" && raw.orderId
      ? raw.orderId
      : `token-${createHash("sha256").update(purchaseToken).digest("hex").slice(0, 32)}`,
    productId,
    accountToken: typeof raw.obfuscatedExternalAccountId === "string" ? raw.obfuscatedExternalAccountId.toLowerCase() : null,
    status,
    purchasedAt: new Date(purchasedAtMs).toISOString(),
    sandbox: raw.purchaseType === 0,
  };
};

export const googlePlayClient = {
  /**
   * 以商品 ID 與 purchase token 向 Google Play Developer API 查詢一次性購買。
   * token 無效或不屬於此商品時回 null。確認入帳後由 App 端 consume／acknowledge。
   */
  async findProductPurchase(productId: string, purchaseToken: string): Promise<IapStoreTransaction | null> {
    const credentials = getGooglePlayCredentials();
    const accessToken = await getAccessToken(credentials);
    const url = `${API_BASE}/applications/${encodeURIComponent(credentials.packageName)}`
      + `/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}`;

    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    // 400：token 格式錯誤或與商品不符；404／410：查無或已過期
    if (response.status === 400 || response.status === 404 || response.status === 410) return null;
    if (!response.ok) throw new Error(`googlePlayClient.findProductPurchase failed: HTTP ${response.status}`);

    return toTransaction(productId, purchaseToken, await response.json() as ProductPurchase);
  },
};

/** 測試用：清除快取的 access token */
export const resetGooglePlayTokenCache = () => {
  cachedToken = null;
};
