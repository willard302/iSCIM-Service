import { query, type Queryable } from "../database/db.js";
import { serviceUnlockModel } from "../models/pointsModel.js";
import type { StoreServiceCatalog } from "../types/store.js";
import { getStoreServices } from "./contentService.js";

/** 會員為自己解鎖的服務 ID（cosmos 分析圖與音樂療癒） */
export const findOwnUnlockedFeatureIds = async (accountId: string): Promise<string[]> => (
  (await serviceUnlockModel.findByAccount(accountId)).filter(record => record.memberId === null).map(record => record.featureId)
);

/** 會員為黃金名單成員解鎖的服務，依成員 ID 分組 */
export const findMemberUnlockedFeatureIds = async (accountId: string, tx: Queryable = { query }) => {
  const byMember = new Map<string, string[]>();
  for (const record of await serviceUnlockModel.findByAccount(accountId, tx)) {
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
