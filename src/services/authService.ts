import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { getAuthSecret } from "../config/auth.js";
import { accountModel, type AccountRecord, type OAuthProvider } from "../models/accountModel.js";
import { authSessionModel, type AuthSessionRecord } from "../models/authSessionModel.js";
import { profileModel, type ProfileUpdate } from "../models/profileModel.js";
import type { AuthSession, LinkedAccounts, SocialProvider, User, UserLevel } from "../types/user.js";
import { clearCookie, getBearerToken, isTokenMode, readCookie, setCookie, type HttpContext } from "../utils/http.js";
import { HttpError } from "../utils/httpError.js";
import { normalizeEmail } from "../utils/validation.js";
import {
  PASSWORD_HASH_ROUNDS,
  assertMailAvailable,
  issueConfirmationPending,
  sendVerificationEmail,
} from "./accountEmailService.js";
import { appleOAuthClient } from "./appleOAuthClient.js";
import { buildPublicUser, createProfile, ensureProfile } from "./profileService.js";

const SESSION_COOKIE = "auth-session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
/** 網頁版登入未勾選「記住我」時，cookie 於瀏覽器關閉時失效，server 端 session 也只保留 1 天 */
const SHORT_SESSION_MAX_AGE_SECONDS = 60 * 60 * 24;
const ACCESS_TOKEN_MAX_AGE_SECONDS = 60 * 60;
const ACCESS_TOKEN_AUDIENCE = "access";

export const GUEST_USER: Readonly<User> = { id: "guest", name: "Guest", avatar: "", level: "guest" };

const hashToken = (secret: string) => createHash("sha256").update(secret).digest("hex");

const isSameHash = (left: string, right: string) => {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
};

const getExpiresAt = (maxAgeSeconds = SESSION_MAX_AGE_SECONDS) => new Date(Date.now() + maxAgeSeconds * 1000).toISOString();

/** session token 格式為 `<sessionId>.<secret>`；瀏覽器存在 httpOnly cookie，App 作為 refresh token */
const createSessionToken = (sessionId: string) => {
  const secret = randomBytes(32).toString("base64url");
  return { token: `${sessionId}.${secret}`, tokenHash: hashToken(secret) };
};

const parseSessionToken = (token: string) => {
  const separatorIndex = token.indexOf(".");
  if (separatorIndex <= 0) return null;
  return {
    sessionId: token.slice(0, separatorIndex),
    tokenHash: hashToken(token.slice(separatorIndex + 1)),
  };
};

const findSessionByToken = async (token: string): Promise<AuthSessionRecord | null> => {
  const parsed = parseSessionToken(token);
  if (!parsed) return null;

  const session = await authSessionModel.findActiveById(parsed.sessionId);
  return session && isSameHash(session.tokenHash, parsed.tokenHash) ? session : null;
};

const signAccessToken = (session: AuthSessionRecord, refreshToken: string): AuthSession => ({
  accessToken: jwt.sign({ sid: session.id }, getAuthSecret(), {
    audience: ACCESS_TOKEN_AUDIENCE,
    expiresIn: ACCESS_TOKEN_MAX_AGE_SECONDS,
    subject: session.accountId,
  }),
  refreshToken,
  expiresAt: Math.floor(Date.now() / 1000) + ACCESS_TOKEN_MAX_AGE_SECONDS,
});

const readAccessToken = (token: string, options: { ignoreExpiration?: boolean } = {}) => {
  try {
    const payload = jwt.verify(token, getAuthSecret(), {
      audience: ACCESS_TOKEN_AUDIENCE,
      ignoreExpiration: options.ignoreExpiration ?? false,
    }) as JwtPayload & { sid?: unknown };

    if (typeof payload.sub !== "string" || typeof payload.sid !== "string") return null;
    return { accountId: payload.sub, sessionId: payload.sid };
  } catch {
    return null;
  }
};

/** 建立 session：瀏覽器寫入 cookie 並回傳 null，App（token 模式）回傳 access/refresh token */
const startSession = async (ctx: HttpContext, accountId: string, remember = true): Promise<AuthSession | null> => {
  const tokenMode = isTokenMode(ctx);
  const persistent = tokenMode || remember;
  const sessionId = randomUUID();
  const { token, tokenHash } = createSessionToken(sessionId);
  const session: AuthSessionRecord = {
    id: sessionId,
    accountId,
    tokenHash,
    createdAt: new Date().toISOString(),
    expiresAt: getExpiresAt(persistent ? SESSION_MAX_AGE_SECONDS : SHORT_SESSION_MAX_AGE_SECONDS),
  };

  await authSessionModel.create(session);

  if (tokenMode) return signAccessToken(session, token);

  setCookie(ctx, SESSION_COOKIE, token, persistent ? SESSION_MAX_AGE_SECONDS : undefined);
  return null;
};

/** 取得本次請求的 session：token 模式驗證 Bearer access token，瀏覽器讀 cookie */
const findRequestSession = async (ctx: HttpContext): Promise<AuthSessionRecord | null> => {
  if (isTokenMode(ctx)) {
    const accessToken = getBearerToken(ctx.req);
    const payload = accessToken ? readAccessToken(accessToken) : null;
    if (!payload) return null;

    const session = await authSessionModel.findActiveById(payload.sessionId);
    return session?.accountId === payload.accountId ? session : null;
  }

  const token = readCookie(ctx.req, SESSION_COOKIE);
  return token ? await findSessionByToken(token) : null;
};

const getAuthenticatedAccount = async (ctx: HttpContext) => {
  const session = await findRequestSession(ctx);
  return session ? await accountModel.findById(session.accountId) : null;
};

export const requireAuthenticatedAccount = async (ctx: HttpContext) => {
  const account = await getAuthenticatedAccount(ctx);
  if (!account) throw new HttpError(401, "Authentication required.");
  return account;
};

/** 帶了 token 卻無效（多半是過期）時回 401，讓 App 以 refresh token 更新，而不是被當成訪客 */
const getRequestAccount = async (ctx: HttpContext) => {
  const account = await getAuthenticatedAccount(ctx);
  if (!account && getBearerToken(ctx.req)) {
    throw new HttpError(401, "Access token is invalid or expired.");
  }
  return account;
};

const toLinkedAccounts = (account: AccountRecord): LinkedAccounts => ({
  google: account.googleSub ? account.googleEmail ?? account.email : null,
  apple: account.appleSub ? account.appleEmail ?? account.email : null,
});

/** 在 User 加上會員資料以外的帳號狀態；所有回傳已登入 User 的 endpoint 共用 */
const withAccountState = (user: User, account: AccountRecord): User => ({
  ...user,
  hasPassword: Boolean(account.passwordHash),
  linkedAccounts: toLinkedAccounts(account),
});

const buildSignedInUser = async (account: AccountRecord) => (
  withAccountState(buildPublicUser(await ensureProfile(account)), account)
);

/** 依帳號 ID 取得 User（含帳號狀態），供前端專案 server 在變更等級後回傳最新的會員資料 */
export const getUserById = async (accountId: string): Promise<User | null> => {
  const account = await accountModel.findById(accountId);
  return account ? await buildSignedInUser(account) : null;
};

/** 目前登入者的 User；未登入時回傳 null */
export const getSignedInUser = async (ctx: HttpContext): Promise<User | null> => {
  const account = await getRequestAccount(ctx);
  return account ? await buildSignedInUser(account) : null;
};

/** 目前登入者的 User；未登入時回傳訪客 */
export const getCurrentUser = async (ctx: HttpContext): Promise<User> => (
  await getSignedInUser(ctx) ?? { ...GUEST_USER }
);

export const requireSignedInUser = async (ctx: HttpContext): Promise<User> => {
  const user = await getSignedInUser(ctx);
  if (!user) throw new HttpError(401, "Authentication required.");
  return user;
};

/** 會員等級由低到高，與前端專案 `app/constants/user.ts` 的 ROLE_ORDER 相同 */
const LEVEL_ORDER: UserLevel[] = ["guest", "free", "advanced", "premium", "gold", "platinum"];

export const hasMinimumLevel = (current: UserLevel, required: UserLevel) => (
  LEVEL_ORDER.indexOf(current) >= LEVEL_ORDER.indexOf(required)
);

/** 已登入且有效等級達到 `required`；未登入 401、等級不足 403 */
export const requireMinimumLevel = async (ctx: HttpContext, required: UserLevel): Promise<User> => {
  const user = await requireSignedInUser(ctx);
  if (!hasMinimumLevel(user.level, required)) throw new HttpError(403, "Permission denied.");
  return user;
};

const getLinkedProviders = (account: AccountRecord): SocialProvider[] => (
  (["google", "apple"] as const).filter(provider => account[`${provider}Sub`])
);

function throwEmailAlreadyRegistered(account: AccountRecord | null): never {
  // 只以第三方登入建立的帳號，提示改用社群登入，或登入後設定密碼
  const providers = account && !account.passwordHash ? getLinkedProviders(account) : [];
  if (providers.length) {
    throw new HttpError(409, "This email is registered through social sign-in.", { reason: "social-account", providers });
  }
  throw new HttpError(409, "This email is already registered.");
}

/**
 * 以社群帳號登入中的會員，用同一個 Email 註冊時改為替目前帳號設定密碼；
 * 不允許未登入者替已存在的社群帳號設定密碼，避免冒用他人信箱接管帳號
 */
const enablePasswordSignIn = async (ctx: HttpContext, account: AccountRecord, password: string) => {
  const passwordHash = await bcrypt.hash(password, PASSWORD_HASH_ROUNDS);
  if (!await accountModel.updatePasswordHash(account.id, passwordHash)) {
    throwEmailAlreadyRegistered(account);
  }

  const user = await buildSignedInUser({ ...account, passwordHash });
  const session = await startSession(ctx, account.id);
  return { user, requiresEmailConfirmation: false, ...(session ? { session } : {}) };
};

export interface RegisterUserInput {
  email: string;
  name: string;
  password: string;
  referrerCode?: string | undefined;
}

export const registerUser = async (ctx: HttpContext, input: RegisterUserInput) => {
  const email = normalizeEmail(input.email);
  const name = input.name.trim();
  const referrerCode = input.referrerCode?.trim() || undefined;

  const existingAccount = await accountModel.findByEmail(email);
  if (existingAccount) {
    const signedInAccount = await getAuthenticatedAccount(ctx);
    if (!existingAccount.passwordHash && signedInAccount?.id === existingAccount.id) {
      return enablePasswordSignIn(ctx, existingAccount, input.password);
    }
    throwEmailAlreadyRegistered(existingAccount);
  }

  // 無法寄確認信時不建立帳號，否則帳號會卡在無法驗證、無法登入的狀態
  assertMailAvailable();

  const account = await accountModel.create({
    id: randomUUID(),
    email,
    passwordHash: await bcrypt.hash(input.password, PASSWORD_HASH_ROUNDS),
  });

  // 檢查後到建立前被搶先註冊
  if (!account) throwEmailAlreadyRegistered(await accountModel.findByEmail(email));

  const profile = await createProfile({ userId: account.id, email, name, referrerCode });

  // 寄信失敗不回滾帳號：使用者可在確認頁重寄
  await sendVerificationEmail(ctx, account).catch((error) => {
    console.error("[registerUser] Verification email failed:", error);
  });

  // Email 驗證前不建立 session，只給確認頁用的待驗證憑證
  const confirmationToken = issueConfirmationPending(ctx, account.id);
  return {
    user: withAccountState(buildPublicUser(profile), account),
    requiresEmailConfirmation: true,
    ...(confirmationToken ? { confirmationToken } : {}),
  };
};

export const signInUser = async (ctx: HttpContext, credentials: { account: string; password: string; rememberMe?: boolean }) => {
  const account = await accountModel.findByEmail(normalizeEmail(credentials.account));

  // 只以第三方登入建立的帳號沒有密碼，一律視為帳密錯誤
  if (!account?.passwordHash || !await bcrypt.compare(credentials.password, account.passwordHash)) {
    throw new HttpError(401, "Invalid account or password.");
  }

  // 密碼正確才透露未驗證狀態，並給確認頁用的待驗證憑證，讓使用者重寄確認信
  if (!account.emailVerifiedAt) {
    const confirmationToken = issueConfirmationPending(ctx, account.id);
    throw new HttpError(403, "Email is not verified.", {
      reason: "email-unverified",
      ...(confirmationToken ? { confirmationToken } : {}),
    });
  }

  const user = await buildSignedInUser(account);
  const session = await startSession(ctx, account.id, credentials.rememberMe ?? true);
  return { user, session };
};

/** 以 refresh token 換新的 access token，並輪替 refresh token */
export const refreshAuthSession = async (refreshToken: string): Promise<AuthSession> => {
  const session = await findSessionByToken(refreshToken);

  if (session) {
    const { token, tokenHash } = createSessionToken(session.id);
    if (await authSessionModel.rotateToken(session.id, session.tokenHash, tokenHash, getExpiresAt())) {
      return signAccessToken(session, token);
    }
  }

  throw new HttpError(401, "Session has expired. Please sign in again.");
};

export const signOutUser = async (ctx: HttpContext) => {
  if (isTokenMode(ctx)) {
    // 允許以已過期的 access token 登出，仍能撤銷對應的 session
    const accessToken = getBearerToken(ctx.req);
    const payload = accessToken ? readAccessToken(accessToken, { ignoreExpiration: true }) : null;
    if (payload) await authSessionModel.delete(payload.sessionId);
    return;
  }

  const token = readCookie(ctx.req, SESSION_COOKIE);
  const session = token ? await findSessionByToken(token) : null;
  if (session) await authSessionModel.delete(session.id);
  clearCookie(ctx, SESSION_COOKIE);
};

/** 變更或設定密碼，並撤銷此帳號的其他 session；只以第三方登入的帳號尚未設定密碼，不需確認目前密碼 */
export const changePassword = async (ctx: HttpContext, currentPassword: string | undefined, newPassword: string) => {
  const session = await findRequestSession(ctx);
  const account = session ? await accountModel.findById(session.accountId) : null;
  if (!session || !account) throw new HttpError(401, "Authentication required.");

  // 舊密碼錯誤回 400 而不是 401，避免前端誤判為登出
  if (account.passwordHash && (!currentPassword || !await bcrypt.compare(currentPassword, account.passwordHash))) {
    throw new HttpError(400, "Current password is incorrect.");
  }

  const passwordHash = await bcrypt.hash(newPassword, PASSWORD_HASH_ROUNDS);
  if (!await accountModel.updatePasswordHash(account.id, passwordHash)) {
    throw new HttpError(400, "Unable to update password.");
  }
  await authSessionModel.deleteByAccountId(account.id, session.id);
};

/**
 * 更新會員資料；`email` 會同時變更登入帳號，需重新驗證後才能以密碼登入（目前的 session 不受影響）。
 * 會員等級、點數與頭像不由此更新。
 */
export const updateSignedInProfile = async (
  ctx: HttpContext,
  account: AccountRecord,
  updates: ProfileUpdate,
): Promise<User> => {
  let nextAccount = account;

  if (updates.email !== undefined && updates.email !== account.email) {
    // 新 Email 需重新驗證後才能以密碼登入，因此必須能寄出確認信
    assertMailAvailable();
    if (!await accountModel.updateEmail(account.id, updates.email)) {
      throw new HttpError(409, "This email is already registered.");
    }
    nextAccount = { ...account, email: updates.email, emailVerifiedAt: null };

    // 寄信失敗時使用者下次以密碼登入會被導向確認頁重寄
    await sendVerificationEmail(ctx, nextAccount).catch((error) => {
      console.error("[updateSignedInProfile] Verification email failed:", error);
    });
  }

  await ensureProfile(account);
  const profile = await profileModel.update(account.id, updates);
  if (!profile) throw new HttpError(404, "User profile not found.");

  return withAccountState(buildPublicUser(profile), nextAccount);
};

/** 第三方登入（Google、Apple）驗證後的身分；name 只在建立新帳號時使用 */
export interface OAuthIdentity {
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
}

const OAUTH_PROVIDER_LABELS: Record<OAuthProvider, string> = {
  google: "Google",
  apple: "Apple",
};

/** 依第三方帳號 ID 找帳號；尚未綁定時，以已驗證的 Email 綁定既有帳號或建立新帳號 */
const findOrCreateOAuthAccount = async (provider: OAuthProvider, identity: OAuthIdentity): Promise<AccountRecord> => {
  const email = normalizeEmail(identity.email);
  const linkedAccount = await accountModel.findByOAuthSub(provider, identity.subject);
  if (linkedAccount) {
    // 每次登入更新社群信箱，供帳號安全頁顯示
    await accountModel.linkOAuthSub(linkedAccount.id, provider, identity.subject, email);
    return linkedAccount;
  }

  const label = OAUTH_PROVIDER_LABELS[provider];
  if (!identity.emailVerified) throw new HttpError(403, `${label} account email is not verified.`);

  const existingAccount = await accountModel.findByEmail(email);
  if (existingAccount) {
    const linked = await accountModel.linkOAuthSubByVerifiedEmail(existingAccount.id, provider, identity.subject, email);
    if (!linked) throw new HttpError(409, `This email is linked to another ${label} account.`);
    // Email 未驗證的密碼帳號可能是他人先冒用此 Email 註冊：清除密碼後，也撤銷以該密碼登入的所有 session
    if (linked.passwordCleared) await authSessionModel.deleteByAccountId(existingAccount.id);
    return linked.account;
  }

  const account = await accountModel.createOAuth({ id: randomUUID(), email, provider, sub: identity.subject });
  // 檢查後到建立前，同一 Email 或第三方帳號被搶先使用
  if (!account) throw new HttpError(409, "This email is already registered.");

  await createProfile({ userId: account.id, email, name: identity.name ?? email });
  return account;
};

/**
 * 第三方驗證完成後登入：瀏覽器寫入 cookie（session 為 null），App（token 模式）回傳 token。
 * Apple 每次登入都保存最新的 refresh token，刪除帳號時用來撤銷授權
 */
export const signInWithOAuth = async (
  ctx: HttpContext,
  provider: OAuthProvider,
  identity: OAuthIdentity,
  appleRefreshToken?: string | null,
) => {
  const account = await findOrCreateOAuthAccount(provider, identity);
  if (appleRefreshToken) await accountModel.updateAppleRefreshToken(account.id, appleRefreshToken);

  const user = await buildSignedInUser(account);
  const session = await startSession(ctx, account.id);
  return { user, session };
};

/** 把第三方帳號綁定到會員自己的帳號，不變更登入身分與帳號 Email */
export const linkOAuthAccount = async (
  accountId: string,
  provider: OAuthProvider,
  identity: Pick<OAuthIdentity, "subject" | "email">,
  appleRefreshToken?: string | null,
) => {
  if (!await accountModel.linkOAuthSub(accountId, provider, identity.subject, normalizeEmail(identity.email))) {
    throw new HttpError(409, `This ${OAUTH_PROVIDER_LABELS[provider]} account cannot be linked.`);
  }
  if (appleRefreshToken) await accountModel.updateAppleRefreshToken(accountId, appleRefreshToken);
};

/**
 * 刪除登入中的帳號：輸入的 Email 必須與帳號相同（不分大小寫）。
 * 會員資料、所有裝置的 session 與信件 token 一併刪除，並撤銷 Apple 授權（若有綁定）。
 */
export const deleteSignedInAccount = async (ctx: HttpContext, account: AccountRecord, confirmationEmail: string) => {
  // 不相符時回 400 而不是 401，避免前端誤判為登出
  if (normalizeEmail(confirmationEmail) !== account.email) {
    throw new HttpError(400, "Email does not match the account.");
  }

  // 撤銷失敗（Apple 暫時無法連線、已移除 Apple 憑證）不阻擋刪除帳號
  if (account.appleRefreshToken) {
    await appleOAuthClient.revokeRefreshToken(account.appleRefreshToken).catch((error) => {
      console.error("[deleteSignedInAccount] Apple token revocation failed:", error);
    });
  }

  await accountModel.deleteById(account.id);
  if (!isTokenMode(ctx)) clearCookie(ctx, SESSION_COOKIE);
};
