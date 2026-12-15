import type { Request, Response, NextFunction } from "express";
import { findSubjectChart, isChartCategory } from "../models/chartsModel.js";
import {
  CHART_CATEGORY_BY_THEME,
  findChartAccess,
  isAdvancedCardScope,
  toSubjectChartPath,
} from "../services/advancedCardsService.js";
import { getDemoChart, listDemoCharts } from "../services/chartsService.js";
import type { ChartSubject } from "../types/chart.js";
import type { CosmosFeatureTheme } from "../types/cosmos.js";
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

/** 分析對象的靜態圖：任一免費卡片使用的圖可公開取得；只被付費卡片使用的圖需卡片 API 發出的簽章網址；沒有卡片使用的圖 404 */
const sendSubjectChart = async (
  req: Request,
  res: Response,
  theme: CosmosFeatureTheme,
  subject: ChartSubject,
  fileName: string,
) => {
  const path = toSubjectChartPath(theme, subject, fileName);
  const access = path ? await findChartAccess(theme, fileName) : null;
  if (!path || !access) throw new HttpError(404, "Chart not found.");

  let cacheControl = "public, max-age=3600";
  if (access === "signed") {
    const remaining = verifyChartSignature(path, req.query.exp, req.query.sig);
    if (!remaining) throw new HttpError(403, "Chart link is invalid or expired.");
    cacheControl = `private, max-age=${remaining}`;
  }

  const image = await findSubjectChart(subject, CHART_CATEGORY_BY_THEME[theme], fileName);
  if (!image) throw new HttpError(404, "Chart not found.");
  res.sendFile(image.filePath, { headers: { "Cache-Control": cacheControl } });
};

/** 五行進階卡片的圖（依卡片 API 的 scope：self／today／calculation） */
export const getFiveElementsChart = async (req: Request, res: Response) => {
  const scope = String(req.params.scope ?? "");
  if (!isAdvancedCardScope(scope)) throw new HttpError(404, "Chart not found.");
  await sendSubjectChart(req, res, "five_elements", scope, String(req.params.fileName ?? ""));
};

/** 黃金名單成員分析卡片的圖（category：numbers／five-elements） */
export const getGoldListMemberChart = async (req: Request, res: Response) => {
  const category = String(req.params.category ?? "");
  if (!isChartCategory(category)) throw new HttpError(404, "Chart not found.");
  const theme = category === "numbers" ? "numbers" : "five_elements";
  await sendSubjectChart(req, res, theme, "gold-list-member", String(req.params.fileName ?? ""));
};
