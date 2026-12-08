/** 與前端專案 `app/types/music-therapy.ts` 相同形狀 */

export interface MusicTrack {
  id: string | number;
  title: string;
  intro?: string;
  src: string;
  /** 使用者為此曲目指定的脈輪參數：0 平衡、1～9 各脈輪、99 整體 */
  chakra?: number;
  [key: string]: unknown;
}

export type MusicTrackGroups = Record<string, MusicTrack[]>;

export interface MusicPlaylist {
  id: string;
  title: string;
  intro?: string;
  content: MusicTrack[];
  source?: "default" | "personal";
}

export interface MusicPlaylistCollections {
  numbers: MusicPlaylist[];
  fiveElements: MusicPlaylist[];
  custom: MusicPlaylist[];
}

export interface MusicScheduleInput {
  /** HH:mm */
  time: string;
  /** 0（週日）～6 */
  weekdays: number[];
  playlistId: string;
  fadeInSeconds: number;
  enabled: boolean;
}

export interface MusicScheduleRecord extends MusicScheduleInput {
  id: string;
}

export interface MusicSchedule extends MusicScheduleRecord {
  /** 清單已刪除或下架時為 null */
  playlistTitle: string | null;
}
