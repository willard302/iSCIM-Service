import { randomUUID } from "node:crypto";
import { transaction } from "../database/db.js";
import { serviceUnlockModel, type MemberBirthSnapshot } from "../models/pointsModel.js";
import type { StoreServiceCatalog } from "../types/store.js";
import type { User } from "../types/user.js";
import { HttpError } from "../utils/httpError.js";
import { hasMinimumLevel } from "./authService.js";
import { getStoreServices } from "./contentService.js";
import { findListedMember, getMemberBirthSnapshot } from "./goldListService.js";
import { applyPointChange, requireLockedProfile } from "./pointLedger.js";

/** 規則與前端專案 `server/services/serviceUnlock.ts` 相同（契約 4.12） */

const MAX_ID_LENGTH = 200;
/** 一次結帳的服務上限，大於目錄的服務數量 */
const MAX_FEATURES_PER_UNLOCK = 50;
const DAY_MS = 86_400_000;

/** 可解鎖的服務；價格與資格一律取自商城目錄，不信任前端 */
interface UnlockableService {
  id: string;
  points: number;
  /** 可購買的會員等級（`<level>_member`）；null 表示不限 */
  qualifications: string[] | null;
  /** 可否替黃金名單成員解鎖：cosmos 分析圖可以，音樂療癒只限本人 */
  memberUnlockable: boolean;
  /** 解鎖後的有效天數；null 為永久 */
  durationDays: number | null;
}

const isId = (value: unknown): value is string => (
  typeof value === "string" && value.trim().length > 0 && value.length <= MAX_ID_LENGTH
);

const normalizePayload = (payload: unknown) => {
  const { featureIds, memberId } = (payload ?? {}) as Record<string, unknown>;

  const isValid = Array.isArray(featureIds)
    && featureIds.length > 0
    && featureIds.length <= MAX_FEATURES_PER_UNLOCK
    && featureIds.every(isId)
    && (memberId === undefined || isId(memberId));
  if (!isValid) throw new HttpError(400, "Services are required.");

  return { featureIds: [...new Set(featureIds as string[])], memberId: memberId as string | undefined };
};

const conflict = (message: string, reason: "insufficient-points" | "already-unlocked") => (
  new HttpError(409, message, { reason })
);

/** 依商城目錄取得每項服務；任一項不存在時整筆結帳 400 */
const resolveServices = async (featureIds: string[]): Promise<UnlockableService[]> => {
  const catalog = await getStoreServices() as StoreServiceCatalog;
  const features = [...catalog.numberFeatures, ...catalog.fiveElementFeatures];

  return featureIds.map((featureId) => {
    const feature = features.find(item => item.id === featureId);
    if (feature) {
      return {
        id: feature.id,
        points: feature.points,
        qualifications: feature.qualifications,
        memberUnlockable: true,
        durationDays: null,
      };
    }
    if (catalog.musicTherapy?.key === featureId) {
      const { priceAmount, qualifications, durationDays } = catalog.musicTherapy;
      return { id: featureId, points: priceAmount, qualifications, memberUnlockable: false, durationDays };
    }
    throw new HttpError(400, "Service not found.");
  });
};

const getExpiresAt = ({ durationDays }: UnlockableService, now: Date) => (
  durationDays === null ? null : new Date(now.getTime() + durationDays * DAY_MS).toISOString()
);

const assertQualified = (user: User, services: UnlockableService[]) => {
  const eligible = services.every(service => !service.qualifications || service.qualifications.includes(`${user.level}_member`));
  if (!eligible) throw new HttpError(403, "Membership level is not eligible for this service.");
};

const assertMemberUnlockAllowed = (user: User, services: UnlockableService[]) => {
  if (!services.every(service => service.memberUnlockable)) {
    throw new HttpError(400, "Service cannot be unlocked for a member.");
  }
  if (!hasMinimumLevel(user.level, "gold")) throw new HttpError(403, "Permission denied.");
};

/**
 * 以 iPoints 一次結帳解鎖一或多項服務：價格、購買資格與成員所有權都由 server 判斷。
 * 帶 `memberId` 時替黃金名單成員解鎖（需黃金會員以上、成員在名單中且已填出生日期），並記錄解鎖時的出生資料。
 * 限期服務到期後可再次解鎖，期限自解鎖當下重新計算；有效期內重複解鎖視為已解鎖。
 * 鎖定會員資料後檢查重複解鎖與餘額，解鎖紀錄、扣點與流水帳在同一個資料庫交易中寫入。
 */
export const unlockServices = async (user: User, payload: unknown, now = new Date()) => {
  const accountId = String(user.id);
  const { featureIds, memberId } = normalizePayload(payload);
  const services = await resolveServices(featureIds);

  assertQualified(user, services);
  if (memberId) assertMemberUnlockAllowed(user, services);

  const points = services.reduce((total, service) => total + service.points, 0);
  const unlockedAt = now.toISOString();

  const balance = await transaction(async (tx) => {
    const profile = await requireLockedProfile(tx, accountId);

    let memberBirth: MemberBirthSnapshot | null = null;
    if (memberId) {
      const member = await findListedMember(accountId, memberId, tx);
      if (!member) throw new HttpError(404, "Gold list member not found.");
      if (!member.birthDate) throw new HttpError(400, "Member birth date is required.");
      memberBirth = getMemberBirthSnapshot(member);
    }

    if (profile.points < points) throw conflict("Insufficient points.", "insufficient-points");
    if (await serviceUnlockModel.hasAnyActive(tx, accountId, featureIds, memberId ?? null)) {
      throw conflict("Service is already unlocked.", "already-unlocked");
    }

    for (const service of services) {
      await serviceUnlockModel.save(tx, {
        accountId,
        featureId: service.id,
        memberId: memberId ?? null,
        memberBirth,
        points: service.points,
        unlockedAt,
        expiresAt: getExpiresAt(service, now),
      });
    }

    return applyPointChange(tx, accountId, profile.points, -points, {
      description: `解鎖服務 ${featureIds.join("、")}${memberId ? `（黃金名單成員 ${memberId}）` : ""}`,
      referenceId: `store:unlock:${randomUUID()}`,
      createdAt: unlockedAt,
    });
  });

  return {
    featureIds,
    ...(memberId ? { memberId } : {}),
    points,
    balance,
    unlockedAt,
  };
};
