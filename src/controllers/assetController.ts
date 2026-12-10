import { Readable } from "node:stream";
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
  const asset = await getPublicAsset(String(req.params.bucket ?? ""), segments, req.get("range"));

  if (asset.kind === "file") {
    res.set({ "Content-Type": asset.contentType, "Cache-Control": "public, max-age=3600" });
    res.send(Buffer.from(asset.data));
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
  Readable.fromWeb(response.body as NodeReadableStream).pipe(res);
};
