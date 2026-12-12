import { transaction, type Queryable } from "../database/db.js";
import { iapTransactionModel } from "../models/pointsModel.js";
import { profileModel, type MembershipUpdate, type ProfileRecord } from "../models/profileModel.js";
import type {
  CurrencyTransaction,
  IapStore,
  IapStoreTransaction,
  MembershipItem,
  MembershipPurchaseButton,
  PointPack,
  StorePurchaseResponse,
} from "../types/store.js";
import { ROLE_ORDER, type User, type UserLevel } from "../types/user.js";
import { HttpError } from "../utils/httpError.js";
import { appStoreClient } from "./appStoreClient.js";
import { getUserById, hasMinimumLevel } from "./authService.js";
import { getMemberships, getPointPacks } from "./contentService.js";
import { googlePlayClient } from "./googlePlayClient.js";
import { applyPointChange, DAY_MS, requireLockedProfile } from "./pointLedger.js";
import { normalizeUserLevel, resolveMemberLevel } from "./profileService.js";
import { findReferrerIds, grantReferralRewards } from "./referralService.js";

/** 規則與前端專案 `server/services/membership.ts`、`storePurchase.ts`、`iapPurchase.ts` 相同（契約 4.11） */

// ---- 會員方案 ----

interface MembershipPlan {
  level: UserLevel;
  /** 自購買日起的有效天數；未設定為終身 */
  durationDays?: number;
  rewardPoints: number;
}

type MemberLevelState = ReturnType<typeof resolveMemberLevel>;

const LIFETIME_ADVANCED: MembershipUpdate = { level: "advanced", levelExpiresAt: null, levelFallback: null };

const toMembership = (profile: ProfileRecord): MembershipUpdate => ({
  level: profile.level,
  levelExpiresAt: profile.levelExpiresAt,
  levelFallback: profile.levelFallback,
});

// 未達方案等級可購買；同等級的限期方案仍有效時可續購
const canPurchasePlan = (current: MemberLevelState, plan: MembershipPlan) => {
  if (!hasMinimumLevel(current.level, plan.level)) return true;
  return current.level === plan.level && current.expiresAt !== null && plan.durationDays !== undefined;
};

const buildPurchasedMembership = (profile: ProfileRecord, current: MemberLevelState, plan: MembershipPlan, now: Date): MembershipUpdate => {
  if (plan.durationDays === undefined) return { level: plan.level, levelExpiresAt: null, levelFallback: null };

  // 續購時自原到期日延長，避免已付費的天數被覆蓋；到期後回到首次購買前的等級
  const renewing = current.level === plan.level && current.expiresAt !== null;
  const startsAt = renewing ? new Date(current.expiresAt!).getTime() : now.getTime();

  return {
    level: plan.level,
    levelExpiresAt: new Date(startsAt + plan.durationDays * DAY_MS).toISOString(),
    levelFallback: renewing ? profile.levelFallback : current.level,
  };
};

const requireUser = async (accountId: string) => {
  const user = await getUserById(accountId);
  if (!user) throw new HttpError(404, "User profile not found.");
  return user;
};

/** 完成問卷即升級為進階會員（終身）；已是進階以上時不會降級 */
export const completeMembershipQuestionnaire = async (accountId: string, now = new Date()): Promise<User> => {
  await transaction(async (tx) => {
    const profile = await requireLockedProfile(tx, accountId);
    const current = resolveMemberLevel(profile, now);

    if (!hasMinimumLevel(current.level, "advanced")) {
      await profileModel.setMembership(tx, accountId, LIFETIME_ADVANCED);
    } else if (current.expiresAt && !hasMinimumLevel(normalizeUserLevel(profile.levelFallback), "advanced")) {
      // 限期方案期間完成問卷：到期後應回到進階會員，而不是購買前的等級
      await profileModel.setMembership(tx, accountId, { ...toMembership(profile), levelFallback: "advanced" });
    }
  });
  return requireUser(accountId);
};

// ---- 商城目錄 ----

const isPurchaseButton = (button: MembershipItem["buttons"][number]): button is MembershipPurchaseButton => (
  button.action === "purchase"
);

/** App 內購買商品 ID 對應的商城目錄項目；`price` 為新台幣售價 */
type IapProduct =
  | { type: "point_pack"; price: number; pack: PointPack }
  | { type: "membership"; price: number; level: MembershipItem["level"]; plan: MembershipPlan };

/** 依 `iapProductId` 查商城目錄；不在目錄中回傳 null */
const findIapProduct = async (productId: string): Promise<IapProduct | null> => {
  const pack = (await getPointPacks() as PointPack[]).find(item => item.iapProductId === productId);
  if (pack) return { type: "point_pack", price: pack.price, pack };

  for (const card of await getMemberships() as MembershipItem[]) {
    // 目錄中出現系統不認得的等級時不可入帳
    if (!ROLE_ORDER.includes(card.level)) continue;
    const button = card.buttons.filter(isPurchaseButton).find(item => item.iapProductId === productId);
    if (button) {
      return {
        type: "membership",
        price: button.price,
        level: card.level,
        plan: {
          level: card.level,
          ...(button.durationDays !== undefined ? { durationDays: button.durationDays } : {}),
          rewardPoints: button.rewardPoints ?? 0,
        },
      };
    }
  }
  return null;
};

// ---- App 內購買 ----

// Google purchase token 可能長達數百字元
const MAX_ID_LENGTH = 2000;

const isId = (value: unknown): value is string => (
  typeof value === "string" && value.trim().length > 0 && value.length <= MAX_ID_LENGTH
);

type IapPurchasePayload =
  | { store: "app_store"; productId: string; transactionId: string }
  | { store: "play_store"; productId: string; purchaseToken: string };

const normalizeIapPayload = (payload: unknown): IapPurchasePayload => {
  const { store, productId, transactionId, purchaseToken } = (payload ?? {}) as Record<string, unknown>;

  if (store === "app_store" && isId(productId) && isId(transactionId)) return { store, productId, transactionId };
  if (store === "play_store" && isId(productId) && isId(purchaseToken)) return { store, productId, purchaseToken };
  throw new HttpError(400, "Store, product and transaction are required.");
};

const findStoreTransaction = (payload: IapPurchasePayload) => (
  payload.store === "app_store"
    ? appStoreClient.findTransaction(payload.transactionId)
    : googlePlayClient.findProductPurchase(payload.productId, payload.purchaseToken)
);

/** 兩個商店的交易 ID 格式不同，加上前綴作為入帳的唯一鍵 */
const toPurchaseKey = (transaction: IapStoreTransaction) => (
  `${transaction.store === "app_store" ? "apple" : "google"}:${transaction.transactionId}`
);

/** 確認交易屬於此會員且已完成付款；不信任 App 送來的內容 */
const assertCreditable = (storeTransaction: IapStoreTransaction | null, productId: string, accountId: string) => {
  if (!storeTransaction) throw new HttpError(404, "Transaction not found.");
  if (storeTransaction.productId !== productId) throw new HttpError(400, "Transaction does not match the product.");
  // 購買時 App 以會員 ID 作為 appAccountToken／obfuscatedAccountId，防止以他人的交易入帳
  if (storeTransaction.accountToken !== accountId.toLowerCase()) {
    throw new HttpError(403, "Transaction belongs to another member.");
  }
  if (storeTransaction.status !== "purchased") throw new HttpError(422, "Purchase is pending, refunded or cancelled.");
  return storeTransaction;
};

const describeCredit = (orderLabel: string, pack: PointPack | null, rewardPoints: number) => {
  const parts = [];
  if (pack) parts.push(`購買點數 ${pack.title} × 1`);
  if (rewardPoints > 0) parts.push(`會員方案回饋 ${rewardPoints} 點`);
  return `${parts.join("，")}（${orderLabel}）`;
};

/** 套用會員方案；等級只升不降，已有等級時 409 */
const applyMembershipPlan = async (tx: Queryable, profile: ProfileRecord, plan: MembershipPlan, now: Date) => {
  const current = resolveMemberLevel(profile, now);
  if (!canPurchasePlan(current, plan)) throw new HttpError(409, "Membership level is already active.");
  return await profileModel.setMembership(tx, profile.id, buildPurchasedMembership(profile, current, plan, now)) ?? profile;
};

/**
 * App 完成商店付款後入帳。交易一律向 Apple／Google 確認，同一筆交易只入帳一次：
 * App 重送（補單、恢復購買）時回 409 與 `reason: 'already-processed'`，App 據此完成商店交易。
 * 沙盒交易同樣入帳：Apple 審核以沙盒帳號在正式版 App 購買。
 * 入帳紀錄、會員等級、點數與流水帳在同一個資料庫交易中寫入；購買會員方案時一併發放推薦人的分享回饋。
 */
export const completeIapPurchase = async (accountId: string, payload: unknown, now = new Date()): Promise<StorePurchaseResponse> => {
  const input = normalizeIapPayload(payload);
  const product = await findIapProduct(input.productId);
  if (!product) throw new HttpError(400, "Product not found.");

  const storeTransaction = assertCreditable(await findStoreTransaction(input), input.productId, accountId);
  const purchaseKey = toPurchaseKey(storeTransaction);
  const createdAt = now.toISOString();

  const buyer = product.type === "membership" ? await profileModel.findById(accountId) : null;
  const referrerIds = buyer ? await findReferrerIds(buyer) : [];

  const result = await transaction(async (tx) => {
    // 依 ID 順序鎖定購買者與推薦人，避免與點數轉讓或其他入帳互相死結；推薦人已刪除帳號時略過
    const locked = new Map<string, ProfileRecord | null>();
    for (const id of [accountId, ...referrerIds].sort()) locked.set(id, await profileModel.lockById(tx, id));
    let profile = locked.get(accountId) ?? await requireLockedProfile(tx, accountId);

    const reserved = await iapTransactionModel.insert(tx, {
      purchaseKey,
      accountId,
      productId: input.productId,
      store: storeTransaction.store,
      price: product.price,
      processedAt: createdAt,
    });
    if (!reserved) throw new HttpError(409, "Purchase has already been processed.", { reason: "already-processed" });

    const pack = product.type === "point_pack" ? product.pack : null;
    const rewardPoints = product.type === "membership" ? product.plan.rewardPoints : 0;
    const points = pack ? pack.points + (pack.bonus ?? 0) : 0;

    if (product.type === "membership") profile = await applyMembershipPlan(tx, profile, product.plan, now);

    const creditAmount = points + rewardPoints;
    const balance = creditAmount > 0
      ? await applyPointChange(tx, accountId, profile.points, creditAmount, {
        description: describeCredit(`App 內購買 ${storeTransaction.transactionId}`, pack, rewardPoints),
        referenceId: `store:iap:${purchaseKey}`,
        createdAt,
      })
      : profile.points;

    if (product.type === "membership") {
      const referrers = referrerIds.map(id => locked.get(id) ?? null);
      await grantReferralRewards(tx, referrers, { purchaseKey, level: product.level, rewardPoints }, now);
    }

    return { profile, points, rewardPoints, balance };
  });

  const membership = resolveMemberLevel(result.profile, now);
  return {
    orderNumber: storeTransaction.transactionId,
    points: result.points,
    rewardPoints: result.rewardPoints,
    balance: result.balance,
    level: membership.level,
    ...(membership.expiresAt ? { levelExpiresAt: membership.expiresAt } : {}),
    createdAt,
  };
};

// ---- 新台幣交易紀錄 ----

const isIapStore = (value: string): value is IapStore => value === "app_store" || value === "play_store";

/** 會員以新台幣付款的紀錄（App 內購買），新到舊；商品已不在目錄中的紀錄無法辨識內容，不列出 */
export const listCurrencyTransactions = async (accountId: string): Promise<CurrencyTransaction[]> => {
  const purchases = await iapTransactionModel.findByAccount(accountId);
  const products = new Map<string, IapProduct | null>();
  for (const productId of new Set(purchases.map(purchase => purchase.productId))) {
    products.set(productId, await findIapProduct(productId));
  }

  return purchases.flatMap((purchase): CurrencyTransaction[] => {
    const product = products.get(purchase.productId);
    if (!product || !isIapStore(purchase.store)) return [];

    // 早期紀錄未保存售價時，以目前目錄售價代替
    const base = { amount: -(purchase.price ?? product.price), store: purchase.store, createdAt: purchase.purchasedAt };
    return [product.type === "point_pack"
      ? { ...base, type: "point_pack", points: product.pack.points + (product.pack.bonus ?? 0) }
      : { ...base, type: "membership", level: product.level }];
  });
};
