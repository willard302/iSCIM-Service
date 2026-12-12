import type { Request, Response } from "express";
import {
  deleteUserCharts,
  findChartFile,
  getCalculationCharts,
  getTodayCharts,
  upsertUserCharts,
} from "../services/numberChartsService.js";
import { isSignedNumberChart } from "../services/advancedCardsService.js";
import { toChartUrl } from "../services/numberChartSetService.js";
import { verifyChartSignature } from "../utils/chartSignature.js";
import { HttpError } from "../utils/httpError.js";

// Express 5 會把 async handler 拋出的錯誤交給 errorHandler，不需 try/catch

export const getToday = async (req: Request, res: Response) => {
  res.status(200).json({ success: true, result: await getTodayCharts(req.params.date, req.query.cardIds) });
};

export const createCalculation = async (req: Request, res: Response) => {
  res.status(200).json({ success: true, result: await getCalculationCharts(req.body) });
};

export const upsertUser = async (req: Request, res: Response) => {
  res.status(200).json({ success: true, result: await upsertUserCharts(req.params.userId, req.body) });
};

export const deleteUser = async (req: Request, res: Response) => {
  await deleteUserCharts(req.params.userId);
  res.status(204).end();
};

/**
 * 會員本人的圖卡組含付費圖，需卡片 API 發出的簽章網址；今日與試算的圖卡組只有限定會員等級的圖需要簽章，其餘公開。
 * 同一個網址的內容不會改變（會員資料變更時圖卡組 ID 也會改變）。
 */
export const getChartFile = async (req: Request, res: Response) => {
  const setId = String(req.params.setId ?? "");
  const fileName = String(req.params.fileName ?? "");

  let cacheControl = "public, max-age=86400, immutable";
  if (await isSignedNumberChart(setId, fileName)) {
    const remaining = verifyChartSignature(toChartUrl(setId, fileName), req.query.exp, req.query.sig);
    if (!remaining) throw new HttpError(403, "Chart link is invalid or expired.");
    cacheControl = `private, max-age=${remaining}`;
  }

  const filePath = await findChartFile(setId, fileName);
  if (!filePath) {
    return res.status(404).json({ success: false, error: "Chart image not found" });
  }
  res.sendFile(filePath, { headers: { "Cache-Control": cacheControl } });
};
