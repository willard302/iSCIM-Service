import express, { Router } from "express";
import {
  findProfile,
  findProfilesByIds,
  getGoldListMember,
  getProfile,
  getUnlocks,
  getUser,
  importAvatarFile,
  importLegacyData,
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
router.put("/profiles/:id/avatar-file", express.raw({ type: "image/*", limit: "8mb" }), importAvatarFile);
router.get("/users/:id", getUser);
router.get("/users/:id/unlocks", getUnlocks);
router.get("/users/:id/gold-list/members/:memberId", getGoldListMember);
router.post("/legacy-import", importLegacyData);

export default router;
