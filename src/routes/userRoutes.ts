import { Router } from "express";
import { changeUserPassword, deleteUser, getUser, updateUser } from "../controllers/userController.js";

const router = Router();

router.get("/", getUser);
router.put("/update", updateUser);
router.post("/change-password", changeUserPassword);
router.delete("/", deleteUser);

export default router;
