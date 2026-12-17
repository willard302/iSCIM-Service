/**
 * 可安全顯示的點陣圖格式。SVG 等向量或文件格式可內嵌腳本，若被直接開啟會在提供它的網域執行，
 * 因此會員上傳的圖片一律只接受點陣圖。
 */
export const RASTER_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

export type RasterImageType = typeof RASTER_IMAGE_TYPES[number];

const startsWith = (data: Uint8Array, bytes: readonly number[], offset = 0) => (
  data.length >= offset + bytes.length && bytes.every((byte, index) => data[offset + index] === byte)
);

const ascii = (text: string) => Array.from(text, char => char.charCodeAt(0));

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const GIF87_SIGNATURE = ascii("GIF87a");
const GIF89_SIGNATURE = ascii("GIF89a");
const RIFF_SIGNATURE = ascii("RIFF");
const WEBP_SIGNATURE = ascii("WEBP");

/** 依檔案開頭的位元組判斷格式（不信任用戶端宣告的類型）；不是支援的點陣圖時回傳 null */
export const detectRasterImageType = (data: Uint8Array): RasterImageType | null => {
  if (startsWith(data, PNG_SIGNATURE)) return "image/png";
  if (startsWith(data, JPEG_SIGNATURE)) return "image/jpeg";
  if (startsWith(data, GIF87_SIGNATURE) || startsWith(data, GIF89_SIGNATURE)) return "image/gif";
  if (startsWith(data, RIFF_SIGNATURE) && startsWith(data, WEBP_SIGNATURE, 8)) return "image/webp";
  return null;
};

export const isRasterImageType = (value: string): value is RasterImageType => (
  (RASTER_IMAGE_TYPES as readonly string[]).includes(value)
);
