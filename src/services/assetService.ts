import { HttpError } from "../utils/httpError.js";
import { findAvatar } from "./avatarService.js";

/**
 * 公開素材 `/api/assets/:bucket/*`：頭像由資料庫讀取，其他 bucket 代理既有 Supabase Storage 的公開網址（不需金鑰）。
 * 規則與前端專案原本的 `server/repositories/fileRepository.ts` 相同。
 */
const AVATAR_BUCKET = "avatar";
const STORAGE_BUCKET_HOSTS: Record<string, string> = {
  five_elements: "jkcabaimigxlmfnmdzbr.supabase.co",
  music_custom: "jkcabaimigxlmfnmdzbr.supabase.co",
  music_default: "jkcabaimigxlmfnmdzbr.supabase.co",
  numbers: "jkcabaimigxlmfnmdzbr.supabase.co",
};
const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REQUEST_TIMEOUT_MS = 30_000;

export type AssetResult =
  | { kind: "file"; contentType: string; data: Uint8Array }
  | { kind: "remote"; response: Response };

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

export const getPublicAsset = async (bucket: string, segments: string[], range?: string): Promise<AssetResult> => {
  if (bucket !== AVATAR_BUCKET && !STORAGE_BUCKET_HOSTS[bucket]) throw notFound();
  assertSafeSegments(segments);

  if (bucket === AVATAR_BUCKET) {
    const [accountId] = segments;
    if (segments.length !== 1 || !accountId || !USER_ID_PATTERN.test(accountId)) throw notFound();
    const avatar = await findAvatar(accountId);
    if (!avatar) throw notFound();
    return { kind: "file", contentType: avatar.contentType, data: avatar.data };
  }

  const encodedPath = segments.map(segment => encodeURIComponent(segment)).join("/");
  let response: Response;
  try {
    response = await fetch(`https://${STORAGE_BUCKET_HOSTS[bucket]}/storage/v1/object/public/${bucket}/${encodedPath}`, {
      ...(range ? { headers: { range } } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(502, "Unable to retrieve asset.");
  }

  if (!response.ok && response.status !== 206) {
    throw response.status === 404 ? notFound() : new HttpError(502, "Unable to retrieve asset.");
  }
  return { kind: "remote", response };
};
