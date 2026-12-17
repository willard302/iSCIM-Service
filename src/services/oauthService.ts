import { createHash, randomBytes } from "node:crypto";
import type { CookieOptions } from "express";
import jwt from "jsonwebtoken";
import { getAuthSecret } from "../config/auth.js";
import type { OAuthProvider } from "../models/accountModel.js";
import type { AuthSession, User } from "../types/user.js";
import { getRequestOrigin, isHttps, readCookie, type HttpContext } from "../utils/http.js";
import { HttpError } from "../utils/httpError.js";
import { appleOAuthClient } from "./appleOAuthClient.js";
import { linkOAuthAccount, signInWithOAuth } from "./authService.js";
import { googleOAuthClient } from "./googleOAuthClient.js";

/**
 * Google／Apple 登入與社群帳號綁定。流程不寫入資料庫：`state` 與 verifier 以 `AUTH_SECRET` 簽成 10 分鐘有效的 JWT，
 * 網頁版的 verifier 存在 httpOnly cookie，App 由回應的 `oauthState` 自行保存。
 * 回呼網址取自請求網域（前端專案轉送時為前端網域），需登記於 Google Cloud Console 與 Apple Developer。
 */

export type OAuthSignInPlatform = "web" | "native";
/** 登入完成後的去向：`set-password` 為設定密碼頁 */
export type OAuthSignInIntent = "set-password";

export interface OAuthSignInResponse {
  redirectUrl: string;
  /** 只有 App（native）才有 */
  oauthState?: string;
}

export interface NativeOAuthRequest {
  code: string;
  oauthState: string;
  /** Apple 首次授權時由 deep link 帶回的顯示名稱 */
  name?: string | undefined;
}

const OAUTH_STATE_MAX_AGE_SECONDS = 10 * 60;
const APP_AUTH_CALLBACK_URL = "cc.iscim.app://auth/callback";
const WEB_SIGNIN_SUCCESS_PATH = "/#/dashboard";
const WEB_SIGNIN_FAILURE_PATH = "/#/auth/signin";
const WEB_LINK_SUCCESS_PATH = "/#/dashboard/account-security";
const WEB_LINK_FAILURE_PATH = "/#/dashboard/account-security?link=failed";
const WEB_SET_PASSWORD_PATH = "/#/auth/change-password";
const NAME_MAX_LENGTH = 100;

/** 回呼網址上的 `state`：標示發起平台，nonce 與網頁版 cookie 比對以防 CSRF */
interface StatePayload {
  platform: OAuthSignInPlatform;
  nonce: string;
  /** 綁定流程：回呼導回帳號安全頁，App 的 deep link 帶 `link=1` */
  linking?: boolean;
  /** 登入完成後的去向，App 的 deep link 帶 `intent=<值>` */
  intent?: OAuthSignInIntent;
}

/** 換取授權碼所需的資料 */
interface VerifierPayload {
  nonce: string;
  redirectUri: string;
  /** Google 的 PKCE verifier；Apple 不支援 PKCE，改以 nonce 綁定 */
  codeVerifier?: string;
  /** 綁定流程發起時已登入的帳號；Apple 跨站回呼不會帶 session cookie，兩平台一律以此為準 */
  linkAccountId?: string;
}

/** 回呼帶回的參數：Google 在 query，Apple 以 form_post 放在 body */
export interface OAuthCallbackParams {
  code?: string | undefined;
  state?: string | undefined;
  error?: string | undefined;
  /** Apple 首次授權才有的使用者資料（JSON 字串） */
  user?: string | undefined;
}

interface ProviderFlow {
  label: string;
  callbackPath: string;
  cookieName: string;
  /** Apple 以跨站 POST 回呼，cookie 必須是 SameSite=None（須搭配 Secure）才會被帶上 */
  cookieOptions: (ctx: HttpContext) => CookieOptions;
  /** 三種簽章資料以 audience 區分用途，避免互相冒用 */
  audiences: Record<"state" | OAuthSignInPlatform, string>;
  /** deep link 的 `provider` 參數；Google 為預設，不帶 */
  appProvider?: string;
}

const FLOWS: Record<OAuthProvider, ProviderFlow> = {
  google: {
    label: "Google",
    callbackPath: "/api/auth/callback",
    cookieName: "google-oauth",
    cookieOptions: ctx => ({ httpOnly: true, path: "/api/auth/callback", sameSite: "lax", secure: isHttps(ctx.req) }),
    audiences: { state: "google-oauth-state", web: "google-oauth-web", native: "google-oauth-native" },
  },
  apple: {
    label: "Apple",
    callbackPath: "/api/auth/apple/callback",
    cookieName: "apple-oauth",
    cookieOptions: () => ({ httpOnly: true, path: "/api/auth/apple/callback", sameSite: "none", secure: true }),
    audiences: { state: "apple-oauth-state", web: "apple-oauth-web", native: "apple-oauth-native" },
    appProvider: "apple",
  },
};

const createRandomToken = (bytes: number) => randomBytes(bytes).toString("base64url");

const signPayload = (payload: object, audience: string) => (
  jwt.sign(payload, getAuthSecret(), { audience, expiresIn: OAUTH_STATE_MAX_AGE_SECONDS })
);

const verifyPayload = <T>(token: string | undefined, audience: string): T | null => {
  if (!token) return null;
  try {
    return jwt.verify(token, getAuthSecret(), { audience }) as T;
  } catch {
    return null;
  }
};

const toCodeChallenge = (codeVerifier: string) => createHash("sha256").update(codeVerifier).digest("base64url");

const getWebSignInSuccessPath = (intent: OAuthSignInIntent | undefined) => (
  intent === "set-password" ? WEB_SET_PASSWORD_PATH : WEB_SIGNIN_SUCCESS_PATH
);

/** 驗證取得登入網址 API 的 `platform` 參數；未帶為網頁版 */
export const parseOAuthPlatform = (platform: unknown): OAuthSignInPlatform => {
  if (platform === undefined) return "web";
  if (platform === "native") return platform;
  throw new HttpError(400, "Unsupported sign-in platform.");
};

/** 驗證取得登入網址 API 的 `intent` 參數 */
export const parseOAuthSignInIntent = (intent: unknown): OAuthSignInIntent | undefined => {
  if (intent === undefined || intent === "set-password") return intent;
  throw new HttpError(400, "Unsupported sign-in intent.");
};

export const requireSocialProvider = (provider: string | undefined): OAuthProvider => {
  if (provider === "google" || provider === "apple") return provider;
  throw new HttpError(404, "Unsupported social provider.");
};

const toOptionalName = (name: string | undefined) => name?.trim().slice(0, NAME_MAX_LENGTH) || null;

/**
 * 產生授權頁網址；網頁版把 verifier 寫入 cookie，App 改由回應的 `oauthState` 帶回。
 * 有 `linkAccountId` 時為綁定流程，回呼後綁定到該帳號，不會切換登入身分
 */
export const startOAuth = (
  ctx: HttpContext,
  provider: OAuthProvider,
  platform: OAuthSignInPlatform,
  options: { linkAccountId?: string; intent?: OAuthSignInIntent | undefined } = {},
): OAuthSignInResponse => {
  const flow = FLOWS[provider];
  const nonce = createRandomToken(16);
  const redirectUri = new URL(flow.callbackPath, getRequestOrigin(ctx.req)).toString();
  const state = signPayload(
    { platform, nonce, linking: Boolean(options.linkAccountId), intent: options.intent },
    flow.audiences.state,
  );

  let redirectUrl: string;
  let codeVerifier: string | undefined;
  if (provider === "google") {
    codeVerifier = createRandomToken(32);
    redirectUrl = googleOAuthClient.buildAuthorizationUrl({ redirectUri, state, codeChallenge: toCodeChallenge(codeVerifier) });
  } else {
    redirectUrl = appleOAuthClient.buildAuthorizationUrl({ redirectUri, state, nonce });
  }

  const verifier = signPayload(
    { nonce, redirectUri, codeVerifier, linkAccountId: options.linkAccountId },
    flow.audiences[platform],
  );
  if (platform === "native") return { redirectUrl, oauthState: verifier };

  ctx.res.cookie(flow.cookieName, verifier, { ...flow.cookieOptions(ctx), maxAge: OAUTH_STATE_MAX_AGE_SECONDS * 1000 });
  return { redirectUrl };
};

interface ExchangedIdentity {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  appleRefreshToken: string | null;
}

/** 以授權碼換取身分；授權碼無效、已使用或 nonce 不符時回傳 null */
const exchangeCode = async (provider: OAuthProvider, code: string, verifier: VerifierPayload): Promise<ExchangedIdentity | null> => {
  if (provider === "google") {
    if (!verifier.codeVerifier) return null;
    const identity = await googleOAuthClient.exchangeCode({ code, codeVerifier: verifier.codeVerifier, redirectUri: verifier.redirectUri });
    return identity && { ...identity, appleRefreshToken: null };
  }

  const identity = await appleOAuthClient.exchangeCode({ code, redirectUri: verifier.redirectUri, nonce: verifier.nonce });
  return identity && { ...identity, name: null, appleRefreshToken: identity.refreshToken };
};

/** App 的回呼只轉交授權碼（與 Apple 首次授權的名稱），換取 session 由 App 帶著 `oauthState` 完成 */
const buildAppCallbackUrl = (provider: OAuthProvider, params: OAuthCallbackParams, state: StatePayload) => {
  const url = new URL(APP_AUTH_CALLBACK_URL);
  const { appProvider } = FLOWS[provider];
  if (appProvider) url.searchParams.set("provider", appProvider);
  if (state.linking) url.searchParams.set("link", "1");
  if (state.intent) url.searchParams.set("intent", state.intent);

  if (!params.code) {
    url.searchParams.set("error", params.error || "access_denied");
    return url.toString();
  }

  url.searchParams.set("code", params.code);
  const name = provider === "apple" ? appleOAuthClient.parseUserName(params.user) : null;
  if (name) url.searchParams.set("name", name);
  return url.toString();
};

/**
 * 處理回呼並回傳導向網址：App 轉回 deep link，網頁版完成登入回到 dashboard（或設定密碼頁），
 * 完成綁定回到帳號安全頁；使用者端錯誤（Email 未驗證、已綁定其他帳號等）回到發起的頁面
 */
export const completeOAuthCallback = async (
  ctx: HttpContext,
  provider: OAuthProvider,
  params: OAuthCallbackParams,
): Promise<string> => {
  const flow = FLOWS[provider];
  const state = verifyPayload<StatePayload>(params.state, flow.audiences.state);
  if (state?.platform === "native") return buildAppCallbackUrl(provider, params, state);

  const verifier = verifyPayload<VerifierPayload>(readCookie(ctx.req, flow.cookieName), flow.audiences.web);
  ctx.res.clearCookie(flow.cookieName, flow.cookieOptions(ctx));

  const failurePath = state?.linking ? WEB_LINK_FAILURE_PATH : WEB_SIGNIN_FAILURE_PATH;
  if (!state || !verifier || verifier.nonce !== state.nonce || !params.code) return failurePath;

  const identity = await exchangeCode(provider, params.code, verifier).catch((error: unknown) => {
    // 瀏覽器正在等待導向：對方逾時沒有回應時回到發起的頁面，而不是顯示錯誤 JSON
    if (!(error instanceof HttpError) || error.statusCode !== 504) throw error;
    console.error(`[completeOAuthCallback] ${flow.label} token endpoint timed out.`);
    return null;
  });
  if (!identity) return failurePath;

  try {
    if (verifier.linkAccountId) {
      await linkOAuthAccount(verifier.linkAccountId, provider, identity, identity.appleRefreshToken);
      return WEB_LINK_SUCCESS_PATH;
    }

    const name = provider === "apple" ? appleOAuthClient.parseUserName(params.user) : identity.name;
    await signInWithOAuth(ctx, provider, { ...identity, name }, identity.appleRefreshToken);
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) return failurePath;
    throw error;
  }

  return getWebSignInSuccessPath(state.intent);
};

/** 登入與綁定的 `oauthState` 不可互換：`linkAccountId` 必須與簽發時相同（登入為 undefined） */
const exchangeNativeCode = async (provider: OAuthProvider, request: NativeOAuthRequest, linkAccountId?: string) => {
  const { label, audiences } = FLOWS[provider];
  const verifier = verifyPayload<VerifierPayload>(request.oauthState, audiences.native);
  if (!verifier || verifier.linkAccountId !== linkAccountId) {
    throw new HttpError(401, `${label} sign-in has expired. Please try again.`);
  }

  const identity = await exchangeCode(provider, request.code, verifier);
  if (!identity) throw new HttpError(401, `${label} authorization code is invalid or expired.`);
  return identity;
};

/** App 收到 deep link 後，以授權碼與 `oauthState` 換取 token；呼叫端需為 token 模式 */
export const signInWithNativeOAuth = async (
  ctx: HttpContext,
  provider: OAuthProvider,
  request: NativeOAuthRequest,
): Promise<{ user: User; session: AuthSession }> => {
  const identity = await exchangeNativeCode(provider, request);
  const name = provider === "apple" ? toOptionalName(request.name) : identity.name;
  const { user, session } = await signInWithOAuth(ctx, provider, { ...identity, name }, identity.appleRefreshToken);
  if (!session) throw new Error("signInWithNativeOAuth failed: token mode is required.");
  return { user, session };
};

/** App 收到帶 `link=1` 的 deep link 後，把授權的社群帳號綁定到登入中的帳號 */
export const completeNativeSocialLink = async (provider: OAuthProvider, accountId: string, request: NativeOAuthRequest) => {
  const identity = await exchangeNativeCode(provider, request, accountId);
  await linkOAuthAccount(accountId, provider, identity, identity.appleRefreshToken);
};
