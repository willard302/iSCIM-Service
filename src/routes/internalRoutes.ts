import { Router } from "express";
import { findProfile, updateMembership, updatePoints } from "../controllers/internalController.js";
import { requireInternalApiKey } from "../middlewares/internalKey.js";

const router = Router();

router.use(requireInternalApiKey);

router.get("/profiles", findProfile);
router.put("/profiles/:id/membership", updateMembership);
router.post("/profiles/:id/points", updatePoints);

export default router;
