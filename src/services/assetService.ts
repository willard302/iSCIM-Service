import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { HttpError } from "../utils/httpError.js";
import { findAvatar, findAvatarUpdatedAt } from "./avatarService.js";

/**
 * 公開素材 `/api/assets/:bucket/*`：頭像由資料庫讀取；音樂讀取專案內的 `public/music/{bucket}`，
 * 沒有的檔案與其他 bucket 代理既有 Supabase Storage 的公開網址（不需金鑰）。
 * 規則與前端專案原本的 `server/repositories/fileRepository.ts` 相同。
 */
const AVATAR_BUCKET = "avatar";
const MUSIC_DIRECTORY = new URL("../../public/music/", import.meta.url);
const MUSIC_BUCKETS = new Set(["music_custom", "music_default"]);
const STORAGE_BUCKET_HOSTS: Record<string, string> = {
  five_elements: "jkcabaimigxlmfnmdzbr.supabase.co",
  music_custom: "jkcabaimigxlmfnmdzbr.supabase.co",
  music_default: "jkcabaimigxlmfnmdzbr.supabase.co",
  numbers: "jkcabaimigxlmfnmdzbr.supabase.co",
};
const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** 等待上游開始回應的時間上限，不含傳輸內容：音樂會隨播放進度慢慢讀取，整段傳輸可能遠超過 30 秒 */
const RESPONSE_TIMEOUT_MS = 30_000;

/** 只在收到回應 header 前限時的 fetch；`AbortSignal.timeout` 會連同傳輸中的內容一起中斷，不適用於串流 */
const fetchWithResponseTimeout = async (url: string, init: RequestInit) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RESPONSE_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

export type AssetResult =
  | { kind: "file"; contentType: string; data: Uint8Array; headers: Record<string, string> }
  /** 專案內的檔案，由 Express 的 sendFile 處理 Range 與條件式請求 */
  | { kind: "local"; filePath: string; cacheControl: string }
  | { kind: "not-modified"; headers: Record<string, string> }
  | { kind: "remote"; response: Response };

/** 請求中與快取相關的資訊 */
export interface AssetRequest {
  range?: string | undefined;
  /** 網址的 `v` 參數 */
  version?: string | undefined;
  ifNoneMatch?: string | undefined;
  ifModifiedSince?: string | undefined;
}

// 網址帶有目前版本時內容固定，可長期快取；舊版本或未帶版本的網址維持原本的 1 小時
const VERSIONED_CACHE_CONTROL = "public, max-age=31536000, immutable";
const UNVERSIONED_CACHE_CONTROL = "public, max-age=3600";
// 音樂網址沒有版本：更換內容時須改用新檔名，否則裝置最久 30 天仍播放舊檔
const MUSIC_CACHE_CONTROL = "public, max-age=2592000";

const toAvatarHeaders = (updatedAt: Date, version: string | undefined) => ({
  ETag: `"${updatedAt.getTime()}"`,
  "Last-Modified": updatedAt.toUTCString(),
  "Cache-Control": version === String(updatedAt.getTime()) ? VERSIONED_CACHE_CONTROL : UNVERSIONED_CACHE_CONTROL,
});

/** 用戶端的快取是否仍為最新；有 If-None-Match 時只看它（RFC 9110），Last-Modified 只精確到秒 */
const isNotModified = (request: AssetRequest, updatedAt: Date) => {
  if (request.ifNoneMatch) {
    const etag = `"${updatedAt.getTime()}"`;
    return request.ifNoneMatch.split(",").some(tag => {
      const value = tag.trim();
      return value === "*" || value.replace(/^W\//, "") === etag;
    });
  }
  if (request.ifModifiedSince) {
    const since = Date.parse(request.ifModifiedSince);
    return Number.isFinite(since) && Math.floor(updatedAt.getTime() / 1000) * 1000 <= since;
  }
  return false;
};

/**
 * 頭像：條件式請求只查上傳時間，未變更時回 304，不必從資料庫讀出圖檔。
 * 回應的 ETag 與快取時間以讀出圖檔時的上傳時間計算，避免與內容不一致
 */
const getAvatarAsset = async (accountId: string, request: AssetRequest): Promise<AssetResult> => {
  if (request.ifNoneMatch || request.ifModifiedSince) {
    const updatedAt = await findAvatarUpdatedAt(accountId);
    if (!updatedAt) throw notFound();
    if (isNotModified(request, updatedAt)) return { kind: "not-modified", headers: toAvatarHeaders(updatedAt, request.version) };
  }

  const avatar = await findAvatar(accountId);
  if (!avatar) throw notFound();
  return {
    kind: "file",
    contentType: avatar.contentType,
    data: avatar.data,
    headers: toAvatarHeaders(avatar.updatedAt, request.version),
  };
};

const notFound = () => new HttpError(404, "Asset not found.");

/** 路徑段已由 Express 解碼；拒絕空段、`.`、`..` 與控制字元 */
const assertSafeSegments = (segments: string[]) => {
  if (
    segments.length === 0
    || segments.some(segment => !segment || segment === "." || segment === ".." || /[\\\u0000-\u001f]/.test(segment))
  ) {
    throw new HttpError(400, "Invalid asset path.");
  }
};

/** 專案內的音樂檔，只有一層；檔名含 `/`（由 `%2F` 解碼而來）時不視為本機檔案。不存在時回傳 null */
const findMusicFile = async (bucket: string, segments: string[]): Promise<string | null> => {
  const [fileName] = segments;
  if (!MUSIC_BUCKETS.has(bucket) || segments.length !== 1 || !fileName || fileName.includes("/")) return null;
  const filePath = fileURLToPath(new URL(`${bucket}/${encodeURIComponent(fileName)}`, MUSIC_DIRECTORY));
  const stats = await stat(filePath).catch(() => null);
  return stats?.isFile() ? filePath : null;
};

export const getPublicAsset = async (bucket: string, segments: string[], request: AssetRequest = {}): Promise<AssetResult> => {
  if (bucket !== AVATAR_BUCKET && !STORAGE_BUCKET_HOSTS[bucket]) throw notFound();
  assertSafeSegments(segments);

  if (bucket === AVATAR_BUCKET) {
    const [accountId] = segments;
    if (segments.length !== 1 || !accountId || !USER_ID_PATTERN.test(accountId)) throw notFound();
    return getAvatarAsset(accountId, request);
  }

  const musicFile = await findMusicFile(bucket, segments);
  if (musicFile) return { kind: "local", filePath: musicFile, cacheControl: MUSIC_CACHE_CONTROL };

  const encodedPath = segments.map(segment => encodeURIComponent(segment)).join("/");
  let response: Response;
  try {
    response = await fetchWithResponseTimeout(`https://${STORAGE_BUCKET_HOSTS[bucket]}/storage/v1/object/public/${bucket}/${encodedPath}`, {
      ...(request.range ? { headers: { range: request.range } } : {}),
    });
  } catch {
    throw new HttpError(502, "Unable to retrieve asset.");
  }

  if (!response.ok && response.status !== 206) {
    throw response.status === 404 ? notFound() : new HttpError(502, "Unable to retrieve asset.");
  }
  return { kind: "remote", response };
};
