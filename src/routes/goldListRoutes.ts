import { Router } from "express";
import { getList, putList } from "../controllers/goldListController.js";

/** 與前端專案 `/api/gold-list` 相同的契約；成員分析卡片（`/members/:id/analysis`）仍由前端專案產生 */
const router = Router();

router.get("/", getList);
router.put("/", putList);

export default router;
