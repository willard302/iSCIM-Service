import { randomInt, randomUUID } from "node:crypto";
import { transaction } from "../database/db.js";
import { lotteryModel, type LotteryDrawRecord } from "../models/pointsModel.js";
import { profileModel } from "../models/profileModel.js";
import type { LotteryFeedItem, LotteryOrbId, LotteryQuota } from "../types/store.js";
import { HttpError } from "../utils/httpError.js";
import { applyPointChange, requireLockedProfile } from "./pointLedger.js";
import { countUnlockedCosmosFeatures } from "./unlockedFeatures.js";

/** 規則與前端專案 `server/services/lottery.ts` 相同 */

// 每解鎖一張 cosmos 分析圖可免費抽獎的次數
export const LOTTERY_DRAWS_PER_CHART = 2;
export const LOTTERY_PRIZE_RANGE = { min: 200, max: 1000 };
export const LOTTERY_FEED_LIMIT = 5;

const ORB_IDS = new Set<string>(["crown", "heart", "solar", "sacral", "rose", "galaxy"]);

export type PickPoints = (range: { min: number; max: number }) => number;

const pickRandomPoints: PickPoints = ({ min, max }) => randomInt(min, max + 1);

const normalizeOrbId = (payload: unknown): LotteryOrbId => {
  const orbId = payload && typeof payload === "object" ? (payload as { orbId?: unknown }).orbId : undefined;
  if (typeof orbId !== "string" || !ORB_IDS.has(orbId)) throw new HttpError(400, "Lottery orb is invalid.");
  return orbId as LotteryOrbId;
};

// 動態列表會公開給所有會員，只顯示名稱首字
export const maskMemberName = (name: string | null) => {
  const [first, ...rest] = Array.from(name?.trim() ?? "");
  return first ? `${first}${"*".repeat(Math.min(Math.max(rest.length, 1), 3))}` : "";
};

const toFeedItem = (record: LotteryDrawRecord, accountId: string): LotteryFeedItem => ({
  id: record.id,
  name: record.name,
  orbId: record.orbId,
  points: record.points,
  mine: record.accountId === accountId,
  createdAt: record.createdAt,
});

const toQuota = (unlockedCharts: number, used: number): LotteryQuota => {
  const total = unlockedCharts * LOTTERY_DRAWS_PER_CHART;
  return { unlockedCharts, total, remaining: Math.max(0, total - used) };
};

export const getLotteryOverview = async (accountId: string) => {
  const profile = await profileModel.findById(accountId);
  if (!profile) throw new HttpError(404, "User profile not found.");

  const [unlockedCharts, used, records] = await Promise.all([
    countUnlockedCosmosFeatures(accountId),
    lotteryModel.countByAccount(accountId),
    lotteryModel.findRecent(LOTTERY_FEED_LIMIT),
  ]);

  return {
    balance: profile.points,
    drawsPerChart: LOTTERY_DRAWS_PER_CHART,
    prizeRange: { ...LOTTERY_PRIZE_RANGE },
    quota: toQuota(unlockedCharts, used),
    feed: records.map(record => toFeedItem(record, accountId)),
  };
};

/** 鎖定會員資料後檢查剩餘次數，抽獎紀錄、入帳與流水帳在同一個資料庫交易中寫入 */
export const drawLottery = async (
  accountId: string,
  payload: unknown,
  now = new Date(),
  pickPoints: PickPoints = pickRandomPoints,
) => {
  const orbId = normalizeOrbId(payload);
  const unlockedCharts = await countUnlockedCosmosFeatures(accountId);
  if (unlockedCharts === 0) throw new HttpError(403, "Cosmos chart is not unlocked.");

  const total = unlockedCharts * LOTTERY_DRAWS_PER_CHART;

  return transaction(async (tx) => {
    const profile = await requireLockedProfile(tx, accountId);
    const used = await lotteryModel.countByAccount(accountId, tx);
    if (used >= total) throw new HttpError(429, "Free draws are used up.");

    const points = pickPoints(LOTTERY_PRIZE_RANGE);
    const record: LotteryDrawRecord = {
      id: randomUUID(),
      accountId,
      name: maskMemberName(profile.name),
      orbId,
      points,
      createdAt: now.toISOString(),
    };
    await lotteryModel.insert(tx, record);
    const balance = await applyPointChange(tx, accountId, profile.points, points, {
      description: `幸運抽獎獲得 ${points} 點`,
      referenceId: `lottery:${record.id}`,
      createdAt: record.createdAt,
    });

    return {
      id: record.id,
      points,
      balance,
      quota: toQuota(unlockedCharts, used + 1),
      entry: toFeedItem(record, accountId),
    };
  });
};
