import { readdir } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChartCategory, ChartImageFile, ChartSubject, DemoChartScope } from "../types/chart.js";

/**
 * Demo 靜態圖：`public/charts/{scope}/{category}/{fileName}`。
 * scope 為分析對象（今日、試算、demo 會員本人），category 為主題（numbers、five-elements）。
 */
const chartsDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "../../public/charts");
const supportedExtensions = new Set([".jpg", ".jpeg", ".png", ".webp"]);
/** 黃金名單圖檔放在 demo 會員資料夾下：`public/charts/demo-user-01/gold-list/{memberId}/{category}/{fileName}` */
const GOLD_LIST_OWNER = "demo-user-01";
const GOLD_LIST_FOLDER = "gold-list";
const goldListDirectory = resolve(chartsDirectory, GOLD_LIST_OWNER, GOLD_LIST_FOLDER);

export const DEMO_CHART_SCOPES: readonly DemoChartScope[] = ["today", "calculation", "demo-user-01", "gold-list"];

export const isDemoChartScope = (value: unknown): value is DemoChartScope =>
  DEMO_CHART_SCOPES.includes(value as DemoChartScope);

export const CHART_CATEGORIES: readonly ChartCategory[] = ["numbers", "five-elements"];

export const isChartCategory = (value: unknown): value is ChartCategory =>
  CHART_CATEGORIES.includes(value as ChartCategory);

/** 黃金名單成員共用的 demo 素材 */
const GOLD_LIST_DEMO_MEMBER = "demo-member-01";

const readEntries = async (path: string) => {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch {
    return [];
  }
};

export const listCategory = async (scope: DemoChartScope, category: string): Promise<ChartImageFile[]> => {
  const categoryPath = resolve(chartsDirectory, scope, category);
  return (await readEntries(categoryPath))
    .filter((file) => file.isFile() && supportedExtensions.has(extname(file.name).toLowerCase()))
    .map((file) => ({ scope, category, fileName: file.name, filePath: resolve(categoryPath, file.name) }))
    .sort((first, second) => first.fileName.localeCompare(second.fileName));
};

const listGoldListCategory = async (memberId: string, category: string): Promise<ChartImageFile[]> => {
  const members = await readEntries(goldListDirectory);
  if (!members.some((entry) => entry.isDirectory() && entry.name === memberId)) return [];

  const memberPath = resolve(goldListDirectory, memberId);
  const categories = await readEntries(memberPath);
  if (!categories.some((entry) => entry.isDirectory() && entry.name === category)) return [];

  const categoryPath = resolve(memberPath, category);
  return (await readEntries(categoryPath))
    .filter((file) => file.isFile() && supportedExtensions.has(extname(file.name).toLowerCase()))
    .map((file): ChartImageFile => ({
      scope: "gold-list",
      memberId,
      category,
      fileName: file.name,
      filePath: resolve(categoryPath, file.name),
    }))
    .sort((first, second) => first.fileName.localeCompare(second.fileName));
};

export const list = async (): Promise<ChartImageFile[]> => {
  const images: ChartImageFile[] = [];
  for (const scope of DEMO_CHART_SCOPES.filter((item) => item !== "gold-list")) {
    const categories = (await readEntries(resolve(chartsDirectory, scope)))
      .filter((entry) => entry.isDirectory() && !(scope === GOLD_LIST_OWNER && entry.name === GOLD_LIST_FOLDER))
      .map((entry) => entry.name)
      .sort();
    for (const category of categories) images.push(...await listCategory(scope, category));
  }

  const members = (await readEntries(goldListDirectory))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const memberId of members) {
    const categories = (await readEntries(resolve(goldListDirectory, memberId)))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const category of categories) images.push(...await listGoldListCategory(memberId, category));
  }
  return images;
};

/** 只回傳實際列在資料夾中的檔案，參數不會被當成路徑使用 */
export const get = async (
  scope: string,
  category: string,
  fileName: string,
  memberId?: string,
): Promise<ChartImageFile | null> => {
  if (scope === "gold-list") {
    if (!memberId) return null;
    return (await listGoldListCategory(memberId, category)).find((image) => image.fileName === fileName) ?? null;
  }
  if (!isDemoChartScope(scope)) return null;
  const categories = (await readEntries(resolve(chartsDirectory, scope)))
    .filter((entry) => entry.isDirectory() && !(scope === GOLD_LIST_OWNER && entry.name === GOLD_LIST_FOLDER));
  if (!categories.some((entry) => entry.name === category)) return null;
  return (await listCategory(scope, category)).find((image) => image.fileName === fileName) ?? null;
};

/**
 * 分析對象對應的 demo 素材（所有帳號共用，對應關係只定義在這裡）：
 * 本人 → `demo-user-01`、今日 → `today`、試算 → `calculation`、黃金名單成員 → `demo-user-01/gold-list/demo-member-01`
 */
export const listSubjectCharts = (subject: ChartSubject, category: ChartCategory): Promise<ChartImageFile[]> => {
  switch (subject) {
    case "self":
      return listCategory(GOLD_LIST_OWNER, category);
    case "today":
    case "calculation":
      return listCategory(subject, category);
    case "gold-list-member":
      return listGoldListCategory(GOLD_LIST_DEMO_MEMBER, category);
  }
};

/** 只回傳實際列在素材資料夾中的檔案，檔名不會被當成路徑使用 */
export const findSubjectChart = async (
  subject: ChartSubject,
  category: ChartCategory,
  fileName: string,
): Promise<ChartImageFile | null> =>
  (await listSubjectCharts(subject, category)).find((image) => image.fileName === fileName) ?? null;
