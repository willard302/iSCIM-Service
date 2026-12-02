import * as chartsModel from "../models/chartsModel.js";
import type { DemoChart } from "../types/chart.js";

export const toDemoChartUrl = (scope: string, category: string, fileName: string) =>
  `/api/charts/${encodeURIComponent(scope)}/${encodeURIComponent(category)}/${encodeURIComponent(fileName)}`;

const toGoldListChartUrl = (memberId: string, category: string, fileName: string) =>
  `/api/charts/gold-list/${encodeURIComponent(memberId)}/${encodeURIComponent(category)}/${encodeURIComponent(fileName)}`;

export const listDemoCharts = async (): Promise<DemoChart[]> => {
  const images = await chartsModel.list();

  return images.map(({ scope, memberId, category, fileName }) => ({
    scope,
    ...(memberId ? { memberId } : {}),
    category,
    fileName,
    url: memberId
      ? toGoldListChartUrl(memberId, category, fileName)
      : toDemoChartUrl(scope, category, fileName),
  }));
};

export const getDemoChart = async (
  scope: string,
  category: string,
  fileName: string,
  memberId?: string,
): Promise<string | null> => {
  const image = await chartsModel.get(scope, category, fileName, memberId);
  return image?.filePath ?? null;
};
