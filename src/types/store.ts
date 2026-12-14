import type { UserLevel } from "./user.js";

/** 與前端專案 `app/types/store.ts`、`app/types/points.ts`、`app/types/lottery.ts`、`app/types/goldList.ts` 相同形狀（只列出使用的欄位） */

export interface MembershipPurchaseButton {
  action: "purchase";
  planId: string;
  price: number;
  durationDays?: number;
  rewardPoints?: number;
  iapProductId?: string;
}

export interface MembershipItem {
  level: Exclude<UserLevel, "guest">;
  /** `referralRewardCap` 有值代表此等級符合分享回饋資格，數值為累計回饋上限（艾點數） */
  benefits: { referralRewardCap?: number }[];
  buttons: (MembershipPurchaseButton | { action: "signup" | "questionnaire" })[];
}

export interface PointPack {
  id: string;
  title: string;
  points: number;
  bonus?: number;
  price: number;
  iapProductId?: string;
}

export interface StoreServiceFeature {
  id: string;
  cardIds: string[];
  qualifications: string[] | null;
  points: number;
}

export interface StoreServiceCatalog {
  numberFeatures: StoreServiceFeature[];
  fiveElementFeatures: StoreServiceFeature[];
  /** `durationDays` 為解鎖後的有效天數，到期後需重新解鎖 */
  musicTherapy: { key: string; priceAmount: number; durationDays: number; qualifications: string[] } | null;
}

export interface StoreServiceUnlockStatus {
  featureIds: string[];
  /** 限期服務的到期時間（ISO 8601），key 為服務 ID；永久解鎖的服務不列出 */
  expiresAt: Record<string, string>;
}

export type IapStore = "app_store" | "play_store";

/** 向商店查得的一次性購買；各商店的回應形狀只在各自的 client 內 */
export interface IapStoreTransaction {
  store: IapStore;
  /** Apple transaction ID、Google order ID（測試購買沒有 order ID 時為 purchase token 雜湊） */
  transactionId: string;
  productId: string;
  /** 購買時 App 帶入的會員 ID（Apple appAccountToken、Google obfuscatedAccountId），小寫；未帶入為 null */
  accountToken: string | null;
  status: "purchased" | "pending" | "revoked";
  purchasedAt: string;
  sandbox: boolean;
}

export interface StorePurchaseResponse {
  orderNumber: string;
  points: number;
  rewardPoints: number;
  balance: number;
  level: UserLevel;
  levelExpiresAt?: string;
  createdAt: string;
}

export type CurrencyTransaction =
  | { type: "point_pack"; amount: number; store: IapStore; createdAt: string; points: number }
  | { type: "membership"; amount: number; store: IapStore; createdAt: string; level: MembershipItem["level"] };

export type PointTransactionType = "transfer_in" | "transfer_out" | "purchase" | "service_unlock" | "referral_reward" | "other";

export interface PointTransferRecipient {
  email: string;
  memberCode: string;
  name: string;
  avatar: string;
}

export type LotteryOrbId = "crown" | "heart" | "solar" | "sacral" | "rose" | "galaxy";

export interface LotteryQuota {
  unlockedCharts: number;
  total: number;
  remaining: number;
}

export interface LotteryFeedItem {
  id: string;
  name: string;
  orbId: string;
  points: number;
  mine: boolean;
  createdAt: string;
}

export interface GoldListMember {
  id: number | string;
  name: string;
  avatar?: string;
  level?: string;
  gender?: "male" | "female" | "other";
  birthDate?: string;
  birthTime?: string;
  uncertainTime?: boolean;
  country?: string;
  city?: string;
  location?: string;
  coords?: string;
  tags?: Array<{ label: string; colorType?: string } | string>;
  unlockedFeatureIds?: string[];
  joinedAt?: string;
  status?: string;
}
