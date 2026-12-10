import { Router } from "express";
import {
  getHoroscopeHistory,
  getHoroscopeImages,
  getNumberCards,
  getNumberProfile,
  getTodayCards,
  postCalculatedCards,
  postNumberCalculation,
} from "../controllers/cosmosController.js";

/** 與前端專案 `/api/numbers/*` 相同的契約 */
const router = Router();

router.get("/profile", getNumberProfile);
router.get("/horoscope-images", getHoroscopeImages);
router.get("/current-horoscope-history", getHoroscopeHistory);
router.post("/calculate", postNumberCalculation);
router.get("/advanced-cards", getNumberCards);
router.get("/advanced-cards/today", getTodayCards);
router.post("/advanced-cards/calculate", postCalculatedCards);

export default router;
