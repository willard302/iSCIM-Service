import type { Request, Response } from "express";
import { requireAuthenticatedAccount, requireMinimumLevel } from "../services/authService.js";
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

const accountId = async (req: Request, res: Response) => (await requireAuthenticatedAccount({ req, res })).id;
const routeId = (req: Request) => req.params.id as string | undefined;

/** 系統音樂與推薦清單：任何人可讀 */
export const getDefaultTracks = async (_req: Request, res: Response) => {
  res.json(await getDefaultMusic());
};

export const getPlaylists = async (_req: Request, res: Response) => {
  res.json(await getRecommendedPlaylists());
};

/** demo 上傳音樂（所有會員相同），需 advanced 以上 */
export const getUploadedTracks = async (req: Request, res: Response) => {
  await requireMinimumLevel({ req, res }, "advanced");
  res.json(await getUploadedMusic());
};

export const listCustomPlaylists = async (req: Request, res: Response) => {
  res.json(await getCustomPlaylists(await accountId(req, res)));
};

export const addCustomPlaylist = async (req: Request, res: Response) => {
  res.json(await createCustomPlaylist(await accountId(req, res), req.body));
};

export const editCustomPlaylist = async (req: Request, res: Response) => {
  res.json(await updateCustomPlaylist(await accountId(req, res), routeId(req), req.body));
};

export const removeCustomPlaylist = async (req: Request, res: Response) => {
  await deleteCustomPlaylist(await accountId(req, res), routeId(req));
  res.json({ success: true });
};

export const listSchedules = async (req: Request, res: Response) => {
  res.json(await getSchedules(await accountId(req, res)));
};

export const addSchedule = async (req: Request, res: Response) => {
  res.json(await createSchedule(await accountId(req, res), req.body));
};

export const editSchedule = async (req: Request, res: Response) => {
  res.json(await updateSchedule(await accountId(req, res), routeId(req), req.body));
};

export const removeSchedule = async (req: Request, res: Response) => {
  await deleteSchedule(await accountId(req, res), routeId(req));
  res.json({ success: true });
};
