import { readdir, readFile, stat } from "node:fs/promises";
import type {
  LocationCityRecord,
  LocationCoordinateRecord,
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
let coordinateIndexPromise: Promise<Array<[number, number, string, string]>> | undefined;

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
  coordinateIndexPromise ??= readJson<Array<[number, number, string, string]>>(
    "locations/city-coordinate-index.json",
  );
  const [coordinateIndex, countries] = await Promise.all([coordinateIndexPromise, getCountries()]);
  let nearest: LocationCoordinateRecord | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (const row of coordinateIndex) {
    const latitude = row[0];
    const longitude = row[1];
    const latitudeDelta = (latitude - lat) * Math.PI / 180;
    const longitudeDelta = (longitude - lng) * Math.PI / 180;
    const a = Math.sin(latitudeDelta / 2) ** 2
      + Math.cos(lat * Math.PI / 180) * Math.cos(latitude * Math.PI / 180)
      * Math.sin(longitudeDelta / 2) ** 2;
    const distance = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = {
        lat: latitude,
        lng: longitude,
        countryCode: row[2],
        city: row[3],
      };
    }
  }

  if (!nearest) return null;
  const country = countries.find(item => item.code === nearest?.countryCode);
  if (!country) return null;

  return {
    country: { value: country.code, label: country.name },
    city: nearest.city,
    coordinates: { lat: nearest.lat, lng: nearest.lng },
  };
};
