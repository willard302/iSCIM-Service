import { isUniqueViolation, isUuid, query, toIsoString, toNullableIsoString } from "../database/db.js";

export interface AccountRecord {
  id: string;
  email: string;
  /** 只以第三方登入建立的帳號沒有密碼 */
  passwordHash: string | null;
  googleSub: string | null;
  googleEmail: string | null;
  appleSub: string | null;
  appleEmail: string | null;
  appleRefreshToken: string | null;
  /** 未驗證為 null；變更 Email 時改回 null */
  emailVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface AccountRow {
  id: string;
  email: string;
  password_hash: string | null;
  google_sub: string | null;
  google_email: string | null;
  apple_sub: string | null;
  apple_email: string | null;
  apple_refresh_token: string | null;
  email_verified_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

const toRecord = (row: AccountRow): AccountRecord => ({
  id: row.id,
  email: row.email,
  passwordHash: row.password_hash,
  googleSub: row.google_sub,
  googleEmail: row.google_email,
  appleSub: row.apple_sub,
  appleEmail: row.apple_email,
  appleRefreshToken: row.apple_refresh_token,
  emailVerifiedAt: toNullableIsoString(row.email_verified_at),
  createdAt: toIsoString(row.created_at),
  updatedAt: toIsoString(row.updated_at),
});

const findOne = async (sql: string, params: unknown[]) => {
  const { rows: [row] } = await query<AccountRow>(sql, params);
  return row ? toRecord(row) : null;
};

const updateOne = async (sql: string, params: unknown[]) => {
  const { rows } = await query<{ id: string }>(sql, params);
  return rows.length > 0;
};

export interface CreateAccountInput {
  id: string;
  email: string;
  passwordHash: string | null;
  emailVerifiedAt?: string | null;
}

export const accountModel = {
  findById(accountId: string) {
    if (!isUuid(accountId)) return Promise.resolve(null);
    return findOne("SELECT * FROM accounts WHERE id = $1", [accountId]);
  },

  findByEmail(email: string) {
    return findOne("SELECT * FROM accounts WHERE email = $1", [email]);
  },

  /** Email 已被使用時回傳 null */
  create(input: CreateAccountInput) {
    return findOne(
      `INSERT INTO accounts (id, email, password_hash, email_verified_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [input.id, input.email, input.passwordHash, input.emailVerifiedAt ?? null],
    );
  },

  updatePasswordHash(accountId: string, passwordHash: string) {
    return updateOne(
      "UPDATE accounts SET password_hash = $2, updated_at = now() WHERE id = $1 RETURNING id",
      [accountId, passwordHash],
    );
  },

  /** 確認信驗證通過：只在帳號 Email 仍是寄信時的地址才標記，避免舊信驗證到變更後的新地址 */
  markEmailVerified(accountId: string, email: string) {
    return updateOne(
      `UPDATE accounts SET email_verified_at = COALESCE(email_verified_at, now()), updated_at = now()
       WHERE id = $1 AND email = $2 RETURNING id`,
      [accountId, email],
    );
  },

  /** 以重設密碼信設定新密碼；收到信即證明 Email 屬於本人，一併標記為已驗證。條件同 `markEmailVerified` */
  resetPasswordByVerifiedEmail(accountId: string, email: string, passwordHash: string) {
    return updateOne(
      `UPDATE accounts
       SET password_hash = $3, email_verified_at = COALESCE(email_verified_at, now()), updated_at = now()
       WHERE id = $1 AND email = $2 RETURNING id`,
      [accountId, email, passwordHash],
    );
  },

  /** 變更 Email 後需重新驗證；帳號不存在或 Email 已被其他帳號使用時回傳 false */
  async updateEmail(accountId: string, email: string) {
    try {
      return await updateOne(
        `UPDATE accounts
         SET email_verified_at = CASE WHEN email = $2 THEN email_verified_at ELSE NULL END,
             email = $2,
             updated_at = now()
         WHERE id = $1 RETURNING id`,
        [accountId, email],
      );
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  },

  /** 會員資料、session 與信件 token 由資料表的 ON DELETE CASCADE 一併刪除 */
  deleteById(accountId: string) {
    return updateOne("DELETE FROM accounts WHERE id = $1 RETURNING id", [accountId]);
  },
};
