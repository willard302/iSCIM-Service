import type { Request, Response } from "express";
import { HttpError } from "../utils/httpError.js";
import {
  findNearestLocation,
  getActivities,
  getAllCountries,
  getCityCoordinates,
  getCities,
  getDefaultMusic,
  getFiveElementAdvancedCards,
  getGoldListDefaultMembers,
  getMemberships,
  getNumberAdvancedCards,
  getNumberCurrentHoroscopeHistory,
  getNumberHoroscopeImages,
  getNumberProfileMetrics,
  getPointPacks,
  getRecommendedPlaylists,
  getStoreServices,
  getUploadedMusic,
} from "../services/contentService.js";

export const getActivityContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getActivities());
};

export const getMembershipContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getMemberships());
};

export const getPointPackContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getPointPacks());
};

export const getStoreServiceContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getStoreServices());
};

export const getDefaultMusicContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getDefaultMusic());
};

export const getUploadedMusicContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getUploadedMusic());
};

export const getGoldListDefaultMemberContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getGoldListDefaultMembers());
};

export const getPlaylistContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getRecommendedPlaylists());
};

export const getNumberAdvancedCardContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getNumberAdvancedCards());
};

export const getFiveElementAdvancedCardContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getFiveElementAdvancedCards());
};

export const getNumberProfileMetricContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getNumberProfileMetrics());
};

export const getNumberHoroscopeImageContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getNumberHoroscopeImages());
};

export const getNumberCurrentHoroscopeHistoryContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getNumberCurrentHoroscopeHistory());
};

export const getCountryContent = async (_req: Request, res: Response) => {
  res.status(200).json(await getAllCountries());
};

export const getCityContent = async (req: Request, res: Response) => {
  const country = req.body?.country;
  if (typeof country !== "string" || !country.trim()) {
    throw new HttpError(400, "Country is required");
  }
  res.status(200).json({ cities: await getCities(country.trim()) });
};

export const getCoordinateContent = async (req: Request, res: Response) => {
  const { country, city } = req.body ?? {};
  if (typeof country !== "string" || !country || typeof city !== "string" || !city) {
    throw new HttpError(400, "Both country and city are required");
  }

  const result = await getCityCoordinates(country, city);
  if (!result) throw new HttpError(404, `No coordinates found for ${city}, ${country}`);
  res.status(200).json(result);
};

export const getReverseCoordinateContent = async (req: Request, res: Response) => {
  const { lat, lng } = req.body ?? {};
  if (typeof lat !== "number" || typeof lng !== "number"
    || !Number.isFinite(lat) || !Number.isFinite(lng)
    || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new HttpError(400, "Valid latitude and longitude are required");
  }

  const result = await findNearestLocation(lat, lng);
  if (!result) throw new HttpError(404, "No nearby city found");
  res.status(200).json(result);
};
