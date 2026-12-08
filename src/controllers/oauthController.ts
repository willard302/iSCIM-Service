import type { Request, Response } from "express";
import type { OAuthProvider } from "../models/accountModel.js";
import { requireAuthenticatedAccount } from "../services/authService.js";
import {
  completeNativeSocialLink,
  completeOAuthCallback,
  parseOAuthPlatform,
  parseOAuthSignInIntent,
  requireSocialProvider,
  signInWithNativeOAuth,
  startOAuth,
  type NativeOAuthRequest,
} from "../services/oauthService.js";
import { HttpError } from "../utils/httpError.js";
import { readString } from "../utils/validation.js";

const readNativeRequest = (body: unknown): NativeOAuthRequest => {
  const code = readString(body, "code");
  const oauthState = readString(body, "oauthState");
  if (!code || !oauthState) throw new HttpError(400, "Authorization code and OAuth state are required.");
  return { code, oauthState, name: readString(body, "name") };
};

const readOptional = (source: unknown, key: string) => readString(source, key) || undefined;

/** `POST /api/auth/google`、`POST /api/auth/apple`：取得授權頁網址；App 帶 `platform: 'native'` */
export const startSignIn = (provider: OAuthProvider) => (req: Request, res: Response) => {
  const platform = parseOAuthPlatform(req.body?.platform);
  res.json(startOAuth({ req, res }, provider, platform, { intent: parseOAuthSignInIntent(req.body?.intent) }));
};

/** Google 回呼（GET，query）：App 轉回 deep link，網頁版完成登入後導向 dashboard */
export const googleCallback = async (req: Request, res: Response) => {
  const location = await completeOAuthCallback({ req, res }, "google", {
    code: readOptional(req.query, "code"),
    state: readOptional(req.query, "state"),
    error: readOptional(req.query, "error"),
  });
  res.redirect(302, location);
};

/** Apple 回呼（form_post）：以 303 讓瀏覽器改用 GET 前往導向位置 */
export const appleCallback = async (req: Request, res: Response) => {
  const location = await completeOAuthCallback({ req, res }, "apple", {
    code: readOptional(req.body, "code"),
    state: readOptional(req.body, "state"),
    error: readOptional(req.body, "error"),
    user: readOptional(req.body, "user"),
  });
  res.redirect(303, location);
};

/** `POST /api/auth/token/{google|apple}`：App 以授權碼與 `oauthState` 換取 token */
export const signInWithNativeCode = (provider: OAuthProvider) => async (req: Request, res: Response) => {
  res.json(await signInWithNativeOAuth({ req, res }, provider, readNativeRequest(req.body)));
};

/** `POST /api/user/social-links/:provider`：已登入會員取得綁定用的授權頁網址 */
export const startSocialLink = async (req: Request, res: Response) => {
  const account = await requireAuthenticatedAccount({ req, res });
  const provider = requireSocialProvider(req.params.provider as string | undefined);
  const platform = parseOAuthPlatform(req.body?.platform);
  res.json(startOAuth({ req, res }, provider, platform, { linkAccountId: account.id }));
};

/** `POST /api/user/social-links/:provider/complete`：App 收到 `link=1` 的 deep link 後完成綁定 */
export const completeSocialLink = async (req: Request, res: Response) => {
  const account = await requireAuthenticatedAccount({ req, res });
  const provider = requireSocialProvider(req.params.provider as string | undefined);
  await completeNativeSocialLink(provider, account.id, readNativeRequest(req.body));
  res.json({ success: true });
};
