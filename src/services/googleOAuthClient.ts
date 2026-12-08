import { getGoogleCredentials } from "../config/oauth.js";

const AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const SCOPES = "openid email profile";

/** Google 驗證後的使用者身分；Google 的 token 與 ID token 形狀不離開本檔 */
export interface GoogleIdentity {
  /** Google 帳號的永久 ID */
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

interface GoogleIdTokenPayload {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  name?: unknown;
}

const decodeIdTokenPayload = (idToken: string): GoogleIdTokenPayload => {
  const payload = idToken.split(".")[1];
  if (!payload) throw new Error("googleOAuthClient.exchangeCode failed: malformed ID token.");

  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch (error) {
    throw new Error("googleOAuthClient.exchangeCode failed: malformed ID token.", { cause: error });
  }
};

/**
 * ID token 直接由 Google token endpoint 經 TLS 取得，依 OpenID Connect 規範可省略簽章驗證，
 * 只需確認發行者、對象與效期。
 */
const toIdentity = (payload: GoogleIdTokenPayload, clientId: string): GoogleIdentity => {
  const isValid = typeof payload.iss === "string" && GOOGLE_ISSUERS.has(payload.iss)
    && payload.aud === clientId
    && typeof payload.exp === "number" && payload.exp * 1000 > Date.now()
    && typeof payload.sub === "string" && payload.sub.length > 0
    && typeof payload.email === "string" && payload.email.length > 0;

  if (!isValid) throw new Error("googleOAuthClient.exchangeCode failed: invalid ID token claims.");

  return {
    subject: payload.sub as string,
    email: payload.email as string,
    emailVerified: payload.email_verified === true,
    name: typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : null,
  };
};

export const googleOAuthClient = {
  buildAuthorizationUrl(request: { redirectUri: string; state: string; codeChallenge: string }): string {
    const { clientId } = getGoogleCredentials();
    const url = new URL(AUTHORIZATION_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: request.redirectUri,
      response_type: "code",
      scope: SCOPES,
      state: request.state,
      code_challenge: request.codeChallenge,
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return url.toString();
  },

  /** 以授權碼換取使用者身分；授權碼無效或已使用時回傳 null */
  async exchangeCode(request: { code: string; codeVerifier: string; redirectUri: string }): Promise<GoogleIdentity | null> {
    const { clientId, clientSecret } = getGoogleCredentials();
    const response = await fetch(TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code: request.code,
        code_verifier: request.codeVerifier,
        redirect_uri: request.redirectUri,
        grant_type: "authorization_code",
      }),
    });

    // Google 對無效、過期或重複使用的授權碼回 400 invalid_grant
    if (response.status === 400) return null;
    if (!response.ok) throw new Error(`googleOAuthClient.exchangeCode failed: token endpoint returned ${response.status}.`);

    const { id_token: idToken } = await response.json() as { id_token?: unknown };
    if (typeof idToken !== "string") throw new Error("googleOAuthClient.exchangeCode failed: missing ID token.");

    return toIdentity(decodeIdTokenPayload(idToken), clientId);
  },
};
