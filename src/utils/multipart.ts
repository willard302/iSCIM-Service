import type { Request } from "express";

/** 以 Web 標準的 FormData 解析 express.raw 收到的 multipart body；不是 multipart 時回傳 null */
export const readFormData = async (req: Request) => {
  const contentType = req.headers["content-type"];
  if (!contentType?.startsWith("multipart/form-data") || !Buffer.isBuffer(req.body)) return null;
  try {
    return await new Request("http://localhost", {
      method: "POST",
      headers: { "content-type": contentType },
      body: new Uint8Array(req.body),
    }).formData();
  } catch {
    return null;
  }
};
