import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { getAuthSecret, getSiteUrl } from "../config/auth.js";
import { accountModel, type AccountRecord } from "../models/accountModel.js";
import { authSessionModel } from "../models/authSessionModel.js";
import { emailTokenModel, type EmailTokenPurpose } from "../models/emailTokenModel.js";
import { profileModel } from "../models/profileModel.js";
import type { EmailConfirmationStatus } from "../types/user.js";
import { getRequestOrigin, isTokenMode, readCookie, setCookie, type HttpContext } from "../utils/http.js";
import { HttpError } from "../utils/httpError.js";
import { mailService } from "./mailService.js";

const VERIFY_EMAIL_TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24;
const RESET_PASSWORD_TOKEN_MAX_AGE_SECONDS = 60 * 60;
/** 同一帳號、同用途的信件至少間隔多久才能再寄 */
export const EMAIL_RESEND_COOLDOWN_SECONDS = 60;
export const PASSWORD_HASH_ROUNDS = 10;

/** 註冊後、驗證前用來識別「待驗證帳號」的憑證：網頁版為 httpOnly cookie，App 為 `X-Confirmation-Token` header */
const CONFIRMATION_COOKIE = "email-confirmation";
const CONFIRMATION_HEADER = "x-confirmation-token";
const CONFIRMATION_AUDIENCE = "email-confirmation";
const CONFIRMATION_MAX_AGE_SECONDS = 60 * 60 * 24;

const VERIFY_EMAIL_PATH = "/auth/confirm";
const RESET_PASSWORD_PATH = "/auth/reset-password";

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const invalidLink = () => new HttpError(400, "This link is invalid or has expired.");

/** 信件連結指向網頁前端（hash router）；未設定 `SITE_URL` 時使用本次請求的網域 */
const buildLink = (ctx: HttpContext, path: string, token: string) => {
  const base = getSiteUrl() || getRequestOrigin(ctx.req);
  return `${base}/#${path}?token=${encodeURIComponent(token)}`;
};

const escapeHtml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll("\"", "&quot;");

const renderMail = (lines: string[], link: string, linkLabel: string) => ({
  text: [...lines, "", link].join("\n"),
  html: [
    ...lines.map(line => `<p>${escapeHtml(line)}</p>`),
    `<p><a href="${escapeHtml(link)}">${escapeHtml(linkLabel)}</a></p>`,
    `<p style="color:#888;font-size:12px">${escapeHtml(link)}</p>`,
  ].join("\n"),
});

const getRetryAfterSeconds = async (accountId: string, purpose: EmailTokenPurpose) => {
  const latest = await emailTokenModel.findLatestCreatedAt(accountId, purpose);
  if (!latest) return 0;

  const elapsedSeconds = (Date.now() - Date.parse(latest)) / 1000;
  return Math.max(0, Math.ceil(EMAIL_RESEND_COOLDOWN_SECONDS - elapsedSeconds));
};

const issueEmailToken = async (account: AccountRecord, purpose: EmailTokenPurpose, maxAgeSeconds: number) => {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  await emailTokenModel.replace({
    id: randomUUID(),
    accountId: account.id,
    purpose,
    email: account.email,
    tokenHash: hashToken(token),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + maxAgeSeconds * 1000).toISOString(),
  });
  return token;
};

/** 不能寄信時直接回 503，不建立帳號、不讓使用者以為信已寄出 */
export const assertMailAvailable = () => {
  if (!mailService.isAvailable()) {
    throw new HttpError(503, "Email delivery is not configured.");
  }
};

/** 寄送 Email 確認信；只有最新一封的連結有效 */
export const sendVerificationEmail = async (ctx: HttpContext, account: AccountRecord) => {
  const token = await issueEmailToken(account, "verify-email", VERIFY_EMAIL_TOKEN_MAX_AGE_SECONDS);
  const link = buildLink(ctx, VERIFY_EMAIL_PATH, token);

  await mailService.send({
    to: account.email,
    subject: "I-SCIM 電子郵件驗證 / Verify your email",
    ...renderMail([
      "請點擊下方連結完成電子郵件驗證，連結 24 小時內有效。",
      "Please verify your email address using the link below. The link expires in 24 hours.",
      "若您沒有註冊 I-SCIM 帳號，請忽略此信。",
    ], link, "驗證電子郵件 / Verify email"),
  });
};

/**
 * 讓待驗證的帳號能查詢狀態與重寄確認信：網頁版寫入 cookie；App（token 模式）回傳 `confirmationToken`。
 * 只代表「剛以此帳號註冊或以正確密碼登入」，不是登入 session，不能存取會員資料。
 */
export const issueConfirmationPending = (ctx: HttpContext, accountId: string): string | undefined => {
  const token = jwt.sign({}, getAuthSecret(), {
    audience: CONFIRMATION_AUDIENCE,
    expiresIn: CONFIRMATION_MAX_AGE_SECONDS,
    subject: accountId,
  });

  if (isTokenMode(ctx)) return token;

  setCookie(ctx, CONFIRMATION_COOKIE, token, CONFIRMATION_MAX_AGE_SECONDS);
  return undefined;
};

const requirePendingAccount = async (ctx: HttpContext): Promise<AccountRecord> => {
  const token = ctx.req.get(CONFIRMATION_HEADER) || readCookie(ctx.req, CONFIRMATION_COOKIE);
  let accountId: string | null = null;

  if (token) {
    try {
      const payload = jwt.verify(token, getAuthSecret(), { audience: CONFIRMATION_AUDIENCE });
      accountId = typeof payload === "object" && typeof payload.sub === "string" ? payload.sub : null;
    } catch {
      accountId = null;
    }
  }

  const account = accountId ? await accountModel.findById(accountId) : null;
  if (!account) {
    throw new HttpError(401, "Email confirmation has expired. Please sign up or sign in again.");
  }
  return account;
};

export const getEmailConfirmationStatus = async (ctx: HttpContext): Promise<EmailConfirmationStatus> => {
  const account = await requirePendingAccount(ctx);
  return {
    email: account.email,
    retryAfterSeconds: await getRetryAfterSeconds(account.id, "verify-email"),
  };
};

/** 重寄確認信；尚未驗證的帳號可同時修正 Email（註冊時打錯字） */
export const resendEmailConfirmation = async (ctx: HttpContext, email: string) => {
  assertMailAvailable();
  let account = await requirePendingAccount(ctx);

  if (account.emailVerifiedAt) {
    throw new HttpError(409, "This email is already verified.");
  }

  const retryAfterSeconds = await getRetryAfterSeconds(account.id, "verify-email");
  if (retryAfterSeconds > 0) {
    throw new HttpError(429, "Please wait before requesting another email.", { retryAfterSeconds });
  }

  if (email !== account.email) {
    if (!await accountModel.updateEmail(account.id, email)) {
      throw new HttpError(409, "This email is already registered.");
    }
    await profileModel.update(account.id, { email });
    account = { ...account, email, emailVerifiedAt: null };
  }

  await sendVerificationEmail(ctx, account);

  const confirmationToken = issueConfirmationPending(ctx, account.id);
  return {
    email: account.email,
    retryAfterSeconds: EMAIL_RESEND_COOLDOWN_SECONDS,
    ...(confirmationToken ? { confirmationToken } : {}),
  };
};

/** 確認信連結：驗證後不自動登入（連結可能在其他裝置開啟），使用者回到登入頁以密碼登入 */
export const confirmEmail = async (token: string) => {
  const record = await emailTokenModel.consume("verify-email", hashToken(token));
  if (!record || !await accountModel.markEmailVerified(record.accountId, record.email)) {
    throw invalidLink();
  }
  return { email: record.email };
};

/**
 * 寄送重設密碼信。不論 Email 是否註冊都回傳成功，避免被用來查詢帳號是否存在；
 * 冷卻期間內的重複請求同樣靜默略過
 */
export const requestPasswordReset = async (ctx: HttpContext, email: string) => {
  assertMailAvailable();

  const account = await accountModel.findByEmail(email);
  if (!account) return;
  if (await getRetryAfterSeconds(account.id, "reset-password") > 0) return;

  const token = await issueEmailToken(account, "reset-password", RESET_PASSWORD_TOKEN_MAX_AGE_SECONDS);
  const link = buildLink(ctx, RESET_PASSWORD_PATH, token);

  await mailService.send({
    to: account.email,
    subject: "I-SCIM 重設密碼 / Reset your password",
    ...renderMail([
      "我們收到重設此帳號密碼的請求。請點擊下方連結設定新密碼，連結 1 小時內有效。",
      "We received a request to reset your password. Use the link below within 1 hour to set a new one.",
      "若您沒有提出此請求，請忽略此信，您的密碼不會變更。",
    ], link, "重設密碼 / Reset password"),
  });
};

/** 以重設密碼信設定新密碼，並登出所有裝置；只以第三方登入的帳號也可藉此設定密碼 */
export const resetPassword = async (token: string, password: string) => {
  const record = await emailTokenModel.consume("reset-password", hashToken(token));
  if (!record) throw invalidLink();

  const passwordHash = await bcrypt.hash(password, PASSWORD_HASH_ROUNDS);
  if (!await accountModel.resetPasswordByVerifiedEmail(record.accountId, record.email, passwordHash)) {
    throw invalidLink();
  }
  await authSessionModel.deleteByAccountId(record.accountId);
};
