import { Router } from "express";
import { getAsset } from "../controllers/assetController.js";

/** 與前端專案 `/api/assets/:bucket/*` 相同的契約 */
const router = Router();

router.get("/:bucket/*assetPath", getAsset);

export default router;
