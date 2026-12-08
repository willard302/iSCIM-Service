import { Router } from "express";
import { completeSocialLink, startSocialLink } from "../controllers/oauthController.js";
import { changeUserPassword, deleteUser, getUser, updateUser } from "../controllers/userController.js";

const router = Router();

router.get("/", getUser);
router.put("/update", updateUser);
router.post("/change-password", changeUserPassword);
router.delete("/", deleteUser);
router.post("/social-links/:provider", startSocialLink);
router.post("/social-links/:provider/complete", completeSocialLink);

export default router;
