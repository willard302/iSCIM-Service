import { isUuid, query } from "../database/db.js";

export interface AvatarFile {
  contentType: string;
  data: Uint8Array;
}

export interface StoredAvatar extends AvatarFile {
  /** 最後上傳時間，作為頭像網址的版本與 ETag */
  updatedAt: Date;
}

/** 會員上傳的頭像圖檔，每位會員一張 */
export const avatarModel = {
  async find(accountId: string): Promise<StoredAvatar | null> {
    if (!isUuid(accountId)) return null;
    const { rows: [row] } = await query<{ content_type: string; data: Uint8Array; updated_at: Date }>(
      "SELECT content_type, data, updated_at FROM avatars WHERE account_id = $1",
      [accountId],
    );
    return row ? { contentType: row.content_type, data: row.data, updatedAt: new Date(row.updated_at) } : null;
  },

  /** 只讀取格式與最後上傳時間、不讀圖檔，供條件式請求（If-None-Match）判斷是否回 304 */
  async findVersion(accountId: string): Promise<{ contentType: string; updatedAt: Date } | null> {
    if (!isUuid(accountId)) return null;
    const { rows: [row] } = await query<{ content_type: string; updated_at: Date }>(
      "SELECT content_type, updated_at FROM avatars WHERE account_id = $1",
      [accountId],
    );
    return row ? { contentType: row.content_type, updatedAt: new Date(row.updated_at) } : null;
  },

  /** 回傳此次上傳的時間 */
  async upsert(accountId: string, file: AvatarFile): Promise<Date> {
    const { rows: [row] } = await query<{ updated_at: Date }>(
      `INSERT INTO avatars (account_id, content_type, data) VALUES ($1, $2, $3)
       ON CONFLICT (account_id) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, updated_at = now()
       RETURNING updated_at`,
      [accountId, file.contentType, Buffer.from(file.data)],
    );
    return new Date(row!.updated_at);
  },

  async remove(accountId: string) {
    if (!isUuid(accountId)) return;
    await query("DELETE FROM avatars WHERE account_id = $1", [accountId]);
  },
};
