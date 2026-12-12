import type { AdvancedCard, AdvancedCardScope, CosmosFeatureTheme, NumberCalculateRequest } from "../types/cosmos.js";
import type { NumberChartSetKind, NumberChartSetResult } from "../types/numberChart.js";
import type { StoreServiceCatalog } from "../types/store.js";
import type { User, UserLevel } from "../types/user.js";
import { signChartPath } from "../utils/chartSignature.js";
import { diffDays, getUtcToday, isIsoDate } from "../utils/date.js";
import { HttpError } from "../utils/httpError.js";
import { hasMinimumLevel } from "./authService.js";
import { getFiveElementAdvancedCards, getNumberAdvancedCards, getStoreServices } from "./contentService.js";
import { findListedMember } from "./goldListService.js";
import { listSupportedCardIds } from "./numberChartGenerator.js";
import { getCalculationCharts, getTodayCharts, upsertUserCharts } from "./numberChartsService.js";
import { parseCalculateRequest } from "./numbersService.js";
import { findMemberUnlockedFeatureIds, findOwnUnlockedFeatureIds } from "./unlockedFeatures.js";

/**
 * 進階分析卡片（數字與五行）。規則與前端專案原本的 `server/services/advancedCards.ts`、`numberCharts.ts` 相同：
 * - 未在商城上架的卡片為會員方案贈送項目，依卡片的 `minLevel` 開放（未設定者一般會員與訪客皆可看）
 * - 在商城上架的卡片以點數解鎖，買單項或組合包皆可
 * - 未解鎖時不回傳分析結果（`imageUrl`、`crashHesitation`）；付費卡片的 `imageUrl` 為有時效的簽章網址
 * - 數字卡片的圖改由圖卡組產生：個人（本人生日，需簽章）、今日與試算（只產生會員等級贈送的卡片；需等級的圖同樣簽章）
 */

const CARD_LOADERS: Record<CosmosFeatureTheme, () => Promise<AdvancedCard[]>> = {
  numbers: async () => await getNumberAdvancedCards() as AdvancedCard[],
  five_elements: async () => await getFiveElementAdvancedCards() as AdvancedCard[],
};

export const ADVANCED_CARD_SCOPES: readonly AdvancedCardScope[] = ["self", "today", "calculation"];
const FIVE_ELEMENTS_CHART_PREFIX = "/api/charts/five-elements/";
const USER_SET_PREFIX = "user-";

export const isAdvancedCardScope = (value: unknown): value is AdvancedCardScope =>
  ADVANCED_CARD_SCOPES.includes(value as AdvancedCardScope);

export const toScopedFiveElementsChartPath = (imageUrl: string, scope: AdvancedCardScope): string => {
  if (!imageUrl.startsWith(FIVE_ELEMENTS_CHART_PREFIX)) return imageUrl;
  const fileName = imageUrl.slice(FIVE_ELEMENTS_CHART_PREFIX.length);
  return `${FIVE_ELEMENTS_CHART_PREFIX}${scope}/${encodeURIComponent(fileName)}`;
};

/** 各卡片對應的商城服務 ID；不在商城上架的卡片為會員方案贈送項目，不在此表 */
const getFeatureIdsByCard = async (theme: CosmosFeatureTheme) => {
  const catalog = await getStoreServices() as StoreServiceCatalog;
  const features = theme === "numbers" ? catalog.numberFeatures : catalog.fiveElementFeatures;
  const featureIdsByCard = new Map<string, string[]>();
  for (const feature of features) {
    for (const cardId of feature.cardIds) {
      featureIdsByCard.set(cardId, [...(featureIdsByCard.get(cardId) ?? []), feature.id]);
    }
  }
  return featureIdsByCard;
};

const isLevelGated = (card: AdvancedCard) => card.minLevel !== undefined && card.minLevel !== "free";

/** 訪客比照一般會員，可看一般會員的贈送圖 */
const canViewGift = (card: AdvancedCard, level: UserLevel) => !isLevelGated(card) || hasMinimumLevel(level, card.minLevel!);

export const buildAdvancedCards = async (
  theme: CosmosFeatureTheme,
  level: UserLevel,
  unlockedFeatureIds: ReadonlySet<string>,
  scope: AdvancedCardScope = "self",
): Promise<AdvancedCard[]> => {
  const [featureIdsByCard, cards] = await Promise.all([getFeatureIdsByCard(theme), CARD_LOADERS[theme]()]);

  return cards.map((card) => {
    const featureIds = featureIdsByCard.get(card.id);
    const permission = featureIds ? featureIds.some(id => unlockedFeatureIds.has(id)) : canViewGift(card, level);
    const { crashHesitation, imageUrl, minLevel, ...rest } = card;
    const signed = Boolean(featureIds) || isLevelGated(card);
    const chartPath = imageUrl && theme === "five_elements"
      ? toScopedFiveElementsChartPath(imageUrl, scope)
      : imageUrl;
    return {
      ...rest,
      permission,
      ...(!permission && !featureIds && minLevel ? { requiredLevel: minLevel } : {}),
      ...(permission && chartPath ? { imageUrl: signed ? signChartPath(chartPath) : chartPath } : {}),
      ...(permission && crashHesitation ? { crashHesitation } : {}),
    };
  });
};

const ownUnlocks = async (user: User) => (
  new Set(user.level === "guest" || !user.id ? [] : await findOwnUnlockedFeatureIds(user.id))
);

/**
 * 五行進階卡片。`scope` 預設 `self` 為登入者本人（依本人解鎖狀態）；
 * `today` 與 `calculation` 分別使用今日、試算圖表素材，點數解鎖的卡片一律鎖住。
 */
export const getFiveElementsCards = async (user: User, scopeValue: unknown): Promise<AdvancedCard[]> => {
  if (scopeValue !== undefined && !isAdvancedCardScope(scopeValue)) {
    throw new HttpError(400, "scope must be self, today or calculation.");
  }
  const scope = scopeValue ?? "self";
  return buildAdvancedCards("five_elements", user.level, scope === "self" ? await ownUnlocks(user) : new Set(), scope);
};

export type ChartAccess = "public" | "signed";

/**
 * 五行圖表（`/api/charts/five-elements/:scope/:fileName`）的存取規則：任一張不限等級的贈送卡片使用的圖可公開取得；
 * 只被付費或限定等級的卡片使用的圖需簽章；沒有卡片使用的圖回 null。
 */
export const findFiveElementsChartAccess = async (path: string): Promise<ChartAccess | null> => {
  const [featureIdsByCard, cards] = await Promise.all([getFeatureIdsByCard("five_elements"), CARD_LOADERS.five_elements()]);
  let access: ChartAccess | null = null;
  for (const card of cards) {
    if (!card.imageUrl) continue;
    const cardPaths = ADVANCED_CARD_SCOPES.map(scope => toScopedFiveElementsChartPath(card.imageUrl ?? "", scope));
    if (!cardPaths.includes(path)) continue;
    if (!featureIdsByCard.has(card.id) && !isLevelGated(card)) return "public";
    access = "signed";
  }
  return access;
};

// ---- 數字圖卡組 ----

/** 會員本人的圖卡組含付費圖，一律需驗證簽章；今日與試算只有限定會員等級的圖需要。圖檔檔名為 `<卡片 ID>.<副檔名>` */
export const isSignedNumberChart = async (setId: string, fileName: string) => {
  if (setId.startsWith(USER_SET_PREFIX)) return true;
  const cardId = fileName.replace(/\.\w+$/, "");
  return (await CARD_LOADERS.numbers()).some(card => card.id === cardId && isLevelGated(card));
};

/** 有權限的卡片換成圖卡組的圖；圖卡組沒有的卡片不回傳圖片網址 */
const attachSetImages = async (cards: AdvancedCard[], set: NumberChartSetResult | null): Promise<AdvancedCard[]> => {
  const urlByCard = new Map(set?.cards.map(card => [card.cardId, card.url]));
  return Promise.all(cards.map(async ({ imageUrl: _staticImage, ...card }) => {
    const url = card.permission && set ? urlByCard.get(card.id) : undefined;
    if (!set || !url) return card;
    return { ...card, imageUrl: await isSignedNumberChart(set.setId, url.split("/").pop()!) ? signChartPath(url) : url };
  }));
};

/** 沒有可顯示的卡片時不產生圖卡組；只要求產生器支援的卡片 */
const loadSet = async (
  cards: AdvancedCard[],
  kind: NumberChartSetKind,
  load: (cardIds: string[]) => Promise<NumberChartSetResult>,
) => {
  const supported = new Set(await listSupportedCardIds(kind));
  const cardIds = cards.filter(card => card.permission && supported.has(card.id)).map(card => card.id);
  return cardIds.length ? await load(cardIds) : null;
};

const toChartInput = ({ birthDate, birthTime, gender }: NumberCalculateRequest) => ({
  birthDate,
  ...(birthTime ? { birthTime } : {}),
  ...(gender ? { gender } : {}),
});

/** 個人頁：登入且已設定生日時才有圖；訪客與未設定生日者只回傳卡片與權限 */
export const getOwnNumberCards = async (user: User): Promise<AdvancedCard[]> => {
  const cards = await buildAdvancedCards("numbers", user.level, await ownUnlocks(user));
  if (user.level === "guest" || !user.id || !user.birthday) return attachSetImages(cards, null);

  const userId = user.id;
  const input = { birthDate: user.birthday, ...(user.gender ? { gender: user.gender } : {}) };
  return attachSetImages(cards, await loadSet(cards, "user", cardIds => upsertUserCharts(userId, { ...input, cardIds })));
};

/** 今日頁：日期只接受 UTC 今日前後一天（依裝置時區判定的當地日期） */
export const getTodayNumberCards = async (user: User, date: unknown): Promise<AdvancedCard[]> => {
  if (!isIsoDate(date)) throw new HttpError(400, "Date must be YYYY-MM-DD.");
  if (Math.abs(diffDays(date, getUtcToday())) > 1) throw new HttpError(400, "Date is not today.");

  const cards = await buildAdvancedCards("numbers", user.level, new Set());
  return attachSetImages(cards, await loadSet(cards, "today", cardIds => getTodayCharts(date, cardIds)));
};

/** 試算頁：解鎖狀態只屬於會員本人，點數解鎖的卡片一律鎖住；贈送卡片依登入者等級開放 */
export const getCalculatedNumberCards = async (user: User, payload: unknown): Promise<AdvancedCard[]> => {
  const input = toChartInput(parseCalculateRequest(payload));
  const cards = await buildAdvancedCards("numbers", user.level, new Set());
  return attachSetImages(cards, await loadSet(cards, "calculation", cardIds => getCalculationCharts({ ...input, cardIds })));
};

// ---- 黃金名單成員 ----

/** 成員的進階分析卡片：`permission` 依名單擁有者的會員等級與替該成員解鎖的服務計算 */
export const getGoldListMemberAnalysis = async (owner: User, memberId: string) => {
  const ownerId = String(owner.id);
  const member = await findListedMember(ownerId, memberId);
  if (!member) throw new HttpError(404, "Gold list member not found.");

  const unlockedFeatureIds = (await findMemberUnlockedFeatureIds(ownerId)).get(memberId) ?? [];
  const unlocked = new Set(unlockedFeatureIds);
  const [numbers, fiveElements] = await Promise.all([
    buildAdvancedCards("numbers", owner.level, unlocked),
    buildAdvancedCards("five_elements", owner.level, unlocked),
  ]);
  return { member: { ...member, unlockedFeatureIds }, numbers, fiveElements };
};
