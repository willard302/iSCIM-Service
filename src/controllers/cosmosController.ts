import type { Request, Response } from "express";
import {
  getCalculatedNumberCards,
  getFiveElementsCards,
  getGoldListMemberAnalysis,
  getOwnNumberCards,
  getTodayNumberCards,
} from "../services/advancedCardsService.js";
import { getCurrentUser, requireMinimumLevel } from "../services/authService.js";
import { getNumberProfileMetrics } from "../services/contentService.js";
import {
  calculateNumberMetrics,
  CURRENT_HOROSCOPE_LEVEL,
  getCurrentHoroscopeHistory,
  getHoroscopeImagesFor,
} from "../services/numbersService.js";
import { HttpError } from "../utils/httpError.js";

/** 數字與五行（契約 4.3、4.4）：與前端專案 `/api/numbers/*`、`/api/cosmos/*` 相同的契約 */

/** 登入者本人的數字指標（目前為 demo 資料） */
export const getNumberProfile = async (_req: Request, res: Response) => {
  res.json(await getNumberProfileMetrics());
};

/** 命盤與脈輪圖（目前為 demo 資料，所有人相同）；流年命盤為高級會員以上的贈送項目，等級不足時不回傳 */
export const getHoroscopeImages = async (req: Request, res: Response) => {
  res.json(await getHoroscopeImagesFor(await getCurrentUser({ req, res })));
};

/** 流年命盤歷史，限高級會員以上 */
export const getHoroscopeHistory = async (req: Request, res: Response) => {
  await requireMinimumLevel({ req, res }, CURRENT_HOROSCOPE_LEVEL);
  res.json(await getCurrentHoroscopeHistory(req.query as Record<string, unknown>));
};

export const postNumberCalculation = async (req: Request, res: Response) => {
  res.json(await calculateNumberMetrics(req.body));
};

export const getNumberCards = async (req: Request, res: Response) => {
  res.json(await getOwnNumberCards(await getCurrentUser({ req, res })));
};

export const getTodayCards = async (req: Request, res: Response) => {
  res.json(await getTodayNumberCards(await getCurrentUser({ req, res }), req.query.date));
};

export const postCalculatedCards = async (req: Request, res: Response) => {
  res.json(await getCalculatedNumberCards(await getCurrentUser({ req, res }), req.body));
};

export const getFiveElementsCardList = async (req: Request, res: Response) => {
  res.json(await getFiveElementsCards(await getCurrentUser({ req, res }), req.query.scope));
};

/** 黃金名單成員的進階分析卡片，限黃金會員以上 */
export const getMemberAnalysis = async (req: Request, res: Response) => {
  const owner = await requireMinimumLevel({ req, res }, "gold");
  const memberId = String(req.params.memberId ?? "").trim();
  if (!memberId) throw new HttpError(400, "Member is required.");
  res.json(await getGoldListMemberAnalysis(owner, memberId));
};
