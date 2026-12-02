import type { Request, Response, NextFunction } from "express";
import { getDemoChart, listDemoCharts } from "../services/chartsService.js";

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
