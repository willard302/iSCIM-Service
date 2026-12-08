import type { Request, Response } from "express";
import { requireMinimumLevel } from "../services/authService.js";
import { getGoldList, saveGoldList } from "../services/goldListService.js";

// 黃金名單限黃金會員以上
const ownerId = async (req: Request, res: Response) => String((await requireMinimumLevel({ req, res }, "gold")).id);

export const getList = async (req: Request, res: Response) => {
  res.json(await getGoldList(await ownerId(req, res)));
};

export const putList = async (req: Request, res: Response) => {
  res.json(await saveGoldList(await ownerId(req, res), req.body));
};
