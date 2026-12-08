import { query, transaction, type Queryable } from "../database/db.js";
import { goldListModel } from "../models/goldListModel.js";
import { serviceUnlockModel, type MemberBirthSnapshot } from "../models/pointsModel.js";
import type { GoldListMember } from "../types/store.js";
import { HttpError } from "../utils/httpError.js";
import { getGoldListDefaultMembers } from "./contentService.js";
import { requireLockedProfile } from "./pointLedger.js";
import { findMemberUnlockedFeatureIds } from "./unlockedFeatures.js";

/** 規則與前端專案 `server/services/goldList.ts` 相同 */

/** 有解鎖紀錄後鎖定的出生資料：分析結果依這些欄位計算，鎖定後解鎖無法轉給其他人 */
const MEMBER_BIRTH_FIELDS = ["birthDate", "birthTime", "uncertainTime", "country", "city", "location", "coords"] as const;

const asString = (value: unknown) => (typeof value === "string" ? value : "");

const normalizeTag = (value: unknown) => {
  if (typeof value === "string") return value.trim() || null;
  if (!value || typeof value !== "object") return null;

  const tag = value as Record<string, unknown>;
  const label = asString(tag.label).trim();
  if (!label) return null;
  const colorType = asString(tag.colorType);
  return colorType ? { label, colorType } : { label };
};

const normalizeMember = (value: unknown): GoldListMember | null => {
  if (!value || typeof value !== "object") return null;

  const member = value as Record<string, unknown>;
  const id = member.id;
  const name = asString(member.name).trim();
  if ((typeof id !== "string" && typeof id !== "number") || !name) return null;

  const normalized: GoldListMember = { id, name };
  for (const field of ["birthDate", "birthTime", "country", "city", "location", "coords", "joinedAt"] as const) {
    const text = asString(member[field]).trim();
    if (text) normalized[field] = text;
  }
  if (typeof member.uncertainTime === "boolean") normalized.uncertainTime = member.uncertainTime;
  if (typeof member.level === "string") normalized.level = member.level;
  if (member.gender === "male" || member.gender === "female" || member.gender === "other") normalized.gender = member.gender;
  if (typeof member.avatar === "string") normalized.avatar = member.avatar;
  if (typeof member.status === "string") normalized.status = member.status;

  if (Array.isArray(member.tags)) {
    const tags = member.tags.map(normalizeTag).filter(tag => tag !== null);
    if (tags.length > 0) normalized.tags = tags;
  }

  // unlockedFeatureIds 不由前端寫入：讀取時才依解鎖紀錄附上
  return normalized;
};

const normalizeMembers = (value: unknown): GoldListMember[] => (
  Array.isArray(value) ? value.map(normalizeMember).filter(member => member !== null) : []
);

const attachUnlockedFeatures = async (accountId: string, members: GoldListMember[]) => {
  const unlocksByMember = await findMemberUnlockedFeatureIds(accountId);
  return members.map((member) => {
    const unlockedFeatureIds = unlocksByMember.get(String(member.id));
    return unlockedFeatureIds ? { ...member, unlockedFeatureIds } : member;
  });
};

/** 成員的出生資料，只保留有值的欄位（`uncertainTime` 只保留 true），空值與未填視為相同 */
export const getMemberBirthSnapshot = (member: GoldListMember): MemberBirthSnapshot => {
  const snapshot: MemberBirthSnapshot = {};
  for (const field of MEMBER_BIRTH_FIELDS) {
    const value = member[field];
    if (value === true || (typeof value === "string" && value)) snapshot[field] = value;
  }
  return snapshot;
};

const isSameBirth = (a: MemberBirthSnapshot, b: MemberBirthSnapshot) => MEMBER_BIRTH_FIELDS.every(field => a[field] === b[field]);

/**
 * 已解鎖成員的出生資料必須與解鎖時相同。舊紀錄沒有出生資料快照時，以目前保存的成員資料為準；
 * 成員被移除後以同一個 ID 加回時，同樣只能使用解鎖時的出生資料。
 */
const assertBirthUnchanged = async (tx: Queryable, accountId: string, storedMembers: GoldListMember[], nextMembers: GoldListMember[]) => {
  const lockedBirthByMember = new Map<string, MemberBirthSnapshot>();
  for (const record of await serviceUnlockModel.findByAccount(accountId, tx)) {
    if (record.memberId === null || lockedBirthByMember.has(record.memberId)) continue;
    const stored = storedMembers.find(member => String(member.id) === record.memberId);
    const snapshot = record.memberBirth ?? (stored ? getMemberBirthSnapshot(stored) : null);
    if (snapshot) lockedBirthByMember.set(record.memberId, snapshot);
  }

  for (const member of nextMembers) {
    const locked = lockedBirthByMember.get(String(member.id));
    if (locked && !isSameBirth(locked, getMemberBirthSnapshot(member))) {
      throw new HttpError(409, "Birth data of an unlocked member cannot be changed.", {
        reason: "member-birth-locked",
        memberId: String(member.id),
      });
    }
  }
};

/** 名單擁有者的成員；不在名單中時回 null */
export const findListedMember = async (accountId: string, memberId: string, tx: Queryable = { query }) => (
  normalizeMembers(await goldListModel.findMembers(accountId, tx)).find(member => String(member.id) === memberId) ?? null
);

/** 成員與擁有者替該成員解鎖的服務（前端專案產生成員分析卡片用） */
export const getListedMemberWithUnlocks = async (accountId: string, memberId: string) => {
  const member = await findListedMember(accountId, memberId);
  if (!member) throw new HttpError(404, "Gold list member not found.");
  const unlockedFeatureIds = (await findMemberUnlockedFeatureIds(accountId)).get(memberId) ?? [];
  return { ...member, unlockedFeatureIds };
};

export const getGoldList = async (accountId: string): Promise<GoldListMember[]> => {
  const stored = await goldListModel.findMembers(accountId);
  if (stored) return await attachUnlockedFeatures(accountId, normalizeMembers(stored));

  // 尚未建立名單的會員以 demo 預設名單初始化
  const templateMembers = normalizeMembers(await getGoldListDefaultMembers());
  await goldListModel.insertIfMissing(accountId, templateMembers);
  return await getGoldList(accountId);
};

/** 與解鎖在同一個會員鎖下檢查，避免解鎖的同時修改成員的出生資料 */
export const saveGoldList = async (accountId: string, payload: unknown) => {
  const members = payload && typeof payload === "object" ? (payload as { members?: unknown }).members : undefined;
  if (!Array.isArray(members)) throw new HttpError(400, "Invalid gold list payload.");

  const normalizedMembers = normalizeMembers(members);
  await transaction(async (tx) => {
    await requireLockedProfile(tx, accountId);
    const stored = normalizeMembers(await goldListModel.findMembers(accountId, tx));
    await assertBirthUnchanged(tx, accountId, stored, normalizedMembers);
    await goldListModel.upsert(accountId, normalizedMembers, tx);
  });
  return await attachUnlockedFeatures(accountId, normalizedMembers);
};
