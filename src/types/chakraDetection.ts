/** 與前端專案 `app/types/chakra-detection.ts`、`app/constants/chakraDetection.ts` 相同 */

export const CHAKRA_SELF_SUBJECT_ID = "self";

export const CHAKRA_KEYS = ["root", "sacral", "navel", "waist", "solar_plexus", "heart", "pineal", "third_eye", "crown"] as const;
export const FIVE_ELEMENT_KEYS = ["wood", "fire", "earth", "metal", "water"] as const;
export const HEAVENLY_STEM_KEYS = ["jia", "yi", "bing", "ding", "wu", "ji", "geng", "xin", "ren", "gui"] as const;
export const MERIDIAN_KEYS = [
  "lung", "largeIntestine", "stomach", "spleen", "heart", "smallIntestine",
  "bladder", "kidney", "pericardium", "tripleBurner", "gallbladder", "liver",
] as const;
export const ENERGY_DETECTION_CHART_IDS = [
  "small_brain", "green_brain_left", "green_brain_right", "back_brain", "front_brain", "right_brain", "left_brain",
  "heart", "liver", "spleen", "lung_right", "lung_left", "kidney", "stomach", "intestine", "bladder",
] as const;

export const CHAKRA_VOICE_MAX_BYTES = 10 * 1024 * 1024;
export const CHAKRA_PHOTO_MAX_BYTES = 5 * 1024 * 1024;

export type ChakraKey = typeof CHAKRA_KEYS[number];
export type FiveElementKey = typeof FIVE_ELEMENT_KEYS[number];
export type HeavenlyStemKey = typeof HEAVENLY_STEM_KEYS[number];
export type MeridianKey = typeof MERIDIAN_KEYS[number];
export type EnergyChartId = typeof ENERGY_DETECTION_CHART_IDS[number];
export type ChakraEnergyStatus = "vigorous" | "balanced" | "resting";

export interface ChakraDetectionResult {
  id: string;
  subjectId: string;
  completedAt: string;
  energyRatio: {
    baseline: number;
    baseEnergy: number;
    activityIndex: number;
    deltaPercent: number;
    status: ChakraEnergyStatus;
  };
  chakras: { key: ChakraKey; value: number }[];
  peakChakra: ChakraKey;
  fiveElements: { key: FiveElementKey; percent: number }[];
  dominantElement: FiveElementKey;
  stems: { key: HeavenlyStemKey; value: number }[];
  dominantStems: HeavenlyStemKey[];
  meridians: { key: MeridianKey; score: number }[];
}

export interface DetectionQuota {
  cooldownMinutes: number;
  dailyLimit: number | null;
  usedToday: number;
  nextAvailableAt: string | null;
}

export interface ChakraDetectionOverview {
  latest: ChakraDetectionResult | null;
  history: ChakraDetectionResult[];
  quota: DetectionQuota;
  serverTime: string;
}

export interface EnergyChartDetectionRecord {
  id: string;
  subjectId: string;
  chartId: EnergyChartId;
  completedAt: string;
  analysis: null;
}

export interface EnergyDetectionOverview {
  charts: { chartId: EnergyChartId; history: EnergyChartDetectionRecord[]; quota: DetectionQuota }[];
  serverTime: string;
}
