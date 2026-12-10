import { Router } from "express";
import {
  getCityContent,
  getCoordinateContent,
  getCountryContent,
  getReverseCoordinateContent,
} from "../controllers/contentController.js";

/** 與前端專案 `/api/locations/*` 相同的契約；與 `/api/content/locations/*` 共用實作 */
const router = Router();

router.get("/countries", getCountryContent);
router.post("/cities", getCityContent);
router.post("/coordinates", getCoordinateContent);
router.post("/reverse", getReverseCoordinateContent);

export default router;
