/** Demo 靜態圖的分析對象資料夾：今日、試算、demo 會員本人、黃金名單 */
export type DemoChartScope = "today" | "calculation" | "demo-user-01" | "gold-list";

export interface ChartImageFile {
  scope: DemoChartScope;
  memberId?: string;
  category: string;
  fileName: string;
  filePath: string;
}

export interface DemoChart {
  scope: DemoChartScope;
  memberId?: string;
  category: string;
  fileName: string;
  url: string;
}

/** 分析圖表的主題資料夾 */
export type ChartCategory = "numbers" | "five-elements";

/** 分析對象：會員本人、今日、試算、黃金名單成員（demo 期間所有帳號依分析對象共用同一組素材） */
export type ChartSubject = "self" | "today" | "calculation" | "gold-list-member";
