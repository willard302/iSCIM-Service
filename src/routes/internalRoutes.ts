import { Router } from "express";
import {
  findProfile,
  findProfilesByIds,
  getProfile,
  getUser,
  updateAvatar,
  updateMembership,
  updatePoints,
} from "../controllers/internalController.js";
import { requireInternalApiKey } from "../middlewares/internalKey.js";

const router = Router();

router.use(requireInternalApiKey);

router.get("/profiles", findProfile);
router.post("/profiles/batch", findProfilesByIds);
router.get("/profiles/:id", getProfile);
router.put("/profiles/:id/membership", updateMembership);
router.post("/profiles/:id/points", updatePoints);
router.put("/profiles/:id/avatar", updateAvatar);
router.get("/users/:id", getUser);

export default router;
