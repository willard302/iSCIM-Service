import { query, type Queryable } from "../database/db.js";
import { serviceUnlockModel } from "../models/pointsModel.js";
import type { StoreServiceCatalog, StoreServiceUnlockStatus } from "../types/store.js";
import { getStoreServices } from "./contentService.js";

const findOwnUnlocks = async (accountId: string) => (
  (await serviceUnlockModel.findActiveByAccount(accountId)).filter(record => record.memberId === null)
);

/** 會員為自己解鎖且仍有效的服務 ID（cosmos 分析圖與音樂療癒） */
export const findOwnUnlockedFeatureIds = async (accountId: string): Promise<string[]> => (
  (await findOwnUnlocks(accountId)).map(record => record.featureId)
);

/** 會員為自己解鎖的服務與限期服務的到期時間 */
export const getOwnUnlockStatus = async (accountId: string): Promise<StoreServiceUnlockStatus> => {
  const unlocks = await findOwnUnlocks(accountId);
  return {
    featureIds: unlocks.map(unlock => unlock.featureId),
    expiresAt: Object.fromEntries(unlocks.flatMap(({ featureId, expiresAt }) => (expiresAt ? [[featureId, expiresAt]] : []))),
  };
};

/** 音樂療法付費版是否仍在有效期內 */
export const hasMusicTherapyAccess = async (accountId: string) => {
  const { musicTherapy } = await getStoreServices() as StoreServiceCatalog;
  return musicTherapy !== null && (await findOwnUnlockedFeatureIds(accountId)).includes(musicTherapy.key);
};

/** 會員為黃金名單成員解鎖的服務，依成員 ID 分組 */
export const findMemberUnlockedFeatureIds = async (accountId: string, tx: Queryable = { query }) => {
  const byMember = new Map<string, string[]>();
  for (const record of await serviceUnlockModel.findActiveByAccount(accountId, tx)) {
    if (record.memberId === null) continue;
    byMember.set(record.memberId, [...(byMember.get(record.memberId) ?? []), record.featureId]);
  }
  return byMember;
};

/** 會員為自己解鎖的 cosmos 分析圖數量（抽獎次數依此計算，不含音樂療癒） */
export const countUnlockedCosmosFeatures = async (accountId: string) => {
  const catalog = await getStoreServices() as StoreServiceCatalog;
  const cosmosFeatureIds = new Set([...catalog.numberFeatures, ...catalog.fiveElementFeatures].map(feature => feature.id));
  return (await findOwnUnlockedFeatureIds(accountId)).filter(id => cosmosFeatureIds.has(id)).length;
};
