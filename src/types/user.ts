/** 對應前端 tsm-static-2.0 的 `app/types/user.ts` 與 `app/types/auth.ts`，形狀需與 API 契約一致 */

export type UserLevel = "guest" | "free" | "advanced" | "premium" | "gold" | "gold_plus" | "platinum" | "diamond";

export type SocialProvider = "google" | "apple";

/** 各社群平台綁定的帳號信箱，未綁定為 null */
export type LinkedAccounts = Record<SocialProvider, string | null>;

export type Gender = "male" | "female" | "other";

export interface Tag {
  label: string;
  colorType?: string;
}

export interface User {
  id?: string;
  name: string;
  avatar: string;
  level: UserLevel;
  levelExpiresAt?: string;
  email?: string;
  hasPassword?: boolean;
  linkedAccounts?: LinkedAccounts;
  inviteCode?: string;
  phone?: string;
  points?: number;
  birthCityId?: string;
  birthCityName?: string;
  birthCountryCode?: string;
  birthGeo?: { lat: string; lng: string };
  birthday?: string;
  gender?: Gender;
  tags?: Tag[];
  createdAt?: string;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  /** accessToken 到期時間，Unix 秒數 */
  expiresAt: number;
}

export interface EmailConfirmationStatus {
  email: string;
  retryAfterSeconds: number;
}

/** 會員等級由低到高，與前端專案 `app/constants/user.ts` 的 ROLE_ORDER 相同 */
export const ROLE_ORDER: readonly UserLevel[] = [
  "guest", "free", "advanced", "premium", "gold", "gold_plus", "platinum", "diamond",
];

export const GENDER_TO_DB: Record<Gender, number> = { male: 1, female: 2, other: 3 };

export const GENDER_FROM_DB: Record<number, Gender> = { 1: "male", 2: "female", 3: "other" };
