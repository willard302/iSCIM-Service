import { Router } from "express";
import { getFiveElementsCardList } from "../controllers/cosmosController.js";

/** 與前端專案 `/api/cosmos/*` 相同的契約 */
const router = Router();

router.get("/five-elements/advanced-cards", getFiveElementsCardList);

export default router;
