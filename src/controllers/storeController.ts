import type { Request, Response } from "express";
import { getCurrentUser, requireSignedInUser } from "../services/authService.js";
import { getMemberships, getPointPacks, getStoreServices } from "../services/contentService.js";
import { unlockServices } from "../services/serviceUnlockService.js";
import { completeIapPurchase, completeMembershipQuestionnaire, listCurrencyTransactions } from "../services/storeService.js";
import { findOwnUnlockedFeatureIds } from "../services/unlockedFeatures.js";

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
  res.json({ featureIds: user.level === "guest" ? [] : await findOwnUnlockedFeatureIds(String(user.id)) });
};

export const postServiceUnlock = async (req: Request, res: Response) => {
  res.json(await unlockServices(await signedInUser(req, res), req.body));
};

export const postMembershipQuestionnaire = async (req: Request, res: Response) => {
  res.json(await completeMembershipQuestionnaire(String((await signedInUser(req, res)).id)));
};

export const postIapPurchase = async (req: Request, res: Response) => {
  res.json(await completeIapPurchase(String((await signedInUser(req, res)).id), req.body));
};

export const getCurrencyTransactions = async (req: Request, res: Response) => {
  res.json(await listCurrencyTransactions(String((await signedInUser(req, res)).id)));
};
