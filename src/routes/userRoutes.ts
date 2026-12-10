import express, { Router } from "express";
import { completeSocialLink, startSocialLink } from "../controllers/oauthController.js";
import {
  changeUserPassword,
  deleteUser,
  getUser,
  postAvatar,
  removeAvatar,
  updateUser,
} from "../controllers/userController.js";

const router = Router();

router.get("/", getUser);
router.put("/update", updateUser);
router.post("/change-password", changeUserPassword);
router.delete("/", deleteUser);
// 頭像上限 5 MB；body 上限放寬，讓過大的圖回傳 400 而不是 413
router.post("/avatar", express.raw({ type: "multipart/form-data", limit: "8mb" }), postAvatar);
router.delete("/avatar", removeAvatar);
router.post("/social-links/:provider", startSocialLink);
router.post("/social-links/:provider/complete", completeSocialLink);

export default router;
