import { avatarModel, type StoredAvatar } from "../models/avatarModel.js";
import { profileModel } from "../models/profileModel.js";
import { HttpError } from "../utils/httpError.js";
import { detectRasterImageType, isRasterImageType } from "../utils/imageType.js";

/** 頭像圖檔存於資料庫（不依賴持久磁碟），會員資料的 avatar 欄位記錄指向此圖的網址 */

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/** 版本參數為上傳時間（毫秒）；每次上傳網址都會改變，同一網址的內容固定，可長期快取 */
export const toAvatarUrl = (accountId: string, version: number) => `/api/assets/avatar/${accountId}?v=${version}`;

const saveAvatarUrl = async (accountId: string, avatar: string | null) => {
  const profile = await profileModel.update(accountId, { avatar });
  if (!profile) throw new HttpError(404, "User profile not found.");
};

/**
 * 只接受 PNG、JPEG、WebP、GIF：格式依檔案內容判斷，不採用用戶端宣告的類型。
 * SVG 等可內嵌腳本的格式若被直接開啟，會在提供頭像的網域（含前端專案代理的網域）執行
 */
export const uploadAvatar = async (accountId: string, data: Uint8Array) => {
  const contentType = detectRasterImageType(data);
  if (!contentType) throw new HttpError(400, "Avatar must be a PNG, JPEG, WebP or GIF image.");

  const updatedAt = await avatarModel.upsert(accountId, { contentType, data });
  const avatar = toAvatarUrl(accountId, updatedAt.getTime());
  await saveAvatarUrl(accountId, avatar);
  return { avatar };
};

export const deleteAvatar = async (accountId: string) => {
  await avatarModel.remove(accountId);
  await saveAvatarUrl(accountId, null);
  return { avatar: "" };
};

/**
 * 可送出的頭像；Content-Type 依內容重新判斷。限制格式前上傳的 SVG 等非點陣圖不送出，視為沒有頭像
 */
export const findAvatar = async (accountId: string): Promise<StoredAvatar | null> => {
  const avatar = await avatarModel.find(accountId);
  const contentType = avatar ? detectRasterImageType(avatar.data) : null;
  return avatar && contentType ? { ...avatar, contentType } : null;
};

/** 條件式請求用：只查格式與上傳時間；記錄的格式不是點陣圖時視為沒有頭像 */
export const findAvatarUpdatedAt = async (accountId: string): Promise<Date | null> => {
  const version = await avatarModel.findVersion(accountId);
  return version && isRasterImageType(version.contentType) ? version.updatedAt : null;
};
