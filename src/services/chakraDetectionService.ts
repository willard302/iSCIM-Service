import { randomUUID } from "node:crypto";
import { transaction } from "../database/db.js";
import { chakraDetectionModel, chakraEnergyDetectionModel } from "../models/chakraDetectionModel.js";
import {
  CHAKRA_KEYS,
  CHAKRA_SELF_SUBJECT_ID,
  ENERGY_DETECTION_CHART_IDS,
  FIVE_ELEMENT_KEYS,
  HEAVENLY_STEM_KEYS,
  MERIDIAN_KEYS,
  type ChakraDetectionOverview,
  type ChakraDetectionResult,
  type ChakraEnergyStatus,
  type DetectionQuota,
  type EnergyChartDetectionRecord,
  type EnergyChartId,
  type EnergyDetectionOverview,
} from "../types/chakraDetection.js";
import { HttpError } from "../utils/httpError.js";
import { findListedMember } from "./goldListService.js";
import { DAY_MS, requireLockedProfile, startOfTaiwanDay } from "./pointLedger.js";

/** 規則與前端專案 `server/services/chakraDetection.ts`、`chakraEnergyDetection.ts` 相同（契約 4.13） */

export const CHAKRA_DETECTION_COOLDOWN_MINUTES = 9;
export const CHAKRA_DETECTION_DAILY_LIMIT = 3;
export const CHAKRA_ENERGY_DETECTION_COOLDOWN_MINUTES = 3;

const HISTORY_LIMIT = 20;
const ENERGY_BASELINE = 100;
const MINUTE_MS = 60 * 1000;
const energyChartIdSet = new Set<string>(ENERGY_DETECTION_CHART_IDS);

export interface ChakraDetectionSample {
  voice: Uint8Array;
  photo: Uint8Array;
}

const randomBetween = (minimum: number, maximum: number) => minimum + Math.random() * (maximum - minimum);
const randomInteger = (minimum: number, maximum: number) => Math.floor(randomBetween(minimum, maximum + 1));

const keyOfHighest = <T extends string>(items: Array<{ key: T }>, valueOf: (index: number) => number): T => {
  let highestIndex = 0;
  items.forEach((_item, index) => {
    if (valueOf(index) > valueOf(highestIndex)) highestIndex = index;
  });
  return items[highestIndex]!.key;
};

const resolveEnergyStatus = (activityIndex: number): ChakraEnergyStatus => {
  if (activityIndex >= ENERGY_BASELINE + 15) return "vigorous";
  if (activityIndex <= ENERGY_BASELINE - 15) return "resting";
  return "balanced";
};

const createFiveElements = () => {
  const weights = FIVE_ELEMENT_KEYS.map(() => randomBetween(1, 4));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const items = FIVE_ELEMENT_KEYS.map((key, index) => ({ key, percent: Math.floor((weights[index]! / total) * 100) }));

  // 無條件捨去後的餘數補回占比最高的元素，確保總和為 100
  const remainder = 100 - items.reduce((sum, item) => sum + item.percent, 0);
  const dominant = items.find(item => item.key === keyOfHighest(items, index => items[index]!.percent))!;
  dominant.percent += remainder;
  return items;
};

// 測試版分析：正式演算法上線前以隨機數產生結果，屆時只替換此函式並改用 sample 計算。
const analyzeSample = (_sample: ChakraDetectionSample): Omit<ChakraDetectionResult, "id" | "subjectId" | "completedAt"> => {
  const activityIndex = randomInteger(60, 160);
  const chakras = CHAKRA_KEYS.map(key => ({ key, value: Math.round(randomBetween(1, 4) * 10) / 10 }));
  const fiveElements = createFiveElements();
  const stems = HEAVENLY_STEM_KEYS.map(key => ({ key, value: randomInteger(20, 100) }));
  const meridians = MERIDIAN_KEYS.map(key => ({
    key,
    score: Math.random() < 0.2 ? -randomInteger(20, 60) : randomInteger(45, 90),
  }));
  const dominantStems = [...stems]
    .sort((a, b) => b.value - a.value)
    .slice(0, 2)
    .map(stem => stem.key)
    .sort((a, b) => HEAVENLY_STEM_KEYS.indexOf(a) - HEAVENLY_STEM_KEYS.indexOf(b));

  return {
    energyRatio: {
      baseline: ENERGY_BASELINE,
      baseEnergy: randomInteger(40, 100),
      activityIndex,
      deltaPercent: activityIndex - ENERGY_BASELINE,
      status: resolveEnergyStatus(activityIndex),
    },
    chakras,
    peakChakra: keyOfHighest(chakras, index => chakras[index]!.value),
    fiveElements,
    dominantElement: keyOfHighest(fiveElements, index => fiveElements[index]!.percent),
    stems,
    dominantStems,
    meridians,
  };
};

/** 冷卻與每日額度；`dailyLimit` 為 null 時不限次數 */
export const buildDetectionQuota = (
  records: Array<{ completedAt: string }>,
  now: Date,
  policy: { cooldownMinutes?: number; dailyLimit?: number | null } = {},
): DetectionQuota => {
  const cooldownMinutes = policy.cooldownMinutes ?? CHAKRA_DETECTION_COOLDOWN_MINUTES;
  const dailyLimit = policy.dailyLimit === undefined ? CHAKRA_DETECTION_DAILY_LIMIT : policy.dailyLimit;
  const dayStart = startOfTaiwanDay(now);
  const completedTimes = records.map(record => new Date(record.completedAt).getTime());
  const usedToday = completedTimes.filter(time => time >= dayStart).length;
  const lastCompleted = completedTimes.length > 0 ? Math.max(...completedTimes) : null;

  let nextAvailable: number | null = null;
  if (dailyLimit !== null && usedToday >= dailyLimit) {
    nextAvailable = dayStart + DAY_MS;
  } else if (lastCompleted !== null) {
    const cooldownEnd = lastCompleted + cooldownMinutes * MINUTE_MS;
    nextAvailable = cooldownEnd > now.getTime() ? cooldownEnd : null;
  }

  return {
    cooldownMinutes,
    dailyLimit,
    usedToday,
    nextAvailableAt: nextAvailable === null ? null : new Date(nextAvailable).toISOString(),
  };
};

const buildOverview = (records: ChakraDetectionResult[], now: Date): ChakraDetectionOverview => {
  const history = records.slice(0, HISTORY_LIMIT);
  return { latest: history[0] ?? null, history, quota: buildDetectionQuota(records, now), serverTime: now.toISOString() };
};

export const normalizeSubjectId = (value: unknown) => (
  typeof value === "string" && value.trim() ? value.trim() : CHAKRA_SELF_SUBJECT_ID
);

// 檢測對象只能是本人，或擁有者黃金名單內的成員
const assertSubjectOwnership = async (accountId: string, subjectId: string) => {
  if (subjectId === CHAKRA_SELF_SUBJECT_ID) return;
  if (!await findListedMember(accountId, subjectId)) throw new HttpError(404, "Detection subject not found.");
};

export const getChakraDetectionOverview = async (accountId: string, subjectId: string) => {
  await assertSubjectOwnership(accountId, subjectId);
  return buildOverview(await chakraDetectionModel.findBySubject(accountId, subjectId), new Date());
};

/** 鎖定會員資料後檢查額度，避免並行請求超用 */
export const createChakraDetection = async (accountId: string, subjectId: string, sample: ChakraDetectionSample) => {
  await assertSubjectOwnership(accountId, subjectId);

  return transaction(async (tx) => {
    await requireLockedProfile(tx, accountId);
    const now = new Date();
    const records = await chakraDetectionModel.findBySubject(accountId, subjectId, tx);
    const quota = buildDetectionQuota(records, now);
    if (quota.nextAvailableAt !== null) {
      throw new HttpError(429, "Chakra detection is not available yet.", { quota });
    }

    const record: ChakraDetectionResult = { id: randomUUID(), subjectId, completedAt: now.toISOString(), ...analyzeSample(sample) };
    await chakraDetectionModel.insert(tx, accountId, record);
    return buildOverview([record, ...records], now);
  });
};

// ---- 能量圖檢測 ----

const buildEnergyChartQuota = (records: EnergyChartDetectionRecord[], chartId: EnergyChartId, now: Date) => buildDetectionQuota(
  records.filter(record => record.chartId === chartId),
  now,
  { cooldownMinutes: CHAKRA_ENERGY_DETECTION_COOLDOWN_MINUTES, dailyLimit: null },
);

const buildEnergyOverview = (records: EnergyChartDetectionRecord[], now: Date): EnergyDetectionOverview => ({
  charts: ENERGY_DETECTION_CHART_IDS.map(chartId => ({
    chartId,
    history: records.filter(record => record.chartId === chartId).slice(0, HISTORY_LIMIT),
    quota: buildEnergyChartQuota(records, chartId, now),
  })),
  serverTime: now.toISOString(),
});

const createEnergyRecord = (subjectId: string, chartId: EnergyChartId, now: Date): EnergyChartDetectionRecord => ({
  id: randomUUID(),
  subjectId,
  chartId,
  completedAt: now.toISOString(),
  analysis: null,
});

export const getEnergyDetectionOverview = async (accountId: string, subjectId: string) => {
  await assertSubjectOwnership(accountId, subjectId);
  return buildEnergyOverview(await chakraEnergyDetectionModel.findBySubject(accountId, subjectId), new Date());
};

/** 當日完成脈輪檢測後，一次啟動今天尚未檢測的所有能量圖 */
const startEnergyDetection = async (accountId: string, subjectId: string) => transaction(async (tx) => {
  await requireLockedProfile(tx, accountId);
  const now = new Date();
  const chakraRecords = await chakraDetectionModel.findBySubject(accountId, subjectId, tx);
  const energyRecords = await chakraEnergyDetectionModel.findBySubject(accountId, subjectId, tx);

  if (buildDetectionQuota(chakraRecords, now).usedToday === 0) {
    throw new HttpError(409, "A chakra detection is required before starting today’s energy detection.");
  }

  const chartIdsToCreate = ENERGY_DETECTION_CHART_IDS.filter(chartId => buildEnergyChartQuota(energyRecords, chartId, now).usedToday === 0);
  const unavailableChart = chartIdsToCreate
    .map(chartId => ({ chartId, quota: buildEnergyChartQuota(energyRecords, chartId, now) }))
    .find(item => item.quota.nextAvailableAt !== null);
  if (unavailableChart) throw new HttpError(429, "An energy chart is not available yet.", unavailableChart);

  for (const chartId of chartIdsToCreate) {
    const record = createEnergyRecord(subjectId, chartId, now);
    await chakraEnergyDetectionModel.insert(tx, accountId, record);
    energyRecords.unshift(record);
  }
  return buildEnergyOverview(energyRecords, now);
});

/** 啟動後重新檢測指定的能量圖 */
const redetectEnergyCharts = async (accountId: string, subjectId: string, chartIds: EnergyChartId[]) => transaction(async (tx) => {
  await requireLockedProfile(tx, accountId);
  const now = new Date();
  const records = await chakraEnergyDetectionModel.findBySubject(accountId, subjectId, tx);

  const activationCompleted = ENERGY_DETECTION_CHART_IDS.every(chartId => buildEnergyChartQuota(records, chartId, now).usedToday > 0);
  if (!activationCompleted) {
    throw new HttpError(409, "Energy detection must be activated before re-detecting a chart.");
  }

  for (const chartId of chartIds) {
    const quota = buildEnergyChartQuota(records, chartId, now);
    if (quota.nextAvailableAt !== null) {
      throw new HttpError(429, "This energy chart is not available yet.", { chartId, quota });
    }
  }

  for (const chartId of chartIds) {
    const record = createEnergyRecord(subjectId, chartId, now);
    await chakraEnergyDetectionModel.insert(tx, accountId, record);
    records.unshift(record);
  }
  return buildEnergyOverview(records, now);
});

const isEnergyChartId = (chartId: unknown): chartId is EnergyChartId => typeof chartId === "string" && energyChartIdSet.has(chartId);

/** Body `{ subjectId?, action: 'activate' }` 或 `{ subjectId?, action?: 'redetect', chartIds }` */
export const createEnergyDetections = async (accountId: string, body: unknown) => {
  const { subjectId: rawSubjectId, action, chartIds } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const subjectId = normalizeSubjectId(rawSubjectId);

  if (action === "activate") {
    await assertSubjectOwnership(accountId, subjectId);
    return startEnergyDetection(accountId, subjectId);
  }
  if (action !== undefined && action !== "redetect") {
    throw new HttpError(400, "A valid energy detection action is required.");
  }
  if (
    !Array.isArray(chartIds)
    || chartIds.length === 0
    || chartIds.length > ENERGY_DETECTION_CHART_IDS.length
    || !chartIds.every(isEnergyChartId)
  ) {
    throw new HttpError(400, "Valid energy chart IDs are required.");
  }

  await assertSubjectOwnership(accountId, subjectId);
  if (new Set(chartIds).size !== chartIds.length) {
    throw new HttpError(400, "At least one unique energy chart is required.");
  }
  return redetectEnergyCharts(accountId, subjectId, chartIds);
};
