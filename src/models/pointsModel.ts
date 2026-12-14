import { isUuid, query, toIsoString, toNullableIsoString, type Queryable } from "../database/db.js";

// ---- 點數流水帳 ----

export interface PointTransactionInput {
  accountId: string;
  amount: number;
  balanceAfter: number;
  description: string;
  referenceId: string;
  createdAt: string;
}

export interface PointTransactionRecord {
  amount: number;
  balanceAfter: number;
  referenceId: string;
  createdAt: string;
}

interface PointTransactionRow {
  amount: number;
  balance_after: number;
  reference_id: string;
  created_at: Date;
}

export const pointTransactionModel = {
  async insert(tx: Queryable, input: PointTransactionInput) {
    await tx.query(
      `INSERT INTO point_transactions (id, account_id, amount, balance_after, description, reference_id, created_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)`,
      [input.accountId, input.amount, input.balanceAfter, input.description, input.referenceId, input.createdAt],
    );
  },

  /** 新到舊 */
  async findByAccount(accountId: string): Promise<PointTransactionRecord[]> {
    const { rows } = await query<PointTransactionRow>(
      `SELECT amount, balance_after, reference_id, created_at FROM point_transactions
       WHERE account_id = $1 ORDER BY created_at DESC, seq DESC`,
      [accountId],
    );
    return rows.map(row => ({
      amount: row.amount,
      balanceAfter: row.balance_after,
      referenceId: row.reference_id,
      createdAt: toIsoString(row.created_at),
    }));
  },

  /** `referencePrefix` 開頭、`since` 之後的金額總和（絕對值） */
  async sumAbsoluteAmountSince(tx: Queryable, accountId: string, referencePrefix: string, since: string): Promise<number> {
    const { rows: [row] } = await tx.query<{ total: string | number | null }>(
      `SELECT COALESCE(SUM(ABS(amount)), 0) AS total FROM point_transactions
       WHERE account_id = $1 AND starts_with(reference_id, $2) AND created_at >= $3`,
      [accountId, referencePrefix, since],
    );
    return Number(row?.total ?? 0);
  },
};

// ---- 常用收款對象 ----

export const pointTransferFavoriteModel = {
  /** 依加入順序 */
  async findRecipientIds(accountId: string): Promise<string[]> {
    const { rows } = await query<{ recipient_id: string }>(
      "SELECT recipient_id FROM point_transfer_favorites WHERE account_id = $1 ORDER BY created_at, recipient_id",
      [accountId],
    );
    return rows.map(row => row.recipient_id);
  },

  /** 未達上限時加入；已存在時視為成功。回傳 false 代表已達上限 */
  async add(accountId: string, recipientId: string, limit: number): Promise<boolean> {
    const { rows } = await query<{ ok: boolean }>(
      `WITH existing AS (
         SELECT 1 FROM point_transfer_favorites WHERE account_id = $1 AND recipient_id = $2
       ), inserted AS (
         INSERT INTO point_transfer_favorites (account_id, recipient_id)
         SELECT $1, $2
         WHERE NOT EXISTS (SELECT 1 FROM existing)
           AND (SELECT COUNT(*) FROM point_transfer_favorites WHERE account_id = $1) < $3
         ON CONFLICT DO NOTHING
         RETURNING 1
       )
       SELECT EXISTS (SELECT 1 FROM existing) OR EXISTS (SELECT 1 FROM inserted) AS ok`,
      [accountId, recipientId, limit],
    );
    return rows[0]?.ok === true;
  },

  async remove(accountId: string, recipientId: string): Promise<boolean> {
    const { rows } = await query<{ recipient_id: string }>(
      "DELETE FROM point_transfer_favorites WHERE account_id = $1 AND recipient_id = $2 RETURNING recipient_id",
      [accountId, recipientId],
    );
    return rows.length > 0;
  },
};

// ---- 服務解鎖 ----

/** 解鎖時黃金名單成員的出生資料（只含有值的欄位） */
export type MemberBirthSnapshot = Record<string, string | boolean>;

export interface ServiceUnlockRecord {
  featureId: string;
  memberId: string | null;
  memberBirth: MemberBirthSnapshot | null;
  /** 限期服務的到期時間；null 為永久解鎖 */
  expiresAt: string | null;
}

export interface ServiceUnlockInput extends ServiceUnlockRecord {
  accountId: string;
  points: number;
  unlockedAt: string;
}

interface ServiceUnlockRow {
  feature_id: string;
  member_id: string | null;
  member_birth: MemberBirthSnapshot | null;
  expires_at: Date | null;
}

const ACTIVE_UNLOCK = "(expires_at IS NULL OR expires_at > now())";

export const serviceUnlockModel = {
  /** 有效的解鎖紀錄，不含已到期的限期服務 */
  async findActiveByAccount(accountId: string, tx: Queryable = { query }): Promise<ServiceUnlockRecord[]> {
    if (!isUuid(accountId)) return [];
    const { rows } = await tx.query<ServiceUnlockRow>(
      `SELECT feature_id, member_id, member_birth, expires_at FROM service_unlocks
       WHERE account_id = $1 AND ${ACTIVE_UNLOCK} ORDER BY seq`,
      [accountId],
    );
    return rows.map(row => ({
      featureId: row.feature_id,
      memberId: row.member_id,
      memberBirth: row.member_birth,
      expiresAt: toNullableIsoString(row.expires_at),
    }));
  },

  /** 任一項已解鎖且未到期時回傳 true；呼叫前須在同一交易中鎖定會員資料列 */
  async hasAnyActive(tx: Queryable, accountId: string, featureIds: string[], memberId: string | null): Promise<boolean> {
    const { rows } = await tx.query(
      `SELECT 1 FROM service_unlocks
       WHERE account_id = $1 AND feature_id = ANY($2::text[]) AND COALESCE(member_id, '') = $3 AND ${ACTIVE_UNLOCK} LIMIT 1`,
      [accountId, featureIds, memberId ?? ""],
    );
    return rows.length > 0;
  },

  /** 寫入解鎖紀錄；已到期的限期服務以新的點數與期限覆蓋。呼叫前須以 `hasAnyActive` 確認沒有有效的解鎖 */
  async save(tx: Queryable, input: ServiceUnlockInput) {
    await tx.query(
      `INSERT INTO service_unlocks (id, account_id, feature_id, member_id, member_birth, points, unlocked_at, expires_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (account_id, feature_id, COALESCE(member_id, '')) DO UPDATE
       SET points = EXCLUDED.points, unlocked_at = EXCLUDED.unlocked_at, expires_at = EXCLUDED.expires_at`,
      [
        input.accountId,
        input.featureId,
        input.memberId,
        input.memberBirth === null ? null : JSON.stringify(input.memberBirth),
        input.points,
        input.unlockedAt,
        input.expiresAt,
      ],
    );
  },
};

// ---- 抽獎 ----

export interface LotteryDrawRecord {
  id: string;
  accountId: string;
  name: string;
  orbId: string;
  points: number;
  createdAt: string;
}

interface LotteryDrawRow {
  id: string;
  account_id: string;
  name: string;
  orb_id: string;
  points: number;
  created_at: Date;
}

const toLotteryDraw = (row: LotteryDrawRow): LotteryDrawRecord => ({
  id: row.id,
  accountId: row.account_id,
  name: row.name,
  orbId: row.orb_id,
  points: row.points,
  createdAt: toIsoString(row.created_at),
});

export const lotteryModel = {
  async findRecent(limit: number): Promise<LotteryDrawRecord[]> {
    const { rows } = await query<LotteryDrawRow>(
      "SELECT * FROM lottery_draws ORDER BY created_at DESC, seq DESC LIMIT $1",
      [limit],
    );
    return rows.map(toLotteryDraw);
  },

  async countByAccount(accountId: string, tx: Queryable = { query }): Promise<number> {
    // 匯入的舊紀錄不完整，以匯入時的已使用次數代替
    const { rows: [row] } = await tx.query<{ count: string | number }>(
      `SELECT (SELECT COUNT(*) FROM lottery_draws WHERE account_id = $1 AND NOT imported)
         + COALESCE((SELECT used FROM lottery_imported_usage WHERE account_id = $1), 0) AS count`,
      [accountId],
    );
    return Number(row?.count ?? 0);
  },

  async insert(tx: Queryable, record: LotteryDrawRecord) {
    await tx.query(
      "INSERT INTO lottery_draws (id, account_id, name, orb_id, points, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
      [record.id, record.accountId, record.name, record.orbId, record.points, record.createdAt],
    );
  },
};

// ---- App 內購買 ----

export interface IapTransactionInput {
  purchaseKey: string;
  accountId: string;
  productId: string;
  store: string;
  price: number;
  processedAt: string;
}

export interface IapPurchaseRecord {
  productId: string;
  store: string;
  price: number | null;
  purchasedAt: string;
}

export const iapTransactionModel = {
  /** 已入帳過時回傳 false */
  async insert(tx: Queryable, input: IapTransactionInput): Promise<boolean> {
    const { rows } = await tx.query(
      `INSERT INTO iap_transactions (purchase_key, account_id, product_id, store, price, processed_at)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING purchase_key`,
      [input.purchaseKey, input.accountId, input.productId, input.store, input.price, input.processedAt],
    );
    return rows.length > 0;
  },

  /** 新到舊 */
  async findByAccount(accountId: string): Promise<IapPurchaseRecord[]> {
    const { rows } = await query<{ product_id: string; store: string; price: number | null; processed_at: Date }>(
      "SELECT product_id, store, price, processed_at FROM iap_transactions WHERE account_id = $1 ORDER BY processed_at DESC",
      [accountId],
    );
    return rows.map(row => ({
      productId: row.product_id,
      store: row.store,
      price: row.price,
      purchasedAt: toIsoString(row.processed_at),
    }));
  },
};
