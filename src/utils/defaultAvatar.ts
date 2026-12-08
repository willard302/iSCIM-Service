const AVATAR_BACKGROUND = "#6c5580";

const escapeXml = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll("\"", "&quot;");

/** 拉丁字母姓名取前兩個單字的首字母（例如 Contract Tester → CT），其他語系取第一個字 */
const getInitials = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = [...(words[0] ?? "")][0] ?? "?";
  if (!/^[a-z]$/i.test(first)) return first;

  return words.slice(0, 2).map(word => [...word][0] ?? "").join("").toUpperCase();
};

/** 依姓名產生預設頭像（SVG data URI），不經過任何外部服務 */
export const buildDefaultAvatar = (name: string) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">`
    + `<rect width="128" height="128" fill="${AVATAR_BACKGROUND}"/>`
    + `<text x="50%" y="50%" dy=".35em" text-anchor="middle" fill="#fff" `
    + `font-family="system-ui, -apple-system, 'PingFang TC', 'Noto Sans TC', sans-serif" font-size="52">`
    + `${escapeXml(getInitials(name))}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
};
