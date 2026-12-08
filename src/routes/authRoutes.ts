import { Router } from "express";
import {
  enableTokenMode,
  forgotPassword,
  getConfirmationStatus,
  getMe,
  refreshToken,
  resendConfirmation,
  resetForgottenPassword,
  signIn,
  signInWithToken,
  signOut,
  signUp,
  verifyConfirmation,
} from "../controllers/authController.js";

const router = Router();

router.use("/token", enableTokenMode);

router.post("/signin", signIn);
router.post("/signup", signUp);
router.post("/signout", signOut);
router.get("/me", getMe);
router.post("/token", signInWithToken);
router.post("/token/refresh", refreshToken);
router.get("/confirmation", getConfirmationStatus);
router.post("/confirmation/resend", resendConfirmation);
router.post("/confirmation/verify", verifyConfirmation);
router.post("/password/forgot", forgotPassword);
router.post("/password/reset", resetForgottenPassword);

export default router;
