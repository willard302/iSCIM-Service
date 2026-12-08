import { isUuid, query, toIsoString, toNullableIsoString, type Queryable } from "../database/db.js";
import type { Tag } from "../types/user.js";

export interface ProfileRecord {
  id: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  level: string;
  levelExpiresAt: string | null;
  levelFallback: string | null;
  points: number;
  referrerCode: string | null;
  inviteCode: string;
  birthCityId: string | null;
  birthCityName: string | null;
  birthCountryCode: string | null;
  birthLatitude: string | null;
  birthLongitude: string | null;
  birthday: string | null;
  /** 1 male、2 female、3 other */
  gender: number | null;
  phone: string | null;
  tags: unknown;
  createdAt: string;
}

interface ProfileRow {
  id: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  level: string;
  level_expires_at: Date | null;
  level_fallback: string | null;
  points: number;
  referrer_code: string | null;
  invite_code: string;
  birth_city_id: string | null;
  birth_city_name: string | null;
  birth_country_code: string | null;
  birth_latitude: string | null;
  birth_longitude: string | null;
  birthday: string | null;
  gender: number | null;
  phone: string | null;
  tags: unknown;
  created_at: Date;
}

const toRecord = (row: ProfileRow): ProfileRecord => ({
  id: row.id,
  email: row.email,
  name: row.name,
  avatar: row.avatar,
  level: row.level,
  levelExpiresAt: toNullableIsoString(row.level_expires_at),
  levelFallback: row.level_fallback,
  points: row.points,
  referrerCode: row.referrer_code,
  inviteCode: row.invite_code,
  birthCityId: row.birth_city_id,
  birthCityName: row.birth_city_name,
  birthCountryCode: row.birth_country_code,
  birthLatitude: row.birth_latitude,
  birthLongitude: row.birth_longitude,
  birthday: row.birthday,
  gender: row.gender,
  phone: row.phone,
  tags: row.tags,
  createdAt: toIsoString(row.created_at),
});

export interface CreateProfileInput {
  id: string;
  email: string;
  name: string;
  avatar: string;
  referrerCode: string | null;
  inviteCode: string;
}

/** 一般會員資料更新；會員等級與點數只能由 server 業務流程變更，不在此列 */
export interface ProfileUpdate {
  email?: string;
  name?: string;
  avatar?: string | null;
  gender?: number | null;
  birthday?: string | null;
  birthCountryCode?: string | null;
  birthCityName?: string | null;
  birthLatitude?: string | null;
  birthLongitude?: string | null;
  phone?: string | null;
  tags?: Tag[];
}

const UPDATE_COLUMNS: Record<keyof ProfileUpdate, string> = {
  email: "email",
  name: "name",
  avatar: "avatar",
  gender: "gender",
  birthday: "birthday",
  birthCountryCode: "birth_country_code",
  birthCityName: "birth_city_name",
  birthLatitude: "birth_latitude",
  birthLongitude: "birth_longitude",
  phone: "phone",
  tags: "tags",
};

export interface MembershipUpdate {
  level: string;
  levelExpiresAt: string | null;
  levelFallback: string | null;
}

const findOne = async (sql: string, params: unknown[]) => {
  const { rows: [row] } = await query<ProfileRow>(sql, params);
  return row ? toRecord(row) : null;
};

export const profileModel = {
  findById(userId: string): Promise<ProfileRecord | null> {
    if (!isUuid(userId)) return Promise.resolve(null);
    return findOne("SELECT * FROM profiles WHERE id = $1", [userId]);
  },

  findByEmail(email: string) {
    return findOne("SELECT * FROM profiles WHERE email = $1", [email]);
  },

  findByInviteCode(inviteCode: string) {
    return findOne("SELECT * FROM profiles WHERE invite_code = $1", [inviteCode]);
  },

  async findByIds(userIds: string[]): Promise<ProfileRecord[]> {
    const ids = userIds.filter(isUuid);
    if (ids.length === 0) return [];
    const { rows } = await query<ProfileRow>("SELECT * FROM profiles WHERE id = ANY($1::uuid[])", [ids]);
    return rows.map(toRecord);
  },

  /** 會員等級只能由 server 業務流程（問卷、付款）變更，不開放於一般會員資料更新 */
  updateMembership(userId: string, membership: MembershipUpdate) {
    if (!isUuid(userId)) return Promise.resolve(null);
    return findOne(
      `UPDATE profiles SET level = $2, level_expires_at = $3, level_fallback = $4, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [userId, membership.level, membership.levelExpiresAt, membership.levelFallback],
    );
  },

  /** 交易內鎖定會員資料列（點數異動前），同一會員的點數異動依序執行 */
  async lockById(tx: Queryable, userId: string): Promise<ProfileRecord | null> {
    if (!isUuid(userId)) return null;
    const { rows: [row] } = await tx.query<ProfileRow>("SELECT * FROM profiles WHERE id = $1 FOR UPDATE", [userId]);
    return row ? toRecord(row) : null;
  },

  /** 交易內寫入點數；呼叫前須先以 lockById 鎖定 */
  async setPoints(tx: Queryable, userId: string, points: number) {
    await tx.query("UPDATE profiles SET points = $2, updated_at = now() WHERE id = $1", [userId, points]);
  },

  /** 交易內更新會員等級；呼叫前須先以 lockById 鎖定 */
  async setMembership(tx: Queryable, userId: string, membership: MembershipUpdate) {
    const { rows: [row] } = await tx.query<ProfileRow>(
      `UPDATE profiles SET level = $2, level_expires_at = $3, level_fallback = $4, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [userId, membership.level, membership.levelExpiresAt, membership.levelFallback],
    );
    return row ? toRecord(row) : null;
  },

  /** 僅在餘額仍為 `expectedPoints` 時寫入，避免同時扣款時互相覆蓋；回傳是否成功更新 */
  async updatePointsIfUnchanged(userId: string, expectedPoints: number, nextPoints: number) {
    if (!isUuid(userId)) return false;
    const { rows } = await query<{ id: string }>(
      "UPDATE profiles SET points = $3, updated_at = now() WHERE id = $1 AND points = $2 RETURNING id",
      [userId, expectedPoints, nextPoints],
    );
    return rows.length > 0;
  },

  /** 已有同 ID 的會員資料，或會員代碼重複時回傳 null */
  async create(input: CreateProfileInput): Promise<ProfileRecord | null> {
    const { rows: [row] } = await query<ProfileRow>(
      `INSERT INTO profiles (id, email, name, avatar, referrer_code, invite_code)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT DO NOTHING
       RETURNING *`,
      [input.id, input.email, input.name, input.avatar, input.referrerCode, input.inviteCode],
    );
    return row ? toRecord(row) : null;
  },

  /** 只更新有傳入的欄位 */
  async update(userId: string, updates: ProfileUpdate): Promise<ProfileRecord | null> {
    const assignments: string[] = [];
    const params: unknown[] = [userId];

    for (const key of Object.keys(UPDATE_COLUMNS) as (keyof ProfileUpdate)[]) {
      const value = updates[key];
      if (value === undefined) continue;
      params.push(key === "tags" ? JSON.stringify(value) : value);
      assignments.push(`${UPDATE_COLUMNS[key]} = $${params.length}`);
    }

    if (assignments.length === 0) return this.findById(userId);

    const { rows: [row] } = await query<ProfileRow>(
      `UPDATE profiles SET ${assignments.join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`,
      params,
    );
    return row ? toRecord(row) : null;
  },
};
