import type { NumberCalculateRequest, NumberHoroscopeHistoryRecord } from "../types/cosmos.js";
import type { User, UserLevel } from "../types/user.js";
import { diffDays, getUtcToday, isIsoDate } from "../utils/date.js";
import { HttpError } from "../utils/httpError.js";
import { hasMinimumLevel } from "./authService.js";
import { getNumberCurrentHoroscopeHistory, getNumberHoroscopeImages, getNumberProfileMetrics } from "./contentService.js";

/** 規則與前端專案原本的 `server/services/numbers.ts` 相同（數字指標目前為 demo 資料） */

const TIME_RULE = /^([01]\d|2[0-3]):[0-5]\d$/;
const GENDERS: readonly string[] = ["male", "female", "other"];
const HISTORY_PAGE_SIZE = 10;

export const parseCalculateRequest = (payload: unknown): NumberCalculateRequest => {
  if (!payload || typeof payload !== "object") throw new HttpError(400, "Calculation data is required.");

  const { birthDate, birthTime, name, gender } = payload as Record<string, unknown>;
  if (!isIsoDate(birthDate)) throw new HttpError(400, "Birth date must be YYYY-MM-DD.");
  // 各時區的當地日期最多比 UTC 多一天
  if (diffDays(birthDate, getUtcToday()) > 1) throw new HttpError(400, "Birth date is in the future.");
  if (birthTime !== undefined && (typeof birthTime !== "string" || !TIME_RULE.test(birthTime))) {
    throw new HttpError(400, "Birth time must be HH:mm.");
  }
  if (gender !== undefined && gender !== "" && !GENDERS.includes(gender as string)) {
    throw new HttpError(400, "Gender must be male, female or other.");
  }

  return {
    birthDate,
    ...(birthTime ? { birthTime } : {}),
    ...(typeof name === "string" && name.trim() ? { name: name.trim() } : {}),
    ...(gender ? { gender: gender as NonNullable<NumberCalculateRequest["gender"]> } : {}),
  };
};

/** 依輸入資料計算數字指標，供今日（以當日為生日）與試算使用；目前回傳 demo 指標並帶入輸入的生日 */
export const calculateNumberMetrics = async (payload: unknown) => {
  const input = parseCalculateRequest(payload);
  return { ...await getNumberProfileMetrics() as Record<string, unknown>, birthday: input.birthDate };
};

/** 流年命盤為高級會員方案的贈送項目 */
export const CURRENT_HOROSCOPE_LEVEL: UserLevel = "premium";

export const getHoroscopeImagesFor = async (user: User) => {
  const images = await getNumberHoroscopeImages() as { solar: Record<string, unknown>; lunar: Record<string, unknown> };
  if (hasMinimumLevel(user.level, CURRENT_HOROSCOPE_LEVEL)) return images;
  const { current: _current, ...solar } = images.solar;
  return { ...images, solar };
};

/** 流年命盤歷史紀錄，由新到舊每頁 10 筆。Query `date?`（YYYY-MM-DD）篩選單日、`offset?` 為起始位置 */
export const getCurrentHoroscopeHistory = async (query: Record<string, unknown>) => {
  const { date: queryDate, offset: offsetValue } = query;
  let date: string | undefined;

  if (queryDate !== undefined) {
    if (!isIsoDate(queryDate)) throw new HttpError(400, "Date must be YYYY-MM-DD.");
    date = queryDate;
  }

  let offset = 0;
  if (offsetValue !== undefined) {
    if (typeof offsetValue !== "string" || !/^\d+$/.test(offsetValue)) throw new HttpError(400, "Offset must be a non-negative integer.");
    offset = Number(offsetValue);
    if (!Number.isSafeInteger(offset)) throw new HttpError(400, "Offset is out of range.");
  }

  const matchingRecords = (await getNumberCurrentHoroscopeHistory() as NumberHoroscopeHistoryRecord[])
    .filter(record => date === undefined || record.date === date)
    .sort((left, right) => right.date.localeCompare(left.date) || right.id.localeCompare(left.id));
  const records = matchingRecords.slice(offset, offset + HISTORY_PAGE_SIZE);
  const nextOffset = offset + records.length;

  return { records, hasMore: nextOffset < matchingRecords.length, nextOffset };
};
