import type { CookieOptions, Request, Response } from "express";
import { isInternalRequest } from "../middlewares/internalKey.js";

/** 認證流程需同時讀取 request 與寫入 cookie，service 以此傳遞 */
export interface HttpContext {
  req: Request;
  res: Response;
}

/** Render 等平台在 proxy 後方，以 X-Forwarded-Proto 判斷原始協定 */
const getProtocol = (req: Request) => req.get("x-forwarded-proto")?.split(",")[0]?.trim() || req.protocol;

export const isHttps = (req: Request) => getProtocol(req) === "https";

/** 前端專案 server 轉送時以 `X-Frontend-Origin` 帶入前端網址；只接受 http(s) 的 origin */
const readFrontendOrigin = (req: Request) => {
  const value = req.get("x-frontend-origin")?.trim();
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
};

/**
 * 本次請求的網址 origin，供產生 OAuth 回呼網址與（未設定 `SITE_URL` 時）信件連結。
 * 前端專案 server 轉送的請求（帶內部金鑰）使用其 `X-Frontend-Origin`：不用 X-Forwarded-Host，
 * 因為部署平台的 proxy 可能改寫它。此 header 可由用戶端偽造（可被用來讓重設密碼信指向他人網站），
 * 因此沒有正確金鑰時一律忽略
 */
export const getRequestOrigin = (req: Request) => {
  const frontendOrigin = isInternalRequest(req) ? readFrontendOrigin(req) : null;
  return frontendOrigin ?? `${getProtocol(req)}://${req.get("host") || "localhost"}`;
};

export const readCookie = (req: Request, name: string): string | undefined => {
  for (const part of (req.get("cookie") ?? "").split(";")) {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex === -1 || part.slice(0, separatorIndex).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separatorIndex + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
};

/** httpOnly、SameSite=Lax、Path=/，HTTPS 時加 Secure；`maxAgeSeconds` 省略時為瀏覽器關閉即失效 */
export const setCookie = (ctx: HttpContext, name: string, value: string, maxAgeSeconds?: number) => {
  const options: CookieOptions = {
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: isHttps(ctx.req),
  };
  if (maxAgeSeconds !== undefined) options.maxAge = maxAgeSeconds * 1000;
  ctx.res.cookie(name, value, options);
};

export const clearCookie = (ctx: HttpContext, name: string) => {
  ctx.res.clearCookie(name, { path: "/" });
};

/** 取得 `Authorization: Bearer` 的 access token */
export const getBearerToken = (req: Request): string | null => (
  req.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null
);

/** App（原生平台）以 token 認證，不讀寫 cookie；`/api/auth/token/*` 由路由設定 `res.locals.authMode` */
export const isTokenMode = ({ req, res }: HttpContext) => (
  res.locals.authMode === "token"
  || Boolean(getBearerToken(req))
  || req.get("x-auth-mode") === "token"
);
