import { Router } from "express";
import { getMemberAnalysis } from "../controllers/cosmosController.js";
import { getList, putList } from "../controllers/goldListController.js";

/** 與前端專案 `/api/gold-list` 相同的契約 */
const router = Router();

router.get("/", getList);
router.put("/", putList);
router.get("/members/:memberId/analysis", getMemberAnalysis);

export default router;
