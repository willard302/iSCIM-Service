import type { Request, Response } from "express";
import { getCurrentUser, requireSignedInUser } from "../services/authService.js";
import { getMemberships, getPointPacks, getStoreServices } from "../services/contentService.js";
import { unlockServices } from "../services/serviceUnlockService.js";
import { completeIapPurchase, completeMembershipQuestionnaire, listCurrencyTransactions } from "../services/storeService.js";
import { getOwnUnlockStatus } from "../services/unlockedFeatures.js";
import { HttpError } from "../utils/httpError.js";

const signedInUser = (req: Request, res: Response) => requireSignedInUser({ req, res });

export const getMembershipCatalog = async (_req: Request, res: Response) => {
  res.json(await getMemberships());
};

export const getPointPackCatalog = async (_req: Request, res: Response) => {
  res.json(await getPointPacks());
};

export const getServiceCatalog = async (_req: Request, res: Response) => {
  res.json(await getStoreServices());
};

/** 訪客一律為空 */
export const getUnlockedServices = async (req: Request, res: Response) => {
  const user = await getCurrentUser({ req, res });
  res.json(user.level === "guest" ? { featureIds: [], expiresAt: {} } : await getOwnUnlockStatus(String(user.id)));
};

export const postServiceUnlock = async (req: Request, res: Response) => {
  res.json(await unlockServices(await signedInUser(req, res), req.body));
};

export const postMembershipQuestionnaire = async (req: Request, res: Response) => {
  res.json(await completeMembershipQuestionnaire(String((await signedInUser(req, res)).id)));
};

/** 入帳被拒時記錄原因（不含會員資料與交易憑證），App 只會顯示「暫時無法入帳」 */
export const postIapPurchase = async (req: Request, res: Response) => {
  const accountId = String((await signedInUser(req, res)).id);
  try {
    res.json(await completeIapPurchase(accountId, req.body));
  } catch (error) {
    if (error instanceof HttpError) {
      const { store, productId } = (req.body ?? {}) as { store?: unknown; productId?: unknown };
      console.warn(`[iapPurchase] rejected ${error.statusCode} ${error.message} store=${String(store)} product=${String(productId)}`);
    }
    throw error;
  }
};

export const getCurrencyTransactions = async (req: Request, res: Response) => {
  res.json(await listCurrencyTransactions(String((await signedInUser(req, res)).id)));
};
