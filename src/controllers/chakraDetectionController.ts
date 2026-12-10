import type { Request, Response } from "express";
import { requireMinimumLevel } from "../services/authService.js";
import {
  createChakraDetection,
  createEnergyDetections,
  getChakraDetectionOverview,
  getEnergyDetectionOverview,
  normalizeSubjectId,
} from "../services/chakraDetectionService.js";
import { CHAKRA_PHOTO_MAX_BYTES, CHAKRA_VOICE_MAX_BYTES } from "../types/chakraDetection.js";
import { HttpError } from "../utils/httpError.js";
import { readFormData } from "../utils/multipart.js";

// 脈輪檢測限白金會員
const ownerId = async (req: Request, res: Response) => String((await requireMinimumLevel({ req, res }, "platinum")).id);

export const getOverview = async (req: Request, res: Response) => {
  res.json(await getChakraDetectionOverview(await ownerId(req, res), normalizeSubjectId(req.query.subjectId)));
};

const readFile = (value: FormDataEntryValue | null | undefined) => (value instanceof Blob ? value : null);

/** multipart：`voice`（audio/*，≤10 MB）、`photo`（image/*，≤5 MB）、`subjectId`（選填） */
export const postDetection = async (req: Request, res: Response) => {
  const accountId = await ownerId(req, res);
  const formData = await readFormData(req);
  const voice = readFile(formData?.get("voice"));
  const photo = readFile(formData?.get("photo"));

  if (!voice?.size || !voice.type.startsWith("audio/")) throw new HttpError(400, "Voice recording is required.");
  if (!photo?.size || !photo.type.startsWith("image/")) throw new HttpError(400, "Photo is required.");
  if (voice.size > CHAKRA_VOICE_MAX_BYTES) throw new HttpError(400, "Voice recording must not exceed 10 MB.");
  if (photo.size > CHAKRA_PHOTO_MAX_BYTES) throw new HttpError(400, "Photo must not exceed 5 MB.");

  const subjectId = normalizeSubjectId(formData?.get("subjectId"));
  res.json(await createChakraDetection(accountId, subjectId, {
    voice: new Uint8Array(await voice.arrayBuffer()),
    photo: new Uint8Array(await photo.arrayBuffer()),
  }));
};

export const getEnergyOverview = async (req: Request, res: Response) => {
  res.json(await getEnergyDetectionOverview(await ownerId(req, res), normalizeSubjectId(req.query.subjectId)));
};

export const postEnergyDetections = async (req: Request, res: Response) => {
  res.json(await createEnergyDetections(await ownerId(req, res), req.body));
};
