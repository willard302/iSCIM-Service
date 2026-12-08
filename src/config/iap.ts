import { HttpError } from "../utils/httpError.js";
import { normalizePrivateKey } from "./oauth.js";

/** App 的 bundle ID／套件名稱（與前端專案相同的預設值） */
const DEFAULT_APP_ID = "cc.iscim.app";

/** App Store Server API（In-App Purchase 金鑰 .p8）；任一未設定時 App Store 購買入帳回 501 */
export const getAppStoreCredentials = () => {
  const issuerId = process.env.APP_STORE_ISSUER_ID?.trim();
  const keyId = process.env.APP_STORE_KEY_ID?.trim();
  const privateKey = process.env.APP_STORE_PRIVATE_KEY;
  const bundleId = process.env.APP_STORE_BUNDLE_ID?.trim() || DEFAULT_APP_ID;
  if (!issuerId || !keyId || !privateKey) {
    throw new HttpError(501, "App Store purchase verification is not configured.");
  }
  return { issuerId, keyId, privateKey: normalizePrivateKey(privateKey), bundleId };
};

export type AppStoreCredentials = ReturnType<typeof getAppStoreCredentials>;

/** Google Play Developer API（service account JSON 金鑰）；未設定時 Google Play 購買入帳回 501 */
export const getGooglePlayCredentials = () => {
  const serviceAccount = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT?.trim();
  const packageName = process.env.GOOGLE_PLAY_PACKAGE_NAME?.trim() || DEFAULT_APP_ID;
  if (!serviceAccount) {
    throw new HttpError(501, "Google Play purchase verification is not configured.");
  }

  let key: { client_email?: unknown; private_key?: unknown };
  try {
    key = JSON.parse(serviceAccount);
  } catch {
    throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT must be the service account JSON key.");
  }
  if (typeof key.client_email !== "string" || typeof key.private_key !== "string") {
    throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT is missing client_email or private_key.");
  }
  return { clientEmail: key.client_email, privateKey: key.private_key, packageName };
};

export type GooglePlayCredentials = ReturnType<typeof getGooglePlayCredentials>;
