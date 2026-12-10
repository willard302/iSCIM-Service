import type { Request, Response, NextFunction } from "express";
import { findFiveElementsChartAccess, isAdvancedCardScope } from "../services/advancedCardsService.js";
import { getDemoChart, listDemoCharts } from "../services/chartsService.js";
import type { AdvancedCardScope } from "../types/cosmos.js";
import { verifyChartSignature } from "../utils/chartSignature.js";
import { HttpError } from "../utils/httpError.js";

export const getCharts = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const charts = await listDemoCharts();
    res.status(200).json({
      success: true,
      result: charts
    });
  } catch (error) {
    next(error);
  }
};

export const getChartImage = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { scope, memberId, category, fileName } = req.params;
    if (!category || !fileName) {
      return res.status(400).json({
        success: false,
        error: "Chart scope, category and file name are required"
      });
    }

    let filePath: string | null;
    if (memberId) {
      filePath = await getDemoChart("gold-list", category, fileName, memberId);
    } else if (scope) {
      filePath = await getDemoChart(scope, category, fileName);
    } else {
      return res.status(400).json({
        success: false,
        error: "Chart scope, category and file name are required"
      });
    }

    if (!filePath) {
      return res.status(404).json({
        success: false,
        error: "Chart image not found"
      });
    }

    res.sendFile(filePath);
  } catch (error) {
    next(error);
  }
};

/** 卡片 scope 對應的 demo 圖資料夾（本人目前為 demo 會員 demo-user-01，尚未依出生資料產生） */
const FIVE_ELEMENTS_FOLDERS: Record<AdvancedCardScope, string> = {
  self: "demo-user-01",
  today: "today",
  calculation: "calculation",
};

/** 任一免費卡片使用的圖可公開取得；只被付費卡片使用的圖需卡片 API 發出的簽章網址；沒有卡片使用的圖 404 */
export const getFiveElementsChart = async (req: Request, res: Response) => {
  const scope = String(req.params.scope ?? "");
  const fileName = String(req.params.fileName ?? "");
  if (!isAdvancedCardScope(scope)) throw new HttpError(404, "Chart not found.");

  const path = `/api/charts/five-elements/${scope}/${encodeURIComponent(fileName)}`;
  const access = await findFiveElementsChartAccess(path);
  if (!access) throw new HttpError(404, "Chart not found.");

  let cacheControl = "public, max-age=3600";
  if (access === "signed") {
    const remaining = verifyChartSignature(path, req.query.exp, req.query.sig);
    if (!remaining) throw new HttpError(403, "Chart link is invalid or expired.");
    cacheControl = `private, max-age=${remaining}`;
  }

  const filePath = await getDemoChart(FIVE_ELEMENTS_FOLDERS[scope], "five-elements", fileName);
  if (!filePath) throw new HttpError(404, "Chart not found.");
  res.sendFile(filePath, { headers: { "Cache-Control": cacheControl } });
};
