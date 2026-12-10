import type { Request, Response } from "express";
import {
  getCalculatedNumberCards,
  getFiveElementsCards,
  getGoldListMemberAnalysis,
  getOwnNumberCards,
  getTodayNumberCards,
} from "../services/advancedCardsService.js";
import { getCurrentUser, requireMinimumLevel } from "../services/authService.js";
import { getNumberHoroscopeImages, getNumberProfileMetrics } from "../services/contentService.js";
import { calculateNumberMetrics, getCurrentHoroscopeHistory } from "../services/numbersService.js";
import { HttpError } from "../utils/httpError.js";

/** 數字與五行（契約 4.3、4.4）：與前端專案 `/api/numbers/*`、`/api/cosmos/*` 相同的契約 */

/** 登入者本人的數字指標（目前為 demo 資料） */
export const getNumberProfile = async (_req: Request, res: Response) => {
  res.json(await getNumberProfileMetrics());
};

/** 命盤與脈輪圖（目前為 demo 資料，所有人相同） */
export const getHoroscopeImages = async (_req: Request, res: Response) => {
  res.json(await getNumberHoroscopeImages());
};

export const getHoroscopeHistory = async (req: Request, res: Response) => {
  res.json(await getCurrentHoroscopeHistory(req.query as Record<string, unknown>));
};

export const postNumberCalculation = async (req: Request, res: Response) => {
  res.json(await calculateNumberMetrics(req.body));
};

export const getNumberCards = async (req: Request, res: Response) => {
  res.json(await getOwnNumberCards(await getCurrentUser({ req, res })));
};

export const getTodayCards = async (req: Request, res: Response) => {
  res.json(await getTodayNumberCards(req.query.date));
};

export const postCalculatedCards = async (req: Request, res: Response) => {
  res.json(await getCalculatedNumberCards(req.body));
};

export const getFiveElementsCardList = async (req: Request, res: Response) => {
  res.json(await getFiveElementsCards(await getCurrentUser({ req, res }), req.query.scope));
};

/** 黃金名單成員的進階分析卡片，限黃金會員以上 */
export const getMemberAnalysis = async (req: Request, res: Response) => {
  const owner = await requireMinimumLevel({ req, res }, "gold");
  const memberId = String(req.params.memberId ?? "").trim();
  if (!memberId) throw new HttpError(400, "Member is required.");
  res.json(await getGoldListMemberAnalysis(String(owner.id), memberId));
};
