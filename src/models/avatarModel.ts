import { isUuid, query } from "../database/db.js";

export interface AvatarFile {
  contentType: string;
  data: Uint8Array;
}

/** 會員上傳的頭像圖檔，每位會員一張 */
export const avatarModel = {
  async find(accountId: string): Promise<AvatarFile | null> {
    if (!isUuid(accountId)) return null;
    const { rows: [row] } = await query<{ content_type: string; data: Uint8Array }>(
      "SELECT content_type, data FROM avatars WHERE account_id = $1",
      [accountId],
    );
    return row ? { contentType: row.content_type, data: row.data } : null;
  },

  async upsert(accountId: string, file: AvatarFile) {
    await query(
      `INSERT INTO avatars (account_id, content_type, data) VALUES ($1, $2, $3)
       ON CONFLICT (account_id) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, updated_at = now()`,
      [accountId, file.contentType, Buffer.from(file.data)],
    );
  },

  async remove(accountId: string) {
    if (!isUuid(accountId)) return;
    await query("DELETE FROM avatars WHERE account_id = $1", [accountId]);
  },
};
