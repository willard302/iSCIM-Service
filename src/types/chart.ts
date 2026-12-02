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
