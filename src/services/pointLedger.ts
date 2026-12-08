import type { Queryable } from "../database/db.js";
import { profileModel } from "../models/profileModel.js";
import { pointTransactionModel } from "../models/pointsModel.js";
import { HttpError } from "../utils/httpError.js";

// 每日額度以台灣時間 (UTC+8) 的日期為界
const DAILY_RESET_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;

export const startOfTaiwanDay = (now: Date) => {
  const shifted = now.getTime() + DAILY_RESET_UTC_OFFSET_MS;
  return shifted - (shifted % DAY_MS) - DAILY_RESET_UTC_OFFSET_MS;
};

export const requireLockedProfile = async (tx: Queryable, accountId: string) => {
  const profile = await profileModel.lockById(tx, accountId);
  if (!profile) throw new HttpError(404, "User profile not found.");
  return profile;
};

export interface PointEntry {
  description: string;
  referenceId: string;
  createdAt: string;
}

/**
 * 在交易中調整點數並寫入一筆流水帳，回傳調整後的餘額；餘額不足時 409。
 * `currentPoints` 為已鎖定（lockById）的會員資料的點數。
 */
export const applyPointChange = async (
  tx: Queryable,
  accountId: string,
  currentPoints: number,
  delta: number,
  entry: PointEntry,
) => {
  const balance = currentPoints + delta;
  if (balance < 0) throw new HttpError(409, "Insufficient points.");

  await profileModel.setPoints(tx, accountId, balance);
  await pointTransactionModel.insert(tx, { accountId, amount: delta, balanceAfter: balance, ...entry });
  return balance;
};
