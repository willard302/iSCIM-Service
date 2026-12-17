import { isUuid, query, toIsoString } from "../database/db.js";

export interface AuthSessionRecord {
  id: string;
  accountId: string;
  /** session token 秘密部分的 SHA-256，不保存原文 */
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
}

interface AuthSessionRow {
  id: string;
  account_id: string;
  token_hash: string;
  created_at: Date;
  expires_at: Date;
}

const toRecord = (row: AuthSessionRow): AuthSessionRecord => ({
  id: row.id,
  accountId: row.account_id,
  tokenHash: row.token_hash,
  createdAt: toIsoString(row.created_at),
  expiresAt: toIsoString(row.expires_at),
});

export const authSessionModel = {
  async findActiveById(sessionId: string): Promise<AuthSessionRecord | null> {
    if (!isUuid(sessionId)) return null;
    const { rows: [row] } = await query<AuthSessionRow>(
      "SELECT * FROM auth_sessions WHERE id = $1 AND expires_at > now()",
      [sessionId],
    );
    return row ? toRecord(row) : null;
  },

  /** 新增時順便清掉同帳號已過期的 session，避免資料無限成長 */
  async create(session: AuthSessionRecord): Promise<void> {
    await query("DELETE FROM auth_sessions WHERE account_id = $1 AND expires_at <= now()", [session.accountId]);
    await query(
      `INSERT INTO auth_sessions (id, account_id, token_hash, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [session.id, session.accountId, session.tokenHash, session.createdAt, session.expiresAt],
    );
  },

  /** 只在目前 tokenHash 仍相符時輪替，避免同一個 refresh token 被重複使用 */
  async rotateToken(sessionId: string, currentTokenHash: string, nextTokenHash: string, expiresAt: string) {
    const { rows } = await query<{ id: string }>(
      `UPDATE auth_sessions SET token_hash = $3, expires_at = $4
       WHERE id = $1 AND token_hash = $2 RETURNING id`,
      [sessionId, currentTokenHash, nextTokenHash, expiresAt],
    );
    return rows.length > 0;
  },

  async delete(sessionId: string): Promise<void> {
    if (!isUuid(sessionId)) return;
    await query("DELETE FROM auth_sessions WHERE id = $1", [sessionId]);
  },

  /** 刪除所有帳號已過期的 session，回傳刪除筆數（定期清理，見 services/authCleanup.ts） */
  async deleteExpired(): Promise<number> {
    const { rows } = await query("DELETE FROM auth_sessions WHERE expires_at <= now() RETURNING id");
    return rows.length;
  },

  /** 撤銷帳號的所有 session；`exceptSessionId` 為要保留的目前 session */
  async deleteByAccountId(accountId: string, exceptSessionId?: string): Promise<void> {
    await query(
      "DELETE FROM auth_sessions WHERE account_id = $1 AND ($2::uuid IS NULL OR id <> $2::uuid)",
      [accountId, exceptSessionId ?? null],
    );
  },
};
