import { HttpError } from "../utils/httpError.js";

/**
 * 環境變數的私鑰（Apple .p8 等 PKCS#8 PEM）可能是多行、以 `\n` 表示換行，或貼入時換行遺失成單行；
 * 一律還原為 Node 可解析的 PEM。
 */
export const normalizePrivateKey = (privateKey: string) => {
  const body = privateKey.match(/-----BEGIN PRIVATE KEY-----(.+)-----END PRIVATE KEY-----/s)?.[1];
  if (!body) return privateKey;

  const lines = body.replace(/\\n|\s/g, "").match(/.{1,64}/g) ?? [];
  return ["-----BEGIN PRIVATE KEY-----", ...lines, "-----END PRIVATE KEY-----", ""].join("\n");
};

/** Google OAuth 用戶端（網頁應用程式類型）；未設定時 Google 登入回 501 */
export const getGoogleCredentials = () => {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) throw new HttpError(501, "Google sign-in is not configured.");
  return { clientId, clientSecret };
};

/** Sign in with Apple（Services ID、Team ID、Key ID 與 .p8 私鑰）；任一未設定時 Apple 登入回 501 */
export const getAppleCredentials = () => {
  const clientId = process.env.APPLE_CLIENT_ID?.trim();
  const teamId = process.env.APPLE_TEAM_ID?.trim();
  const keyId = process.env.APPLE_KEY_ID?.trim();
  const privateKey = process.env.APPLE_PRIVATE_KEY;
  if (!clientId || !teamId || !keyId || !privateKey) throw new HttpError(501, "Apple sign-in is not configured.");
  return { clientId, teamId, keyId, privateKey: normalizePrivateKey(privateKey) };
};

export type AppleCredentials = ReturnType<typeof getAppleCredentials>;
