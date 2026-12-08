import { Router } from "express";
import {
  deleteTransferFavorite,
  getLottery,
  getTransactions,
  getTransferOverview,
  getTransferRecipient,
  postLotteryDraw,
  postTransfer,
  postTransferFavorite,
} from "../controllers/pointsController.js";

/** 與前端專案 `/api/points/*` 相同的契約（docs/API_CONTRACTS.md 4.9、4.10） */
const router = Router();

router.get("/transactions", getTransactions);
router.get("/transfer", getTransferOverview);
router.post("/transfer", postTransfer);
router.get("/transfer/recipient", getTransferRecipient);
router.post("/transfer/favorites", postTransferFavorite);
router.delete("/transfer/favorites/:code", deleteTransferFavorite);
router.get("/lottery", getLottery);
router.post("/lottery", postLotteryDraw);

export default router;
