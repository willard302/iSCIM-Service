import { query, toIsoString } from "../database/db.js";

export type EmailTokenPurpose = "verify-email" | "reset-password";

export interface EmailTokenRecord {
  id: string;
  accountId: string;
  purpose: EmailTokenPurpose;
  /** 寄送時的收件地址；帳號 Email 之後變更時，此信件即失效 */
  email: string;
  /** 連結內 token 的 SHA-256，不保存原文 */
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
}

interface EmailTokenRow {
  id: string;
  account_id: string;
  purpose: EmailTokenPurpose;
  email: string;
  token_hash: string;
  created_at: Date;
  expires_at: Date;
}

const toRecord = (row: EmailTokenRow): EmailTokenRecord => ({
  id: row.id,
  accountId: row.account_id,
  purpose: row.purpose,
  email: row.email,
  tokenHash: row.token_hash,
  createdAt: toIsoString(row.created_at),
  expiresAt: toIsoString(row.expires_at),
});

export const emailTokenModel = {
  /** 建立新 token 並取代同帳號、同用途的舊 token：只有最新一封信的連結有效 */
  async replace(token: EmailTokenRecord): Promise<void> {
    await query(
      `INSERT INTO email_tokens (id, account_id, purpose, email, token_hash, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (account_id, purpose) DO UPDATE SET
         id = EXCLUDED.id,
         email = EXCLUDED.email,
         token_hash = EXCLUDED.token_hash,
         created_at = EXCLUDED.created_at,
         expires_at = EXCLUDED.expires_at`,
      [token.id, token.accountId, token.purpose, token.email, token.tokenHash, token.createdAt, token.expiresAt],
    );
  },

  /** 同帳號、同用途最近一次寄信的時間，用於重寄冷卻 */
  async findLatestCreatedAt(accountId: string, purpose: EmailTokenPurpose): Promise<string | null> {
    const { rows: [row] } = await query<{ created_at: Date }>(
      "SELECT created_at FROM email_tokens WHERE account_id = $1 AND purpose = $2",
      [accountId, purpose],
    );
    return row ? toIsoString(row.created_at) : null;
  },

  /**
   * 刪除已過期的 token，回傳刪除筆數。token 有效期（至少 1 小時）遠長於重寄冷卻（60 秒），
   * 刪除過期 token 不影響 `findLatestCreatedAt` 的冷卻判斷
   */
  async deleteExpired(): Promise<number> {
    const { rows } = await query("DELETE FROM email_tokens WHERE expires_at <= now() RETURNING id");
    return rows.length;
  },

  /** 取出並刪除 token；不存在、已使用或已過期時回傳 null，因此同一連結只能使用一次 */
  async consume(purpose: EmailTokenPurpose, tokenHash: string): Promise<EmailTokenRecord | null> {
    const { rows: [row] } = await query<EmailTokenRow>(
      "DELETE FROM email_tokens WHERE purpose = $1 AND token_hash = $2 RETURNING *",
      [purpose, tokenHash],
    );
    if (!row) return null;

    const token = toRecord(row);
    return token.expiresAt > new Date().toISOString() ? token : null;
  },
};
