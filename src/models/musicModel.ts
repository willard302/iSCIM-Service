import { randomUUID } from "node:crypto";
import { query } from "../database/db.js";
import type { MusicPlaylist, MusicScheduleInput, MusicScheduleRecord, MusicTrack } from "../types/music.js";

interface PlaylistRow {
  id: string;
  title: string;
  intro: string | null;
  content: MusicTrack[];
}

interface ScheduleRow {
  id: string;
  time: string;
  weekdays: number[];
  playlist_id: string;
  fade_in_seconds: number;
  enabled: boolean;
}

export type PlaylistInput = Pick<MusicPlaylist, "title" | "intro" | "content">;

const toPlaylist = (row: PlaylistRow): MusicPlaylist => ({
  id: row.id,
  title: row.title,
  ...(row.intro ? { intro: row.intro } : {}),
  content: row.content,
  source: "personal",
});

const toSchedule = (row: ScheduleRow): MusicScheduleRecord => ({
  id: row.id,
  time: row.time,
  weekdays: [...row.weekdays],
  playlistId: row.playlist_id,
  fadeInSeconds: row.fade_in_seconds,
  enabled: row.enabled,
});

const PLAYLIST_COLUMNS = "id, title, intro, content";
const SCHEDULE_COLUMNS = "id, time, weekdays, playlist_id, fade_in_seconds, enabled";

export const musicPlaylistModel = {
  /** 新建立的在前 */
  async findByAccountId(accountId: string): Promise<MusicPlaylist[]> {
    const { rows } = await query<PlaylistRow>(
      `SELECT ${PLAYLIST_COLUMNS} FROM music_playlists WHERE account_id = $1 ORDER BY created_at DESC, id`,
      [accountId],
    );
    return rows.map(toPlaylist);
  },

  async create(accountId: string, input: PlaylistInput): Promise<MusicPlaylist> {
    const { rows: [row] } = await query<PlaylistRow>(
      `INSERT INTO music_playlists (id, account_id, title, intro, content)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING ${PLAYLIST_COLUMNS}`,
      [randomUUID(), accountId, input.title, input.intro ?? null, JSON.stringify(input.content)],
    );
    return toPlaylist(row!);
  },

  /** 不存在或不屬於此帳號時回傳 null */
  async update(playlistId: string, accountId: string, input: PlaylistInput): Promise<MusicPlaylist | null> {
    const { rows: [row] } = await query<PlaylistRow>(
      `UPDATE music_playlists SET title = $3, intro = $4, content = $5::jsonb, updated_at = now()
       WHERE id = $1 AND account_id = $2
       RETURNING ${PLAYLIST_COLUMNS}`,
      [playlistId, accountId, input.title, input.intro ?? null, JSON.stringify(input.content)],
    );
    return row ? toPlaylist(row) : null;
  },

  async delete(playlistId: string, accountId: string): Promise<boolean> {
    const { rows } = await query("DELETE FROM music_playlists WHERE id = $1 AND account_id = $2 RETURNING id", [playlistId, accountId]);
    return rows.length > 0;
  },
};

export const musicScheduleModel = {
  /** 依預約時間排序 */
  async findByAccountId(accountId: string): Promise<MusicScheduleRecord[]> {
    const { rows } = await query<ScheduleRow>(
      `SELECT ${SCHEDULE_COLUMNS} FROM music_schedules WHERE account_id = $1 ORDER BY time, created_at, id`,
      [accountId],
    );
    return rows.map(toSchedule);
  },

  async countByAccountId(accountId: string): Promise<number> {
    const { rows: [row] } = await query<{ count: number }>(
      "SELECT count(*)::int AS count FROM music_schedules WHERE account_id = $1",
      [accountId],
    );
    return row?.count ?? 0;
  },

  async create(accountId: string, input: MusicScheduleInput): Promise<MusicScheduleRecord> {
    const { rows: [row] } = await query<ScheduleRow>(
      `INSERT INTO music_schedules (id, account_id, time, weekdays, playlist_id, fade_in_seconds, enabled)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${SCHEDULE_COLUMNS}`,
      [randomUUID(), accountId, input.time, input.weekdays, input.playlistId, input.fadeInSeconds, input.enabled],
    );
    return toSchedule(row!);
  },

  async update(scheduleId: string, accountId: string, input: MusicScheduleInput): Promise<MusicScheduleRecord | null> {
    const { rows: [row] } = await query<ScheduleRow>(
      `UPDATE music_schedules
       SET time = $3, weekdays = $4, playlist_id = $5, fade_in_seconds = $6, enabled = $7, updated_at = now()
       WHERE id = $1 AND account_id = $2
       RETURNING ${SCHEDULE_COLUMNS}`,
      [scheduleId, accountId, input.time, input.weekdays, input.playlistId, input.fadeInSeconds, input.enabled],
    );
    return row ? toSchedule(row) : null;
  },

  async delete(scheduleId: string, accountId: string): Promise<boolean> {
    const { rows } = await query("DELETE FROM music_schedules WHERE id = $1 AND account_id = $2 RETURNING id", [scheduleId, accountId]);
    return rows.length > 0;
  },
};
