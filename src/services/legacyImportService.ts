import { createHash } from "node:crypto";
import { isUuid, query } from "../database/db.js";
import { HttpError } from "../utils/httpError.js";

/**
 * 匯入前端專案（tsm-static-2.0）`.data/*.json` 的舊資料。可重複執行：已存在的資料不覆蓋，
 * 不存在的會員（已刪除帳號、非 UUID 的 demo 資料）與形狀不符的紀錄略過。
 */

type Row = Record<string, unknown>;

const str = (value: unknown) => (typeof value === "string" ? value : null);
const int = (value: unknown) => (typeof value === "number" && Number.isInteger(value) ? value : null);
const date = (value: unknown) => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);

/** 舊資料沒有 UUID 時，以內容雜湊產生固定的 ID，重複匯入不會產生重複資料 */
const stableUuid = (...parts: string[]) => {
  const hex = createHash("sha256").update(parts.join("\u0000")).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const idOr = (value: unknown, ...fallbackParts: string[]) => {
  const id = str(value);
  return id && isUuid(id) ? id : stableUuid(...fallbackParts);
};

/** 回傳 INSERT 的 SQL 與參數；第一個參數必須是會員 ID（不存在的會員略過）。形狀不符時回傳 null */
type Mapper = (record: Row) => { sql: string; params: unknown[] } | null;

const insertIfAccount = (table: string, columns: string[], conflict = "ON CONFLICT DO NOTHING") => {
  const placeholders = columns.map((_column, index) => `$${index + 1}`);
  return `INSERT INTO ${table} (${columns.join(", ")})
    SELECT ${placeholders.join(", ")} WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1)
    ${conflict} RETURNING 1`;
};

const MAPPERS: Record<string, Mapper> = {
  "point-transactions": (r) => {
    const [accountId, referenceId, createdAt] = [str(r.profileId), str(r.referenceId), date(r.createdAt)];
    const [amount, balanceAfter] = [int(r.amount), int(r.balanceAfter)];
    if (!accountId || !referenceId || !createdAt || amount === null || balanceAfter === null) return null;
    return {
      sql: insertIfAccount("point_transactions", ["account_id", "id", "amount", "balance_after", "description", "reference_id", "created_at"]),
      params: [accountId, stableUuid("point-transaction", accountId, referenceId), amount, balanceAfter, str(r.description) ?? "", referenceId, createdAt],
    };
  },

  "point-transfer-favorites": (r) => {
    const [accountId, recipientId, createdAt] = [str(r.profileId), str(r.recipientId), date(r.createdAt)];
    if (!accountId || !recipientId || !isUuid(recipientId) || !createdAt) return null;
    return {
      sql: `${insertIfAccount("point_transfer_favorites", ["account_id", "recipient_id", "created_at"]).replace(
        "WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1)",
        "WHERE EXISTS (SELECT 1 FROM accounts WHERE id = $1) AND EXISTS (SELECT 1 FROM accounts WHERE id = $2)",
      )}`,
      params: [accountId, recipientId, createdAt],
    };
  },

  "service-unlocks": (r) => {
    const [accountId, featureId, unlockedAt, points] = [str(r.profileId), str(r.featureId), date(r.unlockedAt), int(r.points)];
    const memberId = r.memberId === null ? null : str(r.memberId);
    if (!accountId || !featureId || !unlockedAt || points === null || (r.memberId !== null && memberId === null)) return null;
    const memberBirth = r.memberBirth && typeof r.memberBirth === "object" ? JSON.stringify(r.memberBirth) : null;
    return {
      sql: insertIfAccount("service_unlocks", ["account_id", "id", "feature_id", "member_id", "member_birth", "points", "unlocked_at"]),
      params: [accountId, idOr(r.id, "service-unlock", accountId, featureId, memberId ?? ""), featureId, memberId, memberBirth, points, unlockedAt],
    };
  },

  // 會員尚未在本服務儲存過名單（未讀取，或只有預設名單）時才寫入
  "gold-lists": (r) => {
    const accountId = str(r.ownerId);
    if (!accountId || !Array.isArray(r.members)) return null;
    return {
      sql: insertIfAccount("gold_lists", ["account_id", "members"],
        "ON CONFLICT (account_id) DO UPDATE SET members = EXCLUDED.members, from_template = false, updated_at = now() WHERE gold_lists.from_template"),
      params: [accountId, JSON.stringify(r.members)],
    };
  },

  "lottery-draws": (r) => {
    const [accountId, name, orbId, points, createdAt] = [str(r.profileId), str(r.name), str(r.orbId), int(r.points), date(r.createdAt)];
    if (!accountId || name === null || !orbId || points === null || !createdAt) return null;
    return {
      sql: insertIfAccount("lottery_draws", ["account_id", "id", "name", "orb_id", "points", "created_at", "imported"]),
      params: [accountId, idOr(r.id, "lottery-draw", accountId, createdAt), name, orbId, points, createdAt, true],
    };
  },

  "lottery-usage": (r) => {
    const [accountId, used] = [str(r.profileId), int(r.used)];
    if (!accountId || used === null || used < 0) return null;
    return { sql: insertIfAccount("lottery_imported_usage", ["account_id", "used"]), params: [accountId, used] };
  },

  "iap-transactions": (r) => {
    const [accountId, purchaseKey, productId, store, processedAt] = [str(r.profileId), str(r.transactionId), str(r.productId), str(r.store), date(r.processedAt)];
    if (!accountId || !purchaseKey || !productId || !store || !processedAt) return null;
    return {
      sql: insertIfAccount("iap_transactions", ["account_id", "purchase_key", "product_id", "store", "price", "processed_at"]),
      params: [accountId, purchaseKey, productId, store, int(r.price), processedAt],
    };
  },

  "chakra-detections": (r) => {
    const accountId = str(r.ownerId);
    const record = r.record && typeof r.record === "object" ? r.record as Row : null;
    const [subjectId, completedAt] = [str(record?.subjectId), date(record?.completedAt)];
    if (!accountId || !record || !subjectId || !completedAt) return null;
    const { id, subjectId: _subjectId, completedAt: _completedAt, ...result } = record;
    return {
      sql: insertIfAccount("chakra_detections", ["account_id", "id", "subject_id", "result", "completed_at"]),
      params: [accountId, idOr(id, "chakra-detection", accountId, subjectId, completedAt), subjectId, JSON.stringify(result), completedAt],
    };
  },

  "chakra-energy-detections": (r) => {
    const accountId = str(r.ownerId);
    const record = r.record && typeof r.record === "object" ? r.record as Row : null;
    const [subjectId, chartId, completedAt] = [str(record?.subjectId), str(record?.chartId), date(record?.completedAt)];
    if (!accountId || !record || !subjectId || !chartId || !completedAt) return null;
    return {
      sql: insertIfAccount("chakra_energy_detections", ["account_id", "id", "subject_id", "chart_id", "analysis", "completed_at"]),
      params: [accountId, idOr(record.id, "energy-detection", accountId, subjectId, chartId, completedAt), subjectId, chartId, JSON.stringify(record.analysis ?? null), completedAt],
    };
  },

  "music-playlists": (r) => {
    const [accountId, title, createdAt, updatedAt] = [str(r.profileId), str(r.title), date(r.createdAt), date(r.updatedAt)];
    if (!accountId || !title || !Array.isArray(r.content) || !createdAt || !updatedAt) return null;
    return {
      sql: insertIfAccount("music_playlists", ["account_id", "id", "title", "intro", "content", "created_at", "updated_at"]),
      params: [accountId, idOr(r.id, "music-playlist", accountId, createdAt), title, str(r.intro), JSON.stringify(r.content), createdAt, updatedAt],
    };
  },

  "music-schedules": (r) => {
    const [accountId, time, playlistId, fadeInSeconds, createdAt, updatedAt] = [
      str(r.profileId), str(r.time), str(r.playlistId), int(r.fadeInSeconds), date(r.createdAt), date(r.updatedAt),
    ];
    const weekdays = Array.isArray(r.weekdays) && r.weekdays.every(day => int(day) !== null) ? r.weekdays as number[] : null;
    if (!accountId || !time || !playlistId || fadeInSeconds === null || typeof r.enabled !== "boolean" || !weekdays || !createdAt || !updatedAt) {
      return null;
    }
    return {
      sql: insertIfAccount("music_schedules", ["account_id", "id", "time", "weekdays", "playlist_id", "fade_in_seconds", "enabled", "created_at", "updated_at"]),
      params: [accountId, idOr(r.id, "music-schedule", accountId, createdAt), time, weekdays, playlistId, fadeInSeconds, r.enabled, createdAt, updatedAt],
    };
  },
};

export const LEGACY_DATASETS = Object.keys(MAPPERS);

export const importLegacyRecords = async (dataset: unknown, records: unknown) => {
  const mapper = typeof dataset === "string" ? MAPPERS[dataset] : undefined;
  if (!mapper) throw new HttpError(400, `dataset must be one of: ${LEGACY_DATASETS.join(", ")}.`);
  if (!Array.isArray(records) || records.length > 1000) throw new HttpError(400, "records must be an array of at most 1000 items.");

  let imported = 0;
  let skipped = 0;
  for (const record of records) {
    const statement = record && typeof record === "object" ? mapper(record as Row) : null;
    // 會員 ID 不是 UUID（舊 demo 資料）時，accounts 一定查無此人
    if (!statement || !isUuid(String(statement.params[0]))) {
      skipped += 1;
      continue;
    }
    const { rows } = await query(statement.sql, statement.params);
    if (rows.length > 0) imported += 1;
    else skipped += 1;
  }
  return { imported, skipped };
};
