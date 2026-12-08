import { Router } from "express";
import {
  getCurrencyTransactions,
  getMembershipCatalog,
  getPointPackCatalog,
  getServiceCatalog,
  getUnlockedServices,
  postIapPurchase,
  postMembershipQuestionnaire,
  postServiceUnlock,
} from "../controllers/storeController.js";

/** 與前端專案 `/api/store/*` 相同的契約（docs/API_CONTRACTS.md 4.11、4.12） */
const router = Router();

router.get("/memberships", getMembershipCatalog);
router.post("/memberships/questionnaire", postMembershipQuestionnaire);
router.get("/point-packs", getPointPackCatalog);
router.get("/services", getServiceCatalog);
router.get("/services/unlocked", getUnlockedServices);
router.post("/services/unlock", postServiceUnlock);
router.post("/iap/purchases", postIapPurchase);
router.get("/transactions", getCurrencyTransactions);

export default router;
