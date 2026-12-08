import type { NextFunction, Request, Response } from "express";
import {
  confirmEmail,
  getEmailConfirmationStatus,
  requestPasswordReset,
  resendEmailConfirmation,
  resetPassword,
} from "../services/accountEmailService.js";
import { getCurrentUser, refreshAuthSession, registerUser, signInUser, signOutUser } from "../services/authService.js";
import { HttpError } from "../utils/httpError.js";
import {
  EMAIL_PATTERN,
  PASSWORD_PATTERN,
  PASSWORD_RULE_MESSAGE,
  normalizeEmail,
  readString,
} from "../utils/validation.js";

/** `/api/auth/token/*` 一律為 token 模式，不依賴 App 是否帶 header */
export const enableTokenMode = (_req: Request, res: Response, next: NextFunction) => {
  res.locals.authMode = "token";
  next();
};

const readCredentials = (body: unknown) => {
  const account = readString(body, "account")?.trim() ?? "";
  const password = readString(body, "password") ?? "";
  if (!account || !password) throw new HttpError(400, "Email and password are required.");
  return { account, password };
};

const readValidEmail = (body: unknown) => {
  const email = normalizeEmail(readString(body, "email") ?? "");
  if (!EMAIL_PATTERN.test(email)) throw new HttpError(400, "A valid email address is required.");
  return email;
};

/** 網頁版登入：寫入 cookie，回傳 User；未勾選「記住我」時 cookie 於瀏覽器關閉時失效 */
export const signIn = async (req: Request, res: Response) => {
  const credentials = readCredentials(req.body);
  const { user } = await signInUser({ req, res }, { ...credentials, rememberMe: req.body?.rememberMe === true });
  res.json(user);
};

/** App 登入：回傳 User 與 AuthSession */
export const signInWithToken = async (req: Request, res: Response) => {
  res.json(await signInUser({ req, res }, readCredentials(req.body)));
};

export const signUp = async (req: Request, res: Response) => {
  const email = readString(req.body, "email")?.trim();
  const name = readString(req.body, "name")?.trim();
  const password = readString(req.body, "password");
  const confirmPassword = readString(req.body, "confirmPassword");
  const referrerCode = readString(req.body, "referrerCode")?.trim();

  if (!email || !name || !password || !confirmPassword) throw new HttpError(400, "Missing signup fields.");
  // 與更新會員資料（PUT /api/user/update）的姓名上限一致
  if (name.length > 100) throw new HttpError(400, "Name must be 100 characters or fewer.");
  if (password !== confirmPassword) throw new HttpError(400, "Passwords do not match.");
  if (!EMAIL_PATTERN.test(email)) throw new HttpError(400, "A valid email address is required.");
  if (!PASSWORD_PATTERN.test(password)) throw new HttpError(400, PASSWORD_RULE_MESSAGE);

  res.json(await registerUser({ req, res }, { email, name, password, referrerCode }));
};

export const signOut = async (req: Request, res: Response) => {
  await signOutUser({ req, res });
  res.status(204).end();
};

export const getMe = async (req: Request, res: Response) => {
  res.json(await getCurrentUser({ req, res }));
};

export const refreshToken = async (req: Request, res: Response) => {
  const token = readString(req.body, "refreshToken");
  if (!token) throw new HttpError(400, "Refresh token is required.");
  res.json({ session: await refreshAuthSession(token) });
};

/** 待驗證帳號的確認信狀態；網頁版以 cookie、App 以 `X-Confirmation-Token` header 識別 */
export const getConfirmationStatus = async (req: Request, res: Response) => {
  res.json(await getEmailConfirmationStatus({ req, res }));
};

export const resendConfirmation = async (req: Request, res: Response) => {
  res.json(await resendEmailConfirmation({ req, res }, readValidEmail(req.body)));
};

/** 確認信連結開啟的前端頁面呼叫；以 POST 送出，避免信箱的連結掃描程式預先開啟就用掉 token */
export const verifyConfirmation = async (req: Request, res: Response) => {
  const token = readString(req.body, "token");
  if (!token) throw new HttpError(400, "Token is required.");
  res.json(await confirmEmail(token));
};

/** 寄送重設密碼信；不論 Email 是否註冊都回 `{ success: true }` */
export const forgotPassword = async (req: Request, res: Response) => {
  await requestPasswordReset({ req, res }, readValidEmail(req.body));
  res.json({ success: true });
};

export const resetForgottenPassword = async (req: Request, res: Response) => {
  const token = readString(req.body, "token") ?? "";
  const password = readString(req.body, "password") ?? "";
  const confirmPassword = readString(req.body, "confirmPassword") ?? "";

  if (!token || !password || !confirmPassword) throw new HttpError(400, "Missing password reset fields.");
  if (password !== confirmPassword) throw new HttpError(400, "Passwords do not match.");
  if (!PASSWORD_PATTERN.test(password)) throw new HttpError(400, PASSWORD_RULE_MESSAGE);

  await resetPassword(token, password);
  res.json({ success: true });
};
