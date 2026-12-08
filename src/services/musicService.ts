import { musicPlaylistModel, musicScheduleModel, type PlaylistInput } from "../models/musicModel.js";
import type {
  MusicPlaylist,
  MusicPlaylistCollections,
  MusicSchedule,
  MusicScheduleInput,
  MusicScheduleRecord,
  MusicTrack,
  MusicTrackGroups,
} from "../types/music.js";
import { HttpError } from "../utils/httpError.js";
import { getDefaultMusic, getRecommendedPlaylists } from "./contentService.js";

/** 規則與前端專案相同（`app/features/music-therapy/schedule.ts`、`app/constants/chakraDetection.ts`） */
const MAX_PLAYLIST_TRACKS = 50;
const MAX_PLAYLIST_TITLE_LENGTH = 100;
const MAX_PLAYLIST_INTRO_LENGTH = 250;
const SCHEDULE_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const SCHEDULE_FADE_IN_SECONDS = [0, 10, 30, 60];
const SCHEDULE_MAX_COUNT = 20;
/** 脈輪參數值：0 平衡、1～9 各脈輪、99 整體 */
const isChakraValue = (value: unknown) => Number.isInteger(value) && ((value as number) >= 0 && (value as number) <= 9 || value === 99);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const getAvailableTracks = async (): Promise<MusicTrack[]> => (
  Object.values(await getDefaultMusic() as MusicTrackGroups).flat()
);

const getCollections = () => getRecommendedPlaylists() as Promise<MusicPlaylistCollections>;

const requireUuid = (value: string | undefined, message: string) => {
  if (!value || !UUID_PATTERN.test(value)) throw new HttpError(400, message);
  return value;
};

// ---- 個人播放清單 ----

interface PlaylistPayload {
  title: string;
  intro: string;
  trackIds: string[];
  trackChakra: Record<string, number>;
}

const normalizePlaylistPayload = (payload: unknown): PlaylistPayload => {
  if (!payload || typeof payload !== "object") throw new HttpError(400, "Playlist data is required.");

  const candidate = payload as Record<string, unknown>;
  const title = typeof candidate.title === "string" ? candidate.title.trim() : "";
  const intro = typeof candidate.intro === "string" ? candidate.intro.trim() : "";
  const trackIds = candidate.trackIds;
  const trackChakra = candidate.trackChakra ?? {};

  if (!title || title.length > MAX_PLAYLIST_TITLE_LENGTH) throw new HttpError(400, "Playlist title is invalid.");
  if (intro.length > MAX_PLAYLIST_INTRO_LENGTH) throw new HttpError(400, "Playlist description is too long.");

  if (
    !Array.isArray(trackIds)
    || trackIds.length === 0
    || trackIds.length > MAX_PLAYLIST_TRACKS
    || !trackIds.every(id => typeof id === "string" && id.length > 0 && id.length <= 100)
    || new Set(trackIds).size !== trackIds.length
  ) {
    throw new HttpError(400, "Playlist tracks are invalid.");
  }

  if (
    !trackChakra
    || typeof trackChakra !== "object"
    || Array.isArray(trackChakra)
    || !Object.entries(trackChakra).every(([id, value]) => trackIds.includes(id) && isChakraValue(value))
  ) {
    throw new HttpError(400, "Playlist chakra is invalid.");
  }

  return { title, intro, trackIds, trackChakra: trackChakra as Record<string, number> };
};

/** 曲目一律取自音樂目錄，前端只能指定曲目 ID 與脈輪參數 */
const resolveTracks = async (trackIds: string[], trackChakra: Record<string, number>): Promise<MusicTrack[]> => {
  const available = new Map((await getAvailableTracks()).map(track => [String(track.id), track]));
  const tracks = trackIds.map(id => available.get(id));
  if (tracks.some(track => !track)) throw new HttpError(400, "One or more selected tracks are unavailable.");

  return (tracks as MusicTrack[]).map((track) => {
    const chakra = trackChakra[String(track.id)];
    return chakra === undefined ? track : { ...track, chakra };
  });
};

const buildPlaylistInput = async (payload: unknown): Promise<PlaylistInput> => {
  const normalized = normalizePlaylistPayload(payload);
  return {
    title: normalized.title,
    ...(normalized.intro ? { intro: normalized.intro } : {}),
    content: await resolveTracks(normalized.trackIds, normalized.trackChakra),
  };
};

/** 預設個人清單（所有會員相同）在前，接著是自己建立的清單 */
export const getCustomPlaylists = async (accountId: string): Promise<MusicPlaylist[]> => {
  const [collections, personal] = await Promise.all([getCollections(), musicPlaylistModel.findByAccountId(accountId)]);
  return [...collections.custom.map(playlist => ({ ...playlist, source: "default" as const })), ...personal];
};

export const createCustomPlaylist = async (accountId: string, payload: unknown) => (
  musicPlaylistModel.create(accountId, await buildPlaylistInput(payload))
);

export const updateCustomPlaylist = async (accountId: string, rawPlaylistId: string | undefined, payload: unknown) => {
  const playlistId = requireUuid(rawPlaylistId, "Playlist ID is invalid.");
  const playlist = await musicPlaylistModel.update(playlistId, accountId, await buildPlaylistInput(payload));
  if (!playlist) throw new HttpError(404, "Playlist not found.");
  return playlist;
};

export const deleteCustomPlaylist = async (accountId: string, rawPlaylistId: string | undefined) => {
  const playlistId = requireUuid(rawPlaylistId, "Playlist ID is invalid.");
  if (!await musicPlaylistModel.delete(playlistId, accountId)) throw new HttpError(404, "Playlist not found.");
};

// ---- 預約播放 ----

/** 可預約的清單：推薦清單、預設個人清單與自己建立的清單 */
const getPlaylistTitles = async (accountId: string) => {
  const [collections, personal] = await Promise.all([getCollections(), musicPlaylistModel.findByAccountId(accountId)]);
  const { numbers, fiveElements, custom } = collections;
  return new Map<string, string>(
    [...numbers, ...fiveElements, ...custom, ...personal].map(playlist => [playlist.id, playlist.title]),
  );
};

const toSchedule = (schedule: MusicScheduleRecord, titles: Map<string, string>): MusicSchedule => ({
  ...schedule,
  playlistTitle: titles.get(schedule.playlistId) ?? null,
});

const normalizeSchedulePayload = (payload: unknown, titles: Map<string, string>): MusicScheduleInput => {
  if (!payload || typeof payload !== "object") throw new HttpError(400, "Schedule data is required.");

  const { time, weekdays, playlistId, fadeInSeconds, enabled } = payload as Record<string, unknown>;

  if (typeof time !== "string" || !SCHEDULE_TIME_PATTERN.test(time)) throw new HttpError(400, "Schedule time is invalid.");

  if (
    !Array.isArray(weekdays)
    || weekdays.length === 0
    || !weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6)
    || new Set(weekdays).size !== weekdays.length
  ) {
    throw new HttpError(400, "Schedule weekdays are invalid.");
  }

  if (typeof playlistId !== "string" || !titles.has(playlistId)) throw new HttpError(400, "Schedule playlist is unavailable.");
  if (typeof fadeInSeconds !== "number" || !SCHEDULE_FADE_IN_SECONDS.includes(fadeInSeconds)) {
    throw new HttpError(400, "Schedule fade-in is invalid.");
  }
  if (typeof enabled !== "boolean") throw new HttpError(400, "Schedule enabled flag is invalid.");

  return {
    time,
    weekdays: [...(weekdays as number[])].sort((left, right) => left - right),
    playlistId,
    fadeInSeconds,
    enabled,
  };
};

export const getSchedules = async (accountId: string) => {
  const [schedules, titles] = await Promise.all([musicScheduleModel.findByAccountId(accountId), getPlaylistTitles(accountId)]);
  return schedules.map(schedule => toSchedule(schedule, titles));
};

export const createSchedule = async (accountId: string, payload: unknown) => {
  const titles = await getPlaylistTitles(accountId);
  const input = normalizeSchedulePayload(payload, titles);
  if (await musicScheduleModel.countByAccountId(accountId) >= SCHEDULE_MAX_COUNT) {
    throw new HttpError(409, "Schedule limit reached.");
  }
  return toSchedule(await musicScheduleModel.create(accountId, input), titles);
};

export const updateSchedule = async (accountId: string, rawScheduleId: string | undefined, payload: unknown) => {
  const scheduleId = requireUuid(rawScheduleId, "Schedule ID is invalid.");
  const titles = await getPlaylistTitles(accountId);
  const schedule = await musicScheduleModel.update(scheduleId, accountId, normalizeSchedulePayload(payload, titles));
  if (!schedule) throw new HttpError(404, "Schedule not found.");
  return toSchedule(schedule, titles);
};

export const deleteSchedule = async (accountId: string, rawScheduleId: string | undefined) => {
  const scheduleId = requireUuid(rawScheduleId, "Schedule ID is invalid.");
  if (!await musicScheduleModel.delete(scheduleId, accountId)) throw new HttpError(404, "Schedule not found.");
};
