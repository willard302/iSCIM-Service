import type { Request, Response, NextFunction } from "express";
import { HttpError } from "../utils/httpError.js";

/**
 * 錯誤回應格式依 tsm-static-2.0 的 API 契約 1.2：`{ statusCode, statusMessage, message, data? }`。
 * 保留 `success: false` 供既有的內容與圖表 API 呼叫端相容。非預期的 5xx 不回傳內部訊息。
 */
export const errorHandler = (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const error = err instanceof Error ? err : new Error("Internal Server Error");
  const statusCode = typeof err === "object" && err !== null && "statusCode" in err
    && typeof err.statusCode === "number"
    ? err.statusCode
    : 500;
  const isUnexpected = statusCode >= 500 && !(err instanceof HttpError);
  const message = isUnexpected ? "Internal Server Error" : error.message;

  if (isUnexpected) console.error("[errorHandler]", error);

  res.status(statusCode).json({
    success: false,
    statusCode,
    statusMessage: message,
    message,
    ...(err instanceof HttpError && err.data !== undefined ? { data: err.data } : {}),
    stack: process.env.NODE_ENV === "production" ? undefined : error.stack
  });
};
