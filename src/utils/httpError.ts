/** 帶有 HTTP 狀態碼的錯誤，由 middlewares/error.ts 轉為回應；`data` 會原樣放進回應的 `data` 欄位 */
export class HttpError extends Error {
  constructor(public readonly statusCode: number, message: string, public readonly data?: unknown) {
    super(message);
    this.name = "HttpError";
  }
}
