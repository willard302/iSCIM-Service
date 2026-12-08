import express, { Router } from "express";
import { getEnergyOverview, getOverview, postDetection, postEnergyDetections } from "../controllers/chakraDetectionController.js";

/** 與前端專案 `/api/chakra-detection/*` 相同的契約（docs/API_CONTRACTS.md 4.13） */
const router = Router();

router.get("/", getOverview);
// 錄音 10 MB + 照片 5 MB，加上 multipart 的欄位標頭
router.post("/", express.raw({ type: "multipart/form-data", limit: "16mb" }), postDetection);
router.get("/energy", getEnergyOverview);
router.post("/energy", postEnergyDetections);

export default router;
