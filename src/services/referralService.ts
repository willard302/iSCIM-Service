import type { Queryable } from "../database/db.js";
import { pointTransactionModel } from "../models/pointsModel.js";
import { profileModel, type ProfileRecord } from "../models/profileModel.js";
import type { MembershipItem } from "../types/store.js";
import type { UserLevel } from "../types/user.js";
import { hasMinimumLevel } from "./authService.js";
import { getMemberships } from "./contentService.js";
import { applyPointChange } from "./pointLedger.js";
import { resolveMemberLevel } from "./profileService.js";

/**
 * 分享回饋：被推薦的會員購買會員方案時，上層推薦人依方案的回饋艾點數取得一定比例。
 * 規則與商城「回饋規則」相同（比例同前端專案 `app/constants/storeMembership.ts`）：
 * - 第一層（直接推薦人）20%、第二層（推薦人的推薦人）10%，無條件捨去
 * - 只適用於低於或同等推薦人自身等級的方案
 * - 累計回饋不超過推薦人目前等級的回饋上限；沒有上限的等級（一般、進階）不符資格
 */
const TIER_PERCENTS = [20, 10] as const;

/** 點數流水帳 `reference_id` 的前綴，累計上限與交易類型依此判斷 */
export const REFERRAL_REFERENCE_PREFIX = "referral:";

/** 由近到遠的推薦人 ID；推薦碼不存在或循環時停止 */
export const findReferrerIds = async (buyer: ProfileRecord): Promise<string[]> => {
  const ids: string[] = [];
  let code = buyer.referrerCode;
  while (code && ids.length < TIER_PERCENTS.length) {
    const referrer = await profileModel.findByInviteCode(code.trim().toUpperCase());
    if (!referrer || referrer.id === buyer.id || ids.includes(referrer.id)) break;
    ids.push(referrer.id);
    code = referrer.referrerCode;
  }
  return ids;
};

const getRewardCap = async (level: UserLevel) => {
  const card = (await getMemberships() as MembershipItem[]).find(item => item.level === level);
  return card?.benefits.find(benefit => benefit.referralRewardCap !== undefined)?.referralRewardCap ?? 0;
};

interface ReferralPurchase {
  purchaseKey: string;
  level: UserLevel;
  rewardPoints: number;
}

/** 在入帳交易中發放回饋；`referrers` 為已鎖定的推薦人，順序為第一層、第二層（已刪除帳號者為 null） */
export const grantReferralRewards = async (
  tx: Queryable,
  referrers: (ProfileRecord | null)[],
  purchase: ReferralPurchase,
  now: Date,
) => {
  for (const [index, referrer] of referrers.entries()) {
    if (!referrer) continue;
    const level = resolveMemberLevel(referrer, now).level;
    if (!hasMinimumLevel(level, purchase.level)) continue;

    const earned = await pointTransactionModel.sumAbsoluteAmountSince(
      tx, referrer.id, REFERRAL_REFERENCE_PREFIX, new Date(0).toISOString(),
    );
    const reward = Math.min(
      Math.floor(purchase.rewardPoints * TIER_PERCENTS[index]! / 100),
      await getRewardCap(level) - earned,
    );
    if (reward <= 0) continue;

    await applyPointChange(tx, referrer.id, referrer.points, reward, {
      description: `分享回饋第 ${index + 1} 層 ${reward} 點`,
      referenceId: `${REFERRAL_REFERENCE_PREFIX}${index + 1}:${purchase.purchaseKey}`,
      createdAt: now.toISOString(),
    });
  }
};
