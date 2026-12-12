import type { Request, Response } from "express";
import { profileModel, type ProfileRecord } from "../models/profileModel.js";
import { normalizeUserLevel } from "../services/profileService.js";
import { HttpError } from "../utils/httpError.js";
import { normalizeEmail } from "../utils/validation.js";

/**
 * 管理用的會員資料存取（帶 `X-Internal-Api-Key`）：依 Email／邀請碼查詢會員、設定會員等級與點數。
 * 前端專案的契約測試以此建立種子帳號。回傳 camelCase 的會員資料，不含帳號密碼等資訊。
 */

const requireProfile = (profile: ProfileRecord | null) => {
  if (!profile) throw new HttpError(404, "User profile not found.");
  return profile;
};

const readId = (req: Request) => String(req.params.id ?? "");

/** Query `email` 或 `inviteCode` 擇一 */
export const findProfile = async (req: Request, res: Response) => {
  const email = typeof req.query.email === "string" ? normalizeEmail(req.query.email) : "";
  const inviteCode = typeof req.query.inviteCode === "string" ? req.query.inviteCode.trim() : "";

  if (!email && !inviteCode) throw new HttpError(400, "email or inviteCode is required.");
  res.json(requireProfile(email ? await profileModel.findByEmail(email) : await profileModel.findByInviteCode(inviteCode)));
};

const readNullableIsoDate = (value: unknown, field: string) => {
  if (value === null) return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    throw new HttpError(400, `${field} must be an ISO 8601 string or null.`);
  }
  return new Date(value).toISOString();
};

const MEMBER_LEVEL_PATTERN = /^(free|advanced|premium|gold|gold_plus|platinum|diamond)(_member)?$/;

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
