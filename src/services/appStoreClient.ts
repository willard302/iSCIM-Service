import jwt from "jsonwebtoken";
import { getAppStoreCredentials, type AppStoreCredentials } from "../config/iap.js";
import type { IapStoreTransaction } from "../types/store.js";

// App Store Server API：正式與沙盒環境分開，沙盒交易在正式環境查詢會回 404
const PRODUCTION_API = "https://api.storekit.itunes.apple.com";
const SANDBOX_API = "https://api.storekit-sandbox.itunes.apple.com";
const API_AUDIENCE = "appstoreconnect-v1";
const TOKEN_MAX_AGE_SECONDS = 5 * 60;
const REQUEST_TIMEOUT_MS = 10_000;

// 404：此環境查無交易；400：交易 ID 格式不正確
const NOT_FOUND_STATUSES = [400, 404];
// App 尚未在 App Store 上架時，正式環境以同一把金鑰查詢會回 401（沙盒正常），視同正式環境查無、改查沙盒
const PRODUCTION_NOT_FOUND_STATUSES = [...NOT_FOUND_STATUSES, 401];

/** signedTransactionInfo（JWS）的 payload，只列出使用的欄位 */
interface JwsTransactionPayload {
  transactionId?: unknown;
  bundleId?: unknown;
  productId?: unknown;
  appAccountToken?: unknown;
  purchaseDate?: unknown;
  revocationDate?: unknown;
  environment?: unknown;
}

/** App Store Server API 的認證是以 In-App Purchase 私鑰（.p8）簽發的短效 ES256 JWT */
const createApiToken = (credentials: AppStoreCredentials) => jwt.sign({ bid: credentials.bundleId }, credentials.privateKey, {
  algorithm: "ES256",
  keyid: credentials.keyId,
  issuer: credentials.issuerId,
  audience: API_AUDIENCE,
  expiresIn: TOKEN_MAX_AGE_SECONDS,
});

/** 查詢單一環境；查無交易回 null */
const fetchSignedTransaction = async (baseUrl: string, transactionId: string, token: string, notFoundStatuses: number[]) => {
  const response = await fetch(`${baseUrl}/inApps/v1/transactions/${encodeURIComponent(transactionId)}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (notFoundStatuses.includes(response.status)) return null;
  if (!response.ok) throw new Error(`appStoreClient.findTransaction failed: HTTP ${response.status}`);

  const body = await response.json() as { signedTransactionInfo?: unknown };
  return typeof body.signedTransactionInfo === "string" ? body.signedTransactionInfo : null;
};

/**
 * 回應直接以 HTTPS 取自 Apple 並以本服務的金鑰認證，因此只解析 JWS payload、不另行驗證簽章。
 * 改為接收 App 送來的 JWS 或 App Store Server Notifications 時，必須以 Apple Root CA 驗證憑證鏈。
 */
const decodeJwsPayload = (jws: string): JwsTransactionPayload | null => {
  const payload = jws.split(".")[1];
  if (!payload) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as JwsTransactionPayload;
  } catch {
    return null;
  }
};

const toTransaction = (payload: JwsTransactionPayload, bundleId: string): IapStoreTransaction | null => {
  const purchasedAt = typeof payload.purchaseDate === "number" ? new Date(payload.purchaseDate).toISOString() : null;
  if (typeof payload.transactionId !== "string" || typeof payload.productId !== "string" || payload.bundleId !== bundleId || !purchasedAt) {
    return null;
  }

  return {
    store: "app_store",
    transactionId: payload.transactionId,
    productId: payload.productId,
    accountToken: typeof payload.appAccountToken === "string" ? payload.appAccountToken.toLowerCase() : null,
    status: payload.revocationDate ? "revoked" : "purchased",
    purchasedAt,
    sandbox: payload.environment !== "Production",
  };
};

export const appStoreClient = {
  /**
   * 以 transaction ID 向 App Store Server API 查詢交易。先查正式環境，查無時改查沙盒：
   * Apple 審核以沙盒帳號在正式版 App 購買。查無或不屬於本 App 時回 null。
   */
  async findTransaction(transactionId: string): Promise<IapStoreTransaction | null> {
    const credentials = getAppStoreCredentials();
    const token = createApiToken(credentials);

    const signed = await fetchSignedTransaction(PRODUCTION_API, transactionId, token, PRODUCTION_NOT_FOUND_STATUSES)
      ?? await fetchSignedTransaction(SANDBOX_API, transactionId, token, NOT_FOUND_STATUSES);
    if (!signed) return null;

    const payload = decodeJwsPayload(signed);
    return payload ? toTransaction(payload, credentials.bundleId) : null;
  },
};
