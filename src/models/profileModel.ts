import { isUuid, query, toIsoString, toNullableIsoString } from "../database/db.js";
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

export const profileModel = {
  async findById(userId: string): Promise<ProfileRecord | null> {
    if (!isUuid(userId)) return null;
    const { rows: [row] } = await query<ProfileRow>("SELECT * FROM profiles WHERE id = $1", [userId]);
    return row ? toRecord(row) : null;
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
