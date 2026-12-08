import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { HttpError } from "../utils/httpError.js";

const INTERNAL_KEY_HEADER = "x-internal-api-key";

/**
 * 是否為前端專案（tsm-static-2.0）server 發出、帶正確共用金鑰（`INTERNAL_API_KEY`）的請求。
 * 只有這類請求才信任其轉送的使用者來源 IP（`X-Client-IP`）與網域（`X-Frontend-Origin`）。
 */
export const isInternalRequest = (req: Request) => {
  const apiKey = process.env.INTERNAL_API_KEY;
  if (!apiKey) return false;

  const provided = Buffer.from(req.get(INTERNAL_KEY_HEADER) ?? "");
  const expected = Buffer.from(apiKey);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
};

/**
 * `/api/internal` 只給前端專案的 server 呼叫（server-to-server），須帶 `X-Internal-Api-Key`。
 * 未設定 `INTERNAL_API_KEY` 時：正式環境一律拒絕，本機開發不檢查。
 */
export const requireInternalApiKey = (req: Request, _res: Response, next: NextFunction) => {
  if (!process.env.INTERNAL_API_KEY) {
    if (process.env.NODE_ENV === "production") return next(new HttpError(503, "Internal API key is not configured."));
    return next();
  }

  if (!isInternalRequest(req)) return next(new HttpError(401, "Unauthorized"));
  next();
};
