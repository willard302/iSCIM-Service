import jwt from "jsonwebtoken";
import { getAppleCredentials, type AppleCredentials } from "../config/oauth.js";

const AUTHORIZATION_ENDPOINT = "https://appleid.apple.com/auth/authorize";
const TOKEN_ENDPOINT = "https://appleid.apple.com/auth/token";
const REVOKE_ENDPOINT = "https://appleid.apple.com/auth/revoke";
const APPLE_ISSUER = "https://appleid.apple.com";
const SCOPES = "name email";
const CLIENT_SECRET_MAX_AGE_SECONDS = 5 * 60;

/** Apple 驗證後的使用者身分；Apple 的 token 與 ID token 形狀不離開本檔 */
export interface AppleIdentity {
  /** Apple 帳號的永久 ID */
  subject: string;
  /** 使用者選擇隱藏 Email 時為 `@privaterelay.appleid.com` 轉寄地址 */
  email: string;
  emailVerified: boolean;
  /** 刪除帳號時用來撤銷授權 */
  refreshToken: string | null;
}

interface AppleIdTokenPayload {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  sub?: unknown;
  nonce?: unknown;
  email?: unknown;
  /** Apple 可能回傳布林值或字串 `"true"` */
  email_verified?: unknown;
}

/** 首次授權時 Apple 隨回呼送出的 `user` 欄位（JSON 字串），之後的登入不再提供 */
interface AppleUserPayload {
  name?: { firstName?: unknown; lastName?: unknown };
}

/** Apple 的 client secret 是以 Sign in with Apple 私鑰（.p8）簽發的短效 ES256 JWT */
const createClientSecret = (credentials: AppleCredentials) => jwt.sign({}, credentials.privateKey, {
  algorithm: "ES256",
  keyid: credentials.keyId,
  issuer: credentials.teamId,
  audience: APPLE_ISSUER,
  subject: credentials.clientId,
  expiresIn: CLIENT_SECRET_MAX_AGE_SECONDS,
});

const decodeIdTokenPayload = (idToken: string): AppleIdTokenPayload => {
  const payload = idToken.split(".")[1];
  if (!payload) throw new Error("appleOAuthClient.exchangeCode failed: malformed ID token.");

  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch (error) {
    throw new Error("appleOAuthClient.exchangeCode failed: malformed ID token.", { cause: error });
  }
};

/**
 * ID token 直接由 Apple token endpoint 經 TLS 取得，依 OpenID Connect 規範可省略簽章驗證，
 * 只需確認發行者、對象與效期。
 */
const toIdentity = (payload: AppleIdTokenPayload, clientId: string, refreshToken: string | null): AppleIdentity => {
  const isValid = payload.iss === APPLE_ISSUER
    && payload.aud === clientId
    && typeof payload.exp === "number" && payload.exp * 1000 > Date.now()
    && typeof payload.sub === "string" && payload.sub.length > 0
    && typeof payload.email === "string" && payload.email.length > 0;

  if (!isValid) throw new Error("appleOAuthClient.exchangeCode failed: invalid ID token claims.");

  return {
    subject: payload.sub as string,
    email: payload.email as string,
    emailVerified: payload.email_verified === true || payload.email_verified === "true",
    refreshToken,
  };
};

const toNamePart = (value: unknown) => typeof value === "string" ? value.trim() : "";

const CJK_PATTERN = /[぀-ヿ㐀-鿿가-힯]/;

/** 中日韓姓名為「姓在前、不加空格」，其他語系為「名 姓」 */
const formatFullName = (firstName: string, lastName: string) => {
  if (CJK_PATTERN.test(firstName + lastName)) return lastName + firstName;
  return [firstName, lastName].filter(Boolean).join(" ");
};

export const appleOAuthClient = {
  buildAuthorizationUrl(request: { redirectUri: string; state: string; nonce: string }): string {
    const { clientId } = getAppleCredentials();
    const url = new URL(AUTHORIZATION_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: request.redirectUri,
      response_type: "code",
      // 要求 name 或 email 時，Apple 規定回呼必須以 form_post 送出
      response_mode: "form_post",
      scope: SCOPES,
      state: request.state,
      nonce: request.nonce,
    }).toString();
    return url.toString();
  },

  /** 以授權碼換取使用者身分；授權碼無效、已使用，或 nonce 不符時回傳 null */
  async exchangeCode(request: { code: string; redirectUri: string; nonce: string }): Promise<AppleIdentity | null> {
    const credentials = getAppleCredentials();
    const response = await fetch(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: createClientSecret(credentials),
        code: request.code,
        redirect_uri: request.redirectUri,
        grant_type: "authorization_code",
      }),
    });

    // Apple 對無效、過期或重複使用的授權碼回 400 invalid_grant
    if (response.status === 400) return null;
    if (!response.ok) throw new Error(`appleOAuthClient.exchangeCode failed: token endpoint returned ${response.status}.`);

    const { id_token: idToken, refresh_token: refreshToken } = await response.json() as { id_token?: unknown; refresh_token?: unknown };
    if (typeof idToken !== "string") throw new Error("appleOAuthClient.exchangeCode failed: missing ID token.");

    // Apple 不支援 PKCE，改以 nonce 確認授權碼屬於本次發起的登入
    const payload = decodeIdTokenPayload(idToken);
    if (payload.nonce !== request.nonce) return null;

    return toIdentity(payload, credentials.clientId, typeof refreshToken === "string" ? refreshToken : null);
  },

  /** 解析回呼的 `user` 欄位取得顯示名稱；沒有或格式不符時回傳 null */
  parseUserName(rawUser: string | undefined): string | null {
    if (!rawUser) return null;

    try {
      const { name } = JSON.parse(rawUser) as AppleUserPayload;
      return formatFullName(toNamePart(name?.firstName), toNamePart(name?.lastName)) || null;
    } catch {
      return null;
    }
  },

  /** 撤銷使用者對本 App 的 Apple 授權（App Store 審查準則 5.1.1(v)：刪除帳號時必須撤銷） */
  async revokeRefreshToken(refreshToken: string): Promise<void> {
    const credentials = getAppleCredentials();
    const response = await fetch(REVOKE_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: createClientSecret(credentials),
        token: refreshToken,
        token_type_hint: "refresh_token",
      }),
    });

    if (!response.ok) throw new Error(`appleOAuthClient.revokeRefreshToken failed: revoke endpoint returned ${response.status}.`);
  },
};
