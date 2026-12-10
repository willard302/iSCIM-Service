import type { Request, Response } from "express";
import type { ProfileUpdate } from "../models/profileModel.js";
import {
  changePassword,
  deleteSignedInAccount,
  getCurrentUser,
  requireAuthenticatedAccount,
  updateSignedInProfile,
} from "../services/authService.js";
import { AVATAR_MAX_BYTES, deleteAvatar, uploadAvatar } from "../services/avatarService.js";
import { deleteUserCharts } from "../services/numberChartsService.js";
import { readFormData } from "../utils/multipart.js";
import { GENDER_TO_DB, type Gender, type Tag } from "../types/user.js";
import { HttpError } from "../utils/httpError.js";
import {
  EMAIL_PATTERN,
  PASSWORD_PATTERN,
  PASSWORD_RULE_MESSAGE,
  isValidIsoDate,
  normalizeEmail,
  readString,
} from "../utils/validation.js";

/** 與 `GET /api/auth/me` 相同 */
export const getUser = async (req: Request, res: Response) => {
  res.json(await getCurrentUser({ req, res }));
};

const readTags = (value: unknown): Tag[] | undefined => {
  if (!Array.isArray(value)) return undefined;

  return value.flatMap((tag): Tag[] => {
    if (!tag || typeof tag !== "object" || typeof tag.label !== "string") return [];
    const label = tag.label.trim();
    if (!label) return [];
    const colorType = typeof tag.colorType === "string" ? tag.colorType.trim() : undefined;
    return [{ label, ...(colorType !== undefined ? { colorType } : {}) }];
  });
};

/** 驗證 `PUT /api/user/update` 的欄位，只回傳有傳入的欄位；頭像只能經由頭像 API 變更，body 帶了也忽略 */
const parseProfileUpdate = (body: unknown): ProfileUpdate => {
  const updates: ProfileUpdate = {};

  const name = readString(body, "name")?.trim();
  if (name !== undefined) {
    if (!name || name.length > 100) throw new HttpError(400, "Name must contain 1-100 characters.");
    updates.name = name;
  }

  const email = readString(body, "email");
  if (email !== undefined) {
    const normalized = normalizeEmail(email);
    if (!EMAIL_PATTERN.test(normalized)) throw new HttpError(400, "A valid email address is required.");
    updates.email = normalized;
  }

  const rawGender = body && typeof body === "object" ? (body as Record<string, unknown>).gender : undefined;
  if (rawGender !== undefined) {
    const gender = typeof rawGender === "string" ? GENDER_TO_DB[rawGender as Gender] : undefined;
    if (gender === undefined) throw new HttpError(400, "Invalid gender value.");
    updates.gender = gender;
  }

  const birthday = readString(body, "birthday")?.trim();
  if (birthday !== undefined) {
    if (!isValidIsoDate(birthday)) throw new HttpError(400, "Birthday must be in YYYY-MM-DD format.");
    updates.birthday = birthday;
  }

  const latitude = readString(body, "birthLatitude")?.trim();
  const longitude = readString(body, "birthLongitude")?.trim();
  if (latitude !== undefined || longitude !== undefined) {
    if (!latitude || !longitude) {
      throw new HttpError(400, "Birth latitude and longitude must be provided together.");
    }
    if (Number.isNaN(Number(latitude)) || Number.isNaN(Number(longitude))) {
      throw new HttpError(400, "Birth latitude and longitude must be valid numbers.");
    }
    updates.birthLatitude = latitude;
    updates.birthLongitude = longitude;
  }

  const birthCountryCode = readString(body, "birthCountryCode")?.trim();
  if (birthCountryCode !== undefined) updates.birthCountryCode = birthCountryCode;

  const birthCityName = readString(body, "birthCityName")?.trim();
  if (birthCityName !== undefined) updates.birthCityName = birthCityName;

  const phone = readString(body, "phone")?.trim();
  if (phone !== undefined) updates.phone = phone;

  const tags = readTags(body && typeof body === "object" ? (body as Record<string, unknown>).tags : undefined);
  if (tags !== undefined) updates.tags = tags;

  return updates;
};

export const updateUser = async (req: Request, res: Response) => {
  const account = await requireAuthenticatedAccount({ req, res });
  res.json(await updateSignedInProfile({ req, res }, account, parseProfileUpdate(req.body)));
};

/** 尚未設定密碼（只以社群登入）的帳號免 `oldPassword`，即為設定密碼 */
export const changeUserPassword = async (req: Request, res: Response) => {
  const newPassword = readString(req.body, "newPassword");
  const confirmPassword = readString(req.body, "confirmPassword");

  if (!newPassword || !confirmPassword) throw new HttpError(400, "Missing password fields.");
  if (newPassword !== confirmPassword) throw new HttpError(400, "Passwords do not match.");
  if (!PASSWORD_PATTERN.test(newPassword)) throw new HttpError(400, PASSWORD_RULE_MESSAGE);

  await changePassword({ req, res }, readString(req.body, "oldPassword"), newPassword);
  res.json({ success: true });
};

/** 以 Email 確認身分後永久刪除帳號；`email` 缺漏或不相符時 400 */
export const deleteUser = async (req: Request, res: Response) => {
  const account = await requireAuthenticatedAccount({ req, res });
  const email = readString(req.body, "email")?.trim();
  if (!email) throw new HttpError(400, "Email is required.");

  await deleteSignedInAccount({ req, res }, account, email);
  // 頭像隨帳號一併刪除（外鍵）；數字圖卡存於磁碟，另外刪除，失敗不影響帳號刪除
  await deleteUserCharts(account.id).catch((error) => {
    console.error("[deleteUser] Unable to delete number charts:", error);
  });
  res.status(204).end();
};

/** multipart：`file`（image/*，≤5 MB）；回傳 `{ avatar }`，為帶版本參數的相對網址 */
export const postAvatar = async (req: Request, res: Response) => {
  const account = await requireAuthenticatedAccount({ req, res });
  const file = (await readFormData(req))?.get("file");

  if (!(file instanceof File) || !file.size || !file.name) throw new HttpError(400, "Avatar image is required.");
  if (file.type && !file.type.startsWith("image/")) throw new HttpError(400, "Avatar must be an image file.");
  if (file.size > AVATAR_MAX_BYTES) throw new HttpError(400, "Avatar image must not exceed 5 MB.");

  res.json(await uploadAvatar(account.id, {
    contentType: file.type || "image/jpeg",
    data: new Uint8Array(await file.arrayBuffer()),
  }));
};

export const removeAvatar = async (req: Request, res: Response) => {
  const account = await requireAuthenticatedAccount({ req, res });
  res.json(await deleteAvatar(account.id));
};
