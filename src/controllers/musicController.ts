import type { Request, Response } from "express";
import { requireAuthenticatedAccount } from "../services/authService.js";
import { getDefaultMusic, getRecommendedPlaylists, getUploadedMusic } from "../services/contentService.js";
import {
  createCustomPlaylist,
  createSchedule,
  deleteCustomPlaylist,
  deleteSchedule,
  getCustomPlaylists,
  getSchedules,
  updateCustomPlaylist,
  updateSchedule,
} from "../services/musicService.js";
import { hasMusicTherapyAccess } from "../services/unlockedFeatures.js";
import { HttpError } from "../utils/httpError.js";

/** 付費版功能：未登入 401、未解鎖音樂療法或已到期 403 */
const unlockedAccountId = async (req: Request, res: Response) => {
  const { id } = await requireAuthenticatedAccount({ req, res });
  if (!await hasMusicTherapyAccess(id)) throw new HttpError(403, "Music therapy is not unlocked.");
  return id;
};
const routeId = (req: Request) => req.params.id as string | undefined;

/** 系統音樂與推薦清單：任何人可讀 */
export const getDefaultTracks = async (_req: Request, res: Response) => {
  res.json(await getDefaultMusic());
};

export const getPlaylists = async (_req: Request, res: Response) => {
  res.json(await getRecommendedPlaylists());
};

/** demo 上傳音樂（所有會員相同） */
export const getUploadedTracks = async (req: Request, res: Response) => {
  await unlockedAccountId(req, res);
  res.json(await getUploadedMusic());
};

export const listCustomPlaylists = async (req: Request, res: Response) => {
  res.json(await getCustomPlaylists(await unlockedAccountId(req, res)));
};

export const addCustomPlaylist = async (req: Request, res: Response) => {
  res.json(await createCustomPlaylist(await unlockedAccountId(req, res), req.body));
};

export const editCustomPlaylist = async (req: Request, res: Response) => {
  res.json(await updateCustomPlaylist(await unlockedAccountId(req, res), routeId(req), req.body));
};

export const removeCustomPlaylist = async (req: Request, res: Response) => {
  await deleteCustomPlaylist(await unlockedAccountId(req, res), routeId(req));
  res.json({ success: true });
};

export const listSchedules = async (req: Request, res: Response) => {
  res.json(await getSchedules(await unlockedAccountId(req, res)));
};

export const addSchedule = async (req: Request, res: Response) => {
  res.json(await createSchedule(await unlockedAccountId(req, res), req.body));
};

export const editSchedule = async (req: Request, res: Response) => {
  res.json(await updateSchedule(await unlockedAccountId(req, res), routeId(req), req.body));
};

export const removeSchedule = async (req: Request, res: Response) => {
  await deleteSchedule(await unlockedAccountId(req, res), routeId(req));
  res.json({ success: true });
};
