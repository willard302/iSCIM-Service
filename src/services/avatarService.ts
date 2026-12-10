import { avatarModel, type AvatarFile } from "../models/avatarModel.js";
import { profileModel } from "../models/profileModel.js";
import { HttpError } from "../utils/httpError.js";

/** 頭像圖檔存於資料庫（不依賴持久磁碟），會員資料的 avatar 欄位記錄指向此圖的網址 */

export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

export const toAvatarUrl = (accountId: string, version = Date.now()) => `/api/assets/avatar/${accountId}?v=${version}`;

const saveAvatarUrl = async (accountId: string, avatar: string | null) => {
  const profile = await profileModel.update(accountId, { avatar });
  if (!profile) throw new HttpError(404, "User profile not found.");
};

export const uploadAvatar = async (accountId: string, file: AvatarFile) => {
  await avatarModel.upsert(accountId, file);
  const avatar = toAvatarUrl(accountId);
  await saveAvatarUrl(accountId, avatar);
  return { avatar };
};

export const deleteAvatar = async (accountId: string) => {
  await avatarModel.remove(accountId);
  await saveAvatarUrl(accountId, null);
  return { avatar: "" };
};

/** 匯入前端專案保存的舊頭像；會員不存在時回 null，已有頭像時不覆蓋 */
export const importLegacyAvatar = async (accountId: string, file: AvatarFile) => {
  if (!(await profileModel.findById(accountId))) return null;
  return { imported: await avatarModel.insertIfMissing(accountId, file) };
};

export const findAvatar = (accountId: string) => avatarModel.find(accountId);
