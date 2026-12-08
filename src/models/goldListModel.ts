import { isUuid, query, type Queryable } from "../database/db.js";

/** 黃金名單：每位會員一份，成員以 JSON 陣列保存（形狀由 goldListService 正規化） */
export const goldListModel = {
  /** 尚未建立名單時回傳 null */
  async findMembers(accountId: string, tx: Queryable = { query }): Promise<unknown[] | null> {
    if (!isUuid(accountId)) return null;
    const { rows: [row] } = await tx.query<{ members: unknown }>(
      "SELECT members FROM gold_lists WHERE account_id = $1",
      [accountId],
    );
    if (!row) return null;
    return Array.isArray(row.members) ? row.members : [];
  },

  async upsert(accountId: string, members: unknown[], tx: Queryable = { query }) {
    await tx.query(
      `INSERT INTO gold_lists (account_id, members) VALUES ($1, $2)
       ON CONFLICT (account_id) DO UPDATE SET members = EXCLUDED.members, from_template = false, updated_at = now()`,
      [accountId, JSON.stringify(members)],
    );
  },

  /** 尚未建立名單時才寫入（第一次讀取時以預設名單初始化） */
  async insertIfMissing(accountId: string, members: unknown[]) {
    await query(
      "INSERT INTO gold_lists (account_id, members, from_template) VALUES ($1, $2, true) ON CONFLICT (account_id) DO NOTHING",
      [accountId, JSON.stringify(members)],
    );
  },
};
