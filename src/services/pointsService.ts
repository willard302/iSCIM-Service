import { randomUUID } from "node:crypto";
import { query, transaction, type Queryable } from "../database/db.js";
import { profileModel, type ProfileRecord } from "../models/profileModel.js";
import { pointTransactionModel, pointTransferFavoriteModel } from "../models/pointsModel.js";
import type { PointTransactionType, PointTransferRecipient } from "../types/store.js";
import { HttpError } from "../utils/httpError.js";
import { EMAIL_PATTERN, normalizeEmail } from "../utils/validation.js";
import { applyPointChange, requireLockedProfile, startOfTaiwanDay } from "./pointLedger.js";
import { REFERRAL_REFERENCE_PREFIX } from "./referralService.js";

/** 規則與前端專案相同（契約 4.9） */
export const POINT_TRANSFER_DAILY_LIMIT = 100;
export const POINT_TRANSFER_FEE = 0;
export const POINT_TRANSFER_FAVORITE_LIMIT = 20;

const outgoingReferencePrefix = (recipientId: string) => `transfer:out:${recipientId}:`;
const incomingReferencePrefix = (senderId: string) => `transfer:in:${senderId}:`;

const getTransactionType = (referenceId: string): PointTransactionType => {
  if (referenceId.startsWith("transfer:in:")) return "transfer_in";
  if (referenceId.startsWith("transfer:out:")) return "transfer_out";
  // `store:unlock:` 也以 `store:` 開頭，須先判斷
  if (referenceId.startsWith("store:unlock:")) return "service_unlock";
  if (referenceId.startsWith("store:")) return "purchase";
  if (referenceId.startsWith(REFERRAL_REFERENCE_PREFIX)) return "referral_reward";
  return "other";
};

/** 登入者的點數流水帳，新到舊 */
export const listPointTransactions = async (accountId: string) => (
  (await pointTransactionModel.findByAccount(accountId)).map(({ amount, balanceAfter, createdAt, referenceId }) => ({
    type: getTransactionType(referenceId),
    amount,
    balanceAfter,
    createdAt,
  }))
);

// ---- 點數轉讓 ----

const normalizeRecipientEmail = (value: unknown) => {
  const email = typeof value === "string" ? normalizeEmail(value) : "";
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) throw new HttpError(400, "Recipient email is invalid.");
  return email;
};

const normalizeMemberCode = (value: unknown) => {
  const memberCode = typeof value === "string" ? value.trim().replace(/^#/, "").toUpperCase() : "";
  if (!/^[A-Z0-9]{4,32}$/.test(memberCode)) throw new HttpError(400, "Recipient code is invalid.");
  return memberCode;
};

const toRecipient = (profile: ProfileRecord): PointTransferRecipient => ({
  email: profile.email ?? "",
  memberCode: profile.inviteCode,
  name: profile.name ?? "",
  avatar: profile.avatar ?? "",
});

const describeMember = (profile: ProfileRecord) => `${profile.name ?? ""}（#${profile.inviteCode}）`;

const assertOtherMember = (recipient: ProfileRecord | null, senderId: string) => {
  if (!recipient) throw new HttpError(404, "Recipient not found.");
  if (recipient.id === senderId) throw new HttpError(400, "Cannot transfer points to yourself.");
  return recipient;
};

const requireRecipientByEmail = async (senderId: string, rawEmail: unknown) => (
  assertOtherMember(await profileModel.findByEmail(normalizeRecipientEmail(rawEmail)), senderId)
);

const requireRecipientByCode = async (senderId: string, rawMemberCode: unknown) => (
  assertOtherMember(await profileModel.findByInviteCode(normalizeMemberCode(rawMemberCode)), senderId)
);

const requireProfile = async (accountId: string) => {
  const profile = await profileModel.findById(accountId);
  if (!profile) throw new HttpError(404, "User profile not found.");
  return profile;
};

/** 今天（台灣時間）還能轉給此會員的點數 */
const getRemainingToday = async (senderId: string, recipientId: string, now: Date, tx: Queryable = { query }) => {
  const transferred = await pointTransactionModel.sumAbsoluteAmountSince(
    tx,
    senderId,
    outgoingReferencePrefix(recipientId),
    new Date(startOfTaiwanDay(now)).toISOString(),
  );
  return Math.max(0, POINT_TRANSFER_DAILY_LIMIT - transferred);
};

const getFavorites = async (accountId: string): Promise<PointTransferRecipient[]> => {
  const recipientIds = await pointTransferFavoriteModel.findRecipientIds(accountId);
  const membersById = new Map((await profileModel.findByIds(recipientIds)).map(member => [member.id, member]));
  return recipientIds.flatMap((recipientId) => {
    const member = membersById.get(recipientId);
    return member ? [toRecipient(member)] : [];
  });
};

const readRecipientEmail = (payload: unknown) => (
  payload && typeof payload === "object" ? (payload as { recipientEmail?: unknown }).recipientEmail : undefined
);

export const getPointTransferOverview = async (accountId: string) => ({
  balance: (await requireProfile(accountId)).points,
  dailyLimit: POINT_TRANSFER_DAILY_LIMIT,
  fee: POINT_TRANSFER_FEE,
  favoriteLimit: POINT_TRANSFER_FAVORITE_LIMIT,
  favorites: await getFavorites(accountId),
});

export const getPointTransferRecipient = async (accountId: string, rawEmail: unknown, now = new Date()) => {
  const recipient = await requireRecipientByEmail(accountId, rawEmail);
  return { ...toRecipient(recipient), remainingToday: await getRemainingToday(accountId, recipient.id, now) };
};

const normalizeTransferPayload = (payload: unknown) => {
  if (!payload || typeof payload !== "object") throw new HttpError(400, "Transfer data is required.");

  const { recipientEmail, amount } = payload as { recipientEmail?: unknown; amount?: unknown };
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 1) {
    throw new HttpError(400, "Transfer amount is invalid.");
  }
  return { recipientEmail, amount };
};

/**
 * 轉讓點數：雙方餘額與兩筆流水帳在同一個資料庫交易中寫入。
 * 依 ID 順序鎖定雙方的會員資料，避免互相轉讓時死結；鎖定後才檢查餘額與當日額度。
 */
export const transferPoints = async (accountId: string, payload: unknown, now = new Date()) => {
  const { recipientEmail, amount } = normalizeTransferPayload(payload);
  const recipientId = (await requireRecipientByEmail(accountId, recipientEmail)).id;
  const totalDeduction = amount + POINT_TRANSFER_FEE;
  const transferId = randomUUID();
  const createdAt = now.toISOString();

  return transaction(async (tx) => {
    const locked = new Map<string, ProfileRecord>();
    for (const id of [accountId, recipientId].sort()) locked.set(id, await requireLockedProfile(tx, id));
    const sender = locked.get(accountId)!;
    const recipient = locked.get(recipientId)!;

    if (totalDeduction > sender.points) throw new HttpError(409, "Insufficient points.");

    const remainingToday = await getRemainingToday(accountId, recipientId, now, tx);
    if (amount > remainingToday) throw new HttpError(429, "Daily transfer limit exceeded.");

    const balance = await applyPointChange(tx, accountId, sender.points, -totalDeduction, {
      description: `點數轉出至 ${describeMember(recipient)}`,
      referenceId: `${outgoingReferencePrefix(recipientId)}${transferId}`,
      createdAt,
    });
    await applyPointChange(tx, recipientId, recipient.points, amount, {
      description: `收到 ${describeMember(sender)} 轉入點數`,
      referenceId: `${incomingReferencePrefix(accountId)}${transferId}`,
      createdAt,
    });

    return {
      id: transferId,
      amount,
      fee: POINT_TRANSFER_FEE,
      balance,
      recipient: { ...toRecipient(recipient), remainingToday: remainingToday - amount },
      createdAt,
    };
  });
};

export const addPointTransferFavorite = async (accountId: string, payload: unknown) => {
  const recipient = await requireRecipientByEmail(accountId, readRecipientEmail(payload));
  if (!await pointTransferFavoriteModel.add(accountId, recipient.id, POINT_TRANSFER_FAVORITE_LIMIT)) {
    throw new HttpError(400, "Favorite recipient limit reached.");
  }
  return await getFavorites(accountId);
};

export const removePointTransferFavorite = async (accountId: string, rawMemberCode: unknown) => {
  const recipient = await requireRecipientByCode(accountId, rawMemberCode);
  if (!await pointTransferFavoriteModel.remove(accountId, recipient.id)) {
    throw new HttpError(404, "Favorite recipient not found.");
  }
  return await getFavorites(accountId);
};
