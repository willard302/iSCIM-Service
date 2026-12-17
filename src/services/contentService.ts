import { readdir, readFile, stat } from "node:fs/promises";
import type {
  LocationCityRecord,
  LocationCountryRecord,
} from "../types/content.js";

const CONTENT_DIRECTORY = new URL("../../data/content/", import.meta.url);
const LOCATIONS_DIRECTORY = new URL("locations/", CONTENT_DIRECTORY);
const CITIES_DIRECTORY = new URL("cities/", LOCATIONS_DIRECTORY);
const cityCache = new Map<string, Promise<LocationCityRecord[]>>();

const readJson = async <T>(path: string): Promise<T> => (
  JSON.parse(await readFile(new URL(path, CONTENT_DIRECTORY), "utf8")) as T
);

/** 快取內容由所有請求共用，凍結以防呼叫端修改後影響其他請求 */
const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
};

const contentCache = new Map<string, { mtimeMs: number; size: number; data: Promise<unknown> }>();

/**
 * 商城、音樂、卡片目錄等內容檔：解析結果快取在記憶體，每次只 stat 確認檔案未變更；
 * 換檔後不需重啟即生效。回傳的物件已凍結，需要修改時請先複製
 */
const readContent = async <T = unknown>(path: string): Promise<T> => {
  const { mtimeMs, size } = await stat(new URL(path, CONTENT_DIRECTORY));
  const cached = contentCache.get(path);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.data as Promise<T>;

  const data = readJson<T>(path).then(deepFreeze);
  contentCache.set(path, { mtimeMs, size, data });
  data.catch(() => {
    if (contentCache.get(path)?.data === data) contentCache.delete(path);
  });
  return data;
};

let countriesPromise: Promise<LocationCountryRecord[]> | undefined;
let cityCodesPromise: Promise<Set<string>> | undefined;

/** `city-coordinate-index.json` 的一筆：[緯度, 經度, 國家代碼, 城市名稱] */
type CoordinateRow = [number, number, string, string];

/** 依緯度排序的城市座標；`order` 為在原始檔中的位置，距離相同時取原始檔中較前面的城市 */
interface CoordinateIndex {
  latitudes: Float64Array;
  rows: CoordinateRow[];
  order: Uint32Array;
}

let coordinateIndexPromise: Promise<CoordinateIndex> | undefined;

const getCoordinateIndex = () => {
  coordinateIndexPromise ??= readJson<CoordinateRow[]>("locations/city-coordinate-index.json").then((source) => {
    const positions = source.map((_, index) => index).sort((a, b) => source[a]![0] - source[b]![0] || a - b);
    return {
      latitudes: Float64Array.from(positions, position => source[position]![0]),
      rows: positions.map(position => source[position]!),
      order: Uint32Array.from(positions),
    };
  });
  coordinateIndexPromise.catch(() => {
    coordinateIndexPromise = undefined;
  });
  return coordinateIndexPromise;
};

const toRadians = (degrees: number) => degrees * Math.PI / 180;

/** 兩點的球面中心角（弧度，haversine） */
const angularDistance = (lat1: number, lng1: number, lat2: number, lng2: number) => {
  const latitudeDelta = toRadians(lat2 - lat1);
  const longitudeDelta = toRadians(lng2 - lng1);
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

/** 第一個緯度 ≥ `lat` 的位置 */
const lowerBound = (latitudes: Float64Array, lat: number) => {
  let low = 0;
  let high = latitudes.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (latitudes[middle]! < lat) low = middle + 1;
    else high = middle;
  }
  return low;
};

// 浮點誤差的容許量，確保距離相同的城市不會因誤差被略過
const DISTANCE_EPSILON = 1e-12;

/**
 * 最近的城市。兩點的球面距離不小於緯度差，因此從查詢緯度往南北兩側依緯度由近到遠檢查，
 * 緯度差超過目前最近距離後即可停止，不必計算全部 4 萬多筆
 */
const findNearestCoordinate = ({ latitudes, rows, order }: CoordinateIndex, lat: number, lng: number) => {
  let nearest = -1;
  let nearestDistance = Number.POSITIVE_INFINITY;

  const consider = (position: number) => {
    const row = rows[position]!;
    const distance = angularDistance(lat, lng, row[0], row[1]);
    if (distance < nearestDistance || (distance === nearestDistance && order[position]! < order[nearest]!)) {
      nearest = position;
      nearestDistance = distance;
    }
  };

  let north = lowerBound(latitudes, lat);
  let south = north - 1;
  while (north < rows.length || south >= 0) {
    const northGap = north < rows.length ? toRadians(latitudes[north]! - lat) : Number.POSITIVE_INFINITY;
    const southGap = south >= 0 ? toRadians(lat - latitudes[south]!) : Number.POSITIVE_INFINITY;
    if (Math.min(northGap, southGap) > nearestDistance + DISTANCE_EPSILON) break;

    if (northGap <= southGap) consider(north++);
    else consider(south--);
  }

  return nearest === -1 ? null : rows[nearest]!;
};

const getCountries = () => {
  countriesPromise ??= readJson<LocationCountryRecord[]>("locations/global-country.json");
  return countriesPromise;
};

const getCityCodes = () => {
  cityCodesPromise ??= readdir(CITIES_DIRECTORY).then((fileNames) => new Set(
    fileNames.filter((fileName) => fileName.endsWith(".json")).map((fileName) => fileName.slice(0, -5)),
  ));
  return cityCodesPromise;
};

const resolveCountry = async (value: string) => {
  const countries = await getCountries();
  const normalized = value.toLocaleLowerCase();
  return countries.find(country => country.code === value.toUpperCase())
    ?? countries.find(country => country.name.toLocaleLowerCase() === normalized);
};

const getCountryCities = async (country: string) => {
  const record = await resolveCountry(country);
  if (!record || !(await getCityCodes()).has(record.code)) {
    return { country: record ?? null, cities: [] as LocationCityRecord[] };
  }

  let cities = cityCache.get(record.code);
  if (!cities) {
    cities = readJson<LocationCityRecord[]>(`locations/cities/${record.code}.json`);
    cityCache.set(record.code, cities);
    cities.catch(() => cityCache.delete(record.code));
  }

  return { country: record, cities: await cities };
};

export const getActivities = () => readContent("activities.json");
export const getMemberships = () => readContent("store-memberships.json");
export const getPointPacks = () => readContent("store-point-packs.json");
export const getStoreServices = () => readContent("store-services.json");
export const getDefaultMusic = () => readContent("music-default.json");
export const getUploadedMusic = () => readContent("music-upload.json");
export const getGoldListDefaultMembers = () => readContent("gold-list-default.json");
export const getRecommendedPlaylists = async () => ({
  numbers: await readContent("playlist-default-numbers.json"),
  fiveElements: await readContent("playlist-default-five-elements.json"),
  custom: await readContent("playlist-custom.json"),
});

export const getNumberAdvancedCards = () => readContent("cosmos/numbers-advanced-cards.json");
export const getFiveElementAdvancedCards = () => readContent("cosmos/five-elements-advanced-cards.json");

export const getNumberProfileMetrics = () => readContent("numbers/profile-metrics.json");
export const getNumberHoroscopeImages = () => readContent("numbers/horoscope-images.json");
export const getNumberCurrentHoroscopeHistory = () => readContent("numbers/current-horoscope-history.json");

export const getAllCountries = async () => (
  (await getCountries()).map(country => ({ value: country.code, label: country.name }))
);

export const getCities = async (country: string) => {
  const result = await getCountryCities(country);
  return result.cities.map(city => city.name);
};

export const getCityCoordinates = async (country: string, cityName: string) => {
  const result = await getCountryCities(country);
  const normalizedCityName = cityName.trim().toLocaleLowerCase();
  const city = result.cities.find(item => item.name.trim().toLocaleLowerCase() === normalizedCityName);
  if (!result.country || !city) return null;

  const [latitude, longitude] = city.geo.replace("，", ",").split(",");
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  return {
    name: `${city.name}, ${result.country.name}`,
    coordinates: { lat, lng },
  };
};

export const findNearestLocation = async (lat: number, lng: number) => {
  const [coordinateIndex, countries] = await Promise.all([getCoordinateIndex(), getCountries()]);
  const nearest = findNearestCoordinate(coordinateIndex, lat, lng);
  if (!nearest) return null;

  const [latitude, longitude, countryCode, city] = nearest;
  const country = countries.find(item => item.code === countryCode);
  if (!country) return null;

  return {
    country: { value: country.code, label: country.name },
    city,
    coordinates: { lat: latitude, lng: longitude },
  };
};
