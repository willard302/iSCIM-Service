import { randomUUID } from "node:crypto";
import { profileModel, type ProfileRecord } from "../models/profileModel.js";
import { GENDER_FROM_DB, type Tag, type User, type UserLevel } from "../types/user.js";
import { buildDefaultAvatar } from "../utils/defaultAvatar.js";
import { HttpError } from "../utils/httpError.js";

/** 接受舊資料的 `*_member` 寫法；無法辨識時視為 free */
export const normalizeUserLevel = (level?: string | null): UserLevel => {
  switch (level) {
    case "guest":
      return "guest";
    case "advanced":
    case "advanced_member":
      return "advanced";
    case "premium":
    case "premium_member":
      return "premium";
    case "gold":
    case "gold_member":
      return "gold";
    case "platinum":
    case "platinum_member":
      return "platinum";
    default:
      return "free";
  }
};

/** 限期方案到期後改回購買前的等級；在讀取時判斷，不需要排程更新資料 */
export const resolveMemberLevel = (profile: ProfileRecord, now = new Date()) => {
  if (profile.levelExpiresAt && new Date(profile.levelExpiresAt) <= now) {
    return { level: normalizeUserLevel(profile.levelFallback), expiresAt: null };
  }
  return { level: normalizeUserLevel(profile.level), expiresAt: profile.levelExpiresAt };
};

const toTags = (value: unknown): Tag[] | undefined => {
  if (!Array.isArray(value)) return undefined;

  return value.flatMap((tag): Tag[] => {
    if (!tag || typeof tag !== "object") return [];
    const label = typeof tag.label === "string" ? tag.label.trim() : "";
    if (!label) return [];
    const colorType = typeof tag.colorType === "string" ? tag.colorType.trim() : "";
    return [{ label, ...(colorType ? { colorType } : {}) }];
  });
};

/** 會員資料轉為 API 的 `User`；選填欄位未設定時省略 */
export const buildPublicUser = (profile: ProfileRecord, now = new Date()): User => {
  const membership = resolveMemberLevel(profile, now);
  const gender = profile.gender === null ? undefined : GENDER_FROM_DB[profile.gender];
  const tags = toTags(profile.tags);
  const hasGeo = Boolean(profile.birthLatitude || profile.birthLongitude);

  return {
    id: profile.id,
    name: profile.name ?? "",
    avatar: profile.avatar ?? "",
    level: membership.level,
    ...(membership.expiresAt ? { levelExpiresAt: membership.expiresAt } : {}),
    email: profile.email ?? "",
    inviteCode: profile.inviteCode,
    points: profile.points,
    createdAt: profile.createdAt,
    ...(profile.birthCityId ? { birthCityId: profile.birthCityId } : {}),
    ...(profile.birthCityName ? { birthCityName: profile.birthCityName } : {}),
    ...(profile.birthCountryCode ? { birthCountryCode: profile.birthCountryCode } : {}),
    ...(hasGeo ? { birthGeo: { lat: profile.birthLatitude ?? "", lng: profile.birthLongitude ?? "" } } : {}),
    ...(profile.birthday ? { birthday: profile.birthday } : {}),
    ...(profile.phone ? { phone: profile.phone } : {}),
    ...(tags ? { tags } : {}),
    ...(gender ? { gender } : {}),
  };
};

/** 會員 ID：7 碼大寫英數 */
const generateInviteCode = () => randomUUID().replaceAll("-", "").slice(0, 7).toUpperCase();

interface CreateProfileRequest {
  userId: string;
  email: string;
  name: string;
  referrerCode?: string | undefined;
}

/** 新會員資料：free 等級、0 點、依名稱產生預設頭像；會員代碼重複時換一組重試 */
export const createProfile = async (input: CreateProfileRequest): Promise<ProfileRecord> => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const profile = await profileModel.create({
      id: input.userId,
      email: input.email,
      name: input.name,
      avatar: buildDefaultAvatar(input.name),
      referrerCode: input.referrerCode ?? null,
      inviteCode: generateInviteCode(),
    });
    if (profile) return profile;

    // 同時有其他請求替此帳號建立了會員資料
    const existing = await profileModel.findById(input.userId);
    if (existing) return existing;
  }

  throw new HttpError(500, "Unable to generate an invite code.");
};

/** 帳號存在但缺少會員資料時補建，名稱先以 Email 代替 */
export const ensureProfile = async (account: { id: string; email: string }) => {
  return await profileModel.findById(account.id)
    ?? await createProfile({ userId: account.id, email: account.email, name: account.email });
};
