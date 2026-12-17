import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Request, Response } from "express";
import { getPublicAsset } from "../services/assetService.js";

/** 代理遠端素材時帶回的 header（含影音的 Range 回應） */
const PASSTHROUGH_HEADERS = [
  "content-type", "content-length", "content-range", "accept-ranges", "cache-control", "etag", "last-modified",
] as const;

export const getAsset = async (req: Request, res: Response) => {
  const assetPath = req.params.assetPath as unknown;
  const segments = Array.isArray(assetPath) ? assetPath.map(String) : [String(assetPath ?? "")];
  const version = typeof req.query.v === "string" ? req.query.v : undefined;
  const asset = await getPublicAsset(String(req.params.bucket ?? ""), segments, {
    range: req.get("range"),
    version,
    ifNoneMatch: req.get("if-none-match"),
    ifModifiedSince: req.get("if-modified-since"),
  });

  if (asset.kind === "not-modified") {
    res.status(304).set(asset.headers).end();
    return;
  }

  if (asset.kind === "file") {
    res.set({ ...asset.headers, "Content-Type": asset.contentType });
    res.send(Buffer.from(asset.data));
    return;
  }

  if (asset.kind === "local") {
    res.sendFile(asset.filePath, { headers: { "Cache-Control": asset.cacheControl } });
    return;
  }

  const { response } = asset;
  res.status(response.status);
  for (const name of PASSTHROUGH_HEADERS) {
    // fetch 已解壓縮 body，原本的 content-length 是壓縮後的長度
    if (name === "content-length" && response.headers.has("content-encoding")) continue;
    const value = response.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  if (!response.body) {
    res.end();
    return;
  }
  // pipeline 會處理兩端的錯誤並一併關閉：使用 pipe 時，上游中斷的錯誤沒有人處理，會讓整個行程結束
  try {
    await pipeline(Readable.fromWeb(response.body as NodeReadableStream), res);
  } catch (error) {
    // 使用者切歌或離開頁面會提早關閉連線，屬正常情況；header 已送出，無法再改為錯誤回應
    if ((error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE") {
      console.error("[getAsset] Asset stream failed:", error);
    }
  }
};
