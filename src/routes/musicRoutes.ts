import { Router } from "express";
import {
  addCustomPlaylist,
  addSchedule,
  editCustomPlaylist,
  editSchedule,
  getDefaultTracks,
  getPlaylists,
  getUploadedTracks,
  listCustomPlaylists,
  listSchedules,
  removeCustomPlaylist,
  removeSchedule,
} from "../controllers/musicController.js";

/** 與前端專案 `/api/music/*` 相同的契約（docs/API_CONTRACTS.md） */
const router = Router();

router.get("/default", getDefaultTracks);
router.get("/playlists", getPlaylists);
router.get("/upload", getUploadedTracks);
router.get("/playlists/custom", listCustomPlaylists);
router.post("/playlists/custom", addCustomPlaylist);
router.put("/playlists/custom/:id", editCustomPlaylist);
router.delete("/playlists/custom/:id", removeCustomPlaylist);
router.get("/schedules", listSchedules);
router.post("/schedules", addSchedule);
router.put("/schedules/:id", editSchedule);
router.delete("/schedules/:id", removeSchedule);

export default router;
