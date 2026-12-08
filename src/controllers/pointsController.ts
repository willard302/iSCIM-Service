import type { Request, Response } from "express";
import { requireMinimumLevel, requireSignedInUser } from "../services/authService.js";
import { drawLottery, getLotteryOverview } from "../services/lotteryService.js";
import {
  addPointTransferFavorite,
  getPointTransferOverview,
  getPointTransferRecipient,
  listPointTransactions,
  removePointTransferFavorite,
  transferPoints,
} from "../services/pointsService.js";

const signedInId = async (req: Request, res: Response) => String((await requireSignedInUser({ req, res })).id);
// 點數轉讓限黃金會員以上
const goldMemberId = async (req: Request, res: Response) => String((await requireMinimumLevel({ req, res }, "gold")).id);

export const getTransactions = async (req: Request, res: Response) => {
  res.json(await listPointTransactions(await signedInId(req, res)));
};

export const getTransferOverview = async (req: Request, res: Response) => {
  res.json(await getPointTransferOverview(await goldMemberId(req, res)));
};

export const getTransferRecipient = async (req: Request, res: Response) => {
  res.json(await getPointTransferRecipient(await goldMemberId(req, res), req.query.email));
};

export const postTransfer = async (req: Request, res: Response) => {
  res.json(await transferPoints(await goldMemberId(req, res), req.body));
};

export const postTransferFavorite = async (req: Request, res: Response) => {
  res.json(await addPointTransferFavorite(await goldMemberId(req, res), req.body));
};

export const deleteTransferFavorite = async (req: Request, res: Response) => {
  res.json(await removePointTransferFavorite(await goldMemberId(req, res), req.params.code));
};

export const getLottery = async (req: Request, res: Response) => {
  res.json(await getLotteryOverview(await signedInId(req, res)));
};

export const postLotteryDraw = async (req: Request, res: Response) => {
  res.json(await drawLottery(await signedInId(req, res), req.body));
};
