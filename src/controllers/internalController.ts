import type { Request, Response } from "express";
import { profileModel, type ProfileRecord } from "../models/profileModel.js";
import { getUserById } from "../services/authService.js";
import { normalizeUserLevel } from "../services/profileService.js";
import { HttpError } from "../utils/httpError.js";
import { normalizeEmail, readString } from "../utils/validation.js";

/**
 * 前端專案（tsm-static-2.0）server 專用的會員資料存取：點數、會員等級、會員查詢與頭像網址。
 * 點數與商城功能仍在前端專案，會員資料以本服務為準；回傳 camelCase 的會員資料，不含帳號密碼等資訊。
 */

const requireProfile = (profile: ProfileRecord | null) => {
  if (!profile) throw new HttpError(404, "User profile not found.");
  return profile;
};

const readId = (req: Request) => String(req.params.id ?? "");

export const getProfile = async (req: Request, res: Response) => {
  res.json(requireProfile(await profileModel.findById(readId(req))));
};

/** Query `email` 或 `inviteCode` 擇一 */
export const findProfile = async (req: Request, res: Response) => {
  const email = typeof req.query.email === "string" ? normalizeEmail(req.query.email) : "";
  const inviteCode = typeof req.query.inviteCode === "string" ? req.query.inviteCode.trim() : "";

  if (!email && !inviteCode) throw new HttpError(400, "email or inviteCode is required.");
  res.json(requireProfile(email ? await profileModel.findByEmail(email) : await profileModel.findByInviteCode(inviteCode)));
};

/** Body `{ ids: string[] }`；不存在的 ID 略過 */
export const findProfilesByIds = async (req: Request, res: Response) => {
  const ids: unknown = req.body?.ids;
  if (!Array.isArray(ids) || !ids.every(id => typeof id === "string")) {
    throw new HttpError(400, "ids must be an array of strings.");
  }
  res.json(await profileModel.findByIds(ids));
};

const readNullableIsoDate = (value: unknown, field: string) => {
  if (value === null) return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new HttpError(400, `${field} must be an ISO 8601 string or null.`);
  }
  return new Date(value).toISOString();
};

const MEMBER_LEVEL_PATTERN = /^(free|advanced|premium|gold|platinum)(_member)?$/;

const readLevel = (value: unknown, field: string) => {
  if (typeof value !== "string" || !MEMBER_LEVEL_PATTERN.test(value)) {
    throw new HttpError(400, `${field} must be a member level.`);
  }
  return normalizeUserLevel(value);
};

/** Body `{ level, levelExpiresAt, levelFallback }`，整份取代 */
export const updateMembership = async (req: Request, res: Response) => {
  const body = req.body ?? {};
  const membership = {
    level: readLevel(body.level, "level"),
    levelExpiresAt: readNullableIsoDate(body.levelExpiresAt, "levelExpiresAt"),
    levelFallback: body.levelFallback === null ? null : readLevel(body.levelFallback, "levelFallback"),
  };
  res.json(requireProfile(await profileModel.updateMembership(readId(req), membership)));
};

/** Body `{ expectedPoints, nextPoints }`：餘額仍為 expectedPoints 時才更新，回傳 `{ updated }` */
export const updatePoints = async (req: Request, res: Response) => {
  const { expectedPoints, nextPoints } = req.body ?? {};
  if (!Number.isSafeInteger(expectedPoints) || !Number.isSafeInteger(nextPoints) || nextPoints < 0) {
    throw new HttpError(400, "expectedPoints and nextPoints must be integers; nextPoints must not be negative.");
  }
  res.json({ updated: await profileModel.updatePointsIfUnchanged(readId(req), expectedPoints, nextPoints) });
};

/** Body `{ avatar: string | null }`；頭像檔案由前端專案保存，此處只記錄網址 */
export const updateAvatar = async (req: Request, res: Response) => {
  const avatar = req.body?.avatar === null ? null : readString(req.body, "avatar");
  if (avatar === undefined) throw new HttpError(400, "avatar must be a string or null.");
  res.json(requireProfile(await profileModel.update(readId(req), { avatar })));
};

/** 含帳號狀態（hasPassword、linkedAccounts）的 User，與 `GET /api/auth/me` 相同形狀 */
export const getUser = async (req: Request, res: Response) => {
  const user = await getUserById(readId(req));
  if (!user) throw new HttpError(404, "User not found.");
  res.json(user);
};
