/** 與前端專案 `app/types/cosmos.ts` 相同形狀（只列出使用的欄位） */

import type { UserLevel } from "./user.js";

export type AdvancedCardScope = "self" | "today" | "calculation";

export type CosmosFeatureTheme = "numbers" | "five_elements";

export interface AdvancedCard {
  id: string;
  imageUrl?: string;
  /** 只有 crash_hesitation 卡片且已解鎖時才有值 */
  crashHesitation?: unknown;
  permission?: boolean;
  /** 目錄設定：會員等級達到此等級即贈送，未設定為一般會員；不對外回傳 */
  minLevel?: UserLevel;
  /** 因會員等級不足而鎖住時的所需等級 */
  requiredLevel?: UserLevel;
  [key: string]: unknown;
}

/** `POST /api/numbers/calculate` 的 request */
export interface NumberCalculateRequest {
  /** YYYY-MM-DD */
  birthDate: string;
  /** HH:mm，未知時省略 */
  birthTime?: string;
  name?: string;
  gender?: "male" | "female" | "other";
}

export interface NumberHoroscopeHistoryRecord {
  id: string;
  date: string;
  [key: string]: unknown;
}
