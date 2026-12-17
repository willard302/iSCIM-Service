import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";
import { createMember, expireServiceUnlocks, internal, request, restoreLegacyServiceUnlocks } from "./support.js";

const { resetRateLimits } = await import("../middlewares/rateLimit.js");
const { getGoldListDefaultMembers } = await import("../services/contentService.js");

const ADVANCED_FEATURE = "82e6b0cd-4d7f-4e2f-bc21-67d9dfbc3001";
const PREMIUM_FEATURE = "82e6b0cd-4d7f-4e2f-bc21-67d9dfbc3002";
const BUNDLE_ID = "cc.iscim.app";

// App Store Server API 的假回應：transaction ID → JWS payload
const appleTransactions = new Map<string, Record<string, unknown>>();
const toJws = (payload: Record<string, unknown>) => [
  Buffer.from(JSON.stringify({ alg: "ES256" })).toString("base64url"),
  Buffer.from(JSON.stringify(payload)).toString("base64url"),
  "signature",
].join(".");

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://api.storekit-sandbox.itunes.apple.com/inApps/v1/transactions/")) {
    const payload = appleTransactions.get(decodeURIComponent(url.split("/").pop()!));
    return payload
      ? new Response(JSON.stringify({ signedTransactionInfo: toJws(payload) }), { status: 200 })
      : new Response("{}", { status: 404 });
  }
  if (url.startsWith("https://api.storekit.itunes.apple.com/")) return new Response("{}", { status: 404 });
  return realFetch(input, init);
}) as typeof fetch;

process.env.APP_STORE_ISSUER_ID = "issuer";
process.env.APP_STORE_KEY_ID = "KEY123";
process.env.APP_STORE_BUNDLE_ID = BUNDLE_ID;
process.env.APP_STORE_PRIVATE_KEY = generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const appleTransaction = (transactionId: string, productId: string, accountId: string, extra: Record<string, unknown> = {}) => {
  appleTransactions.set(transactionId, {
    transactionId,
    productId,
    bundleId: BUNDLE_ID,
    appAccountToken: accountId.toUpperCase(),
    purchaseDate: Date.now(),
    environment: "Sandbox",
    ...extra,
  });
};

const unlock = (token: string, body: unknown) => request("POST", "/api/store/services/unlock", { token, body });

describe("store catalog", () => {
  it("serves the catalog to everyone", async () => {
    for (const path of ["/api/store/memberships", "/api/store/point-packs", "/api/store/services"]) {
      assert.equal((await request("GET", path)).status, 200, path);
    }
    assert.deepEqual((await request("GET", "/api/store/services/unlocked")).body, { featureIds: [], expiresAt: {} });
  });
});

describe("service unlock", () => {
  it("charges catalog prices once and rejects duplicates", async () => {
    const member = await createMember({ level: "premium", points: 100 });

    assert.equal((await unlock(member.token, { featureIds: [] })).status, 400);
    assert.equal((await unlock(member.token, { featureIds: ["unknown"] })).status, 400);

    const unlocked = await unlock(member.token, { featureIds: [ADVANCED_FEATURE, PREMIUM_FEATURE, ADVANCED_FEATURE] });
    assert.equal(unlocked.status, 200);
    assert.deepEqual(
      { featureIds: unlocked.body.featureIds, points: unlocked.body.points, balance: unlocked.body.balance },
      { featureIds: [ADVANCED_FEATURE, PREMIUM_FEATURE], points: 60, balance: 40 },
    );

    const duplicate = await unlock(member.token, { featureIds: [PREMIUM_FEATURE] });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(duplicate.body.data, { reason: "already-unlocked" });

    const insufficient = await unlock(member.token, { featureIds: ["music_therapy"] });
    assert.equal(insufficient.status, 409);
    assert.deepEqual(insufficient.body.data, { reason: "insufficient-points" });

    const status = await request("GET", "/api/store/services/unlocked", { token: member.token });
    assert.deepEqual(status.body.featureIds.sort(), [ADVANCED_FEATURE, PREMIUM_FEATURE].sort());

    const history = await request("GET", "/api/points/transactions", { token: member.token });
    assert.deepEqual(history.body.map((item: { type: string; amount: number }) => [item.type, item.amount]), [["service_unlock", -60]]);
  });

  it("checks the membership qualification", async () => {
    const free = await createMember({ points: 100 });
    for (const featureId of [ADVANCED_FEATURE, PREMIUM_FEATURE, "music_therapy"]) {
      assert.equal((await unlock(free.token, { featureIds: [featureId] })).status, 403, featureId);
    }
    for (const level of ["gold_plus", "diamond"]) {
      const member = await createMember({ level, points: 100 });
      assert.equal((await unlock(member.token, { featureIds: [PREMIUM_FEATURE] })).status, 200, level);
    }
    const advanced = await createMember({ level: "advanced", points: 100 });
    assert.equal((await unlock(advanced.token, { featureIds: ["music_therapy"] })).status, 200);
    assert.equal(await (await request("GET", "/api/auth/me", { token: free.token })).body.points, 100);
  });

  it("does not double charge under concurrent unlocks", async () => {
    const member = await createMember({ level: "advanced", points: 100 });
    const results = await Promise.all(Array.from({ length: 4 }, () => unlock(member.token, { featureIds: [ADVANCED_FEATURE] })));
    assert.equal(results.filter(result => result.status === 200).length, 1);
    assert.equal((await request("GET", "/api/auth/me", { token: member.token })).body.points, 70);
  });

  it("unlocks music therapy for 30 days and allows renewing only after it expires", async () => {
    const member = await createMember({ level: "advanced", points: 230 });
    const unlockMusic = () => unlock(member.token, { featureIds: ["music_therapy"] });
    const unlockStatus = async () => (await request("GET", "/api/store/services/unlocked", { token: member.token })).body;

    // 分析圖為永久解鎖，不列出到期時間
    assert.equal((await unlock(member.token, { featureIds: [ADVANCED_FEATURE] })).status, 200);
    const { body: { unlockedAt } } = await unlockMusic();
    const expectedExpiry = new Date(Date.parse(unlockedAt) + 30 * 86_400_000).toISOString();
    assert.deepEqual(await unlockStatus(), {
      featureIds: [ADVANCED_FEATURE, "music_therapy"],
      expiresAt: { music_therapy: expectedExpiry },
    });

    const duplicate = await unlockMusic();
    assert.equal(duplicate.status, 409);
    assert.deepEqual(duplicate.body.data, { reason: "already-unlocked" });

    await expireServiceUnlocks(member.id);
    assert.deepEqual(await unlockStatus(), { featureIds: [ADVANCED_FEATURE], expiresAt: {} });

    await restoreLegacyServiceUnlocks(member.id, 31);
    assert.deepEqual(await unlockStatus(), { featureIds: [ADVANCED_FEATURE], expiresAt: {} });

    const renewed = await unlockMusic();
    assert.equal(renewed.status, 200);
    assert.equal(renewed.body.balance, 0);
    assert.ok(Date.parse((await unlockStatus()).expiresAt.music_therapy) >= Date.parse(expectedExpiry));
  });
});

describe("gold list", () => {
  const member = (id: string, birthDate = "1990-01-01") => ({ id, name: `Member ${id}`, birthDate, country: "TW" });

  it("requires a gold member and starts from the default list", async () => {
    assert.equal((await request("GET", "/api/gold-list")).status, 401);
    const free = await createMember();
    assert.equal((await request("GET", "/api/gold-list", { token: free.token })).status, 403);

    const gold = await createMember({ level: "gold" });
    const list = await request("GET", "/api/gold-list", { token: gold.token });
    assert.equal(list.status, 200);
    // 預設名單內容會更換，筆數以預設檔為準
    assert.equal(list.body.length, (await getGoldListDefaultMembers() as unknown[]).length);
    assert.equal((await request("PUT", "/api/gold-list", { token: gold.token, body: {} })).status, 400);
  });

  it("limits the list to 1000 members", async () => {
    const gold = await createMember({ level: "gold" });
    const save = (count: number) => request("PUT", "/api/gold-list", {
      token: gold.token,
      body: { members: Array.from({ length: count }, (_, index) => member(`m${index}`)) },
    });
    assert.equal((await save(1000)).status, 200);
    const rejected = await save(1001);
    assert.equal(rejected.status, 409);
    assert.deepEqual(rejected.body.data, { reason: "member-limit", limit: 1000 });
  });

  it("unlocks services for a listed member and locks the member birth data", async () => {
    const gold = await createMember({ level: "gold", points: 500 });
    const saved = await request("PUT", "/api/gold-list", {
      token: gold.token,
      body: { members: [member("m1"), { id: "m2", name: "No Birth" }, { id: "bad" }, { ...member("m3"), unlockedFeatureIds: ["forged"] }] },
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.map((item: { id: string }) => item.id), ["m1", "m2", "m3"]);
    assert.equal(saved.body[2].unlockedFeatureIds, undefined);

    assert.equal((await unlock(gold.token, { featureIds: [ADVANCED_FEATURE], memberId: "missing" })).status, 404);
    assert.equal((await unlock(gold.token, { featureIds: [ADVANCED_FEATURE], memberId: "m2" })).status, 400);
    assert.equal((await unlock(gold.token, { featureIds: ["music_therapy"], memberId: "m1" })).status, 400);

    const unlocked = await unlock(gold.token, { featureIds: [ADVANCED_FEATURE], memberId: "m1" });
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.body.memberId, "m1");
    // 替成員解鎖不影響本人
    assert.equal((await unlock(gold.token, { featureIds: [ADVANCED_FEATURE] })).status, 200);

    const list = await request("GET", "/api/gold-list", { token: gold.token });
    assert.deepEqual(list.body[0].unlockedFeatureIds, [ADVANCED_FEATURE]);

    const changed = await request("PUT", "/api/gold-list", { token: gold.token, body: { members: [member("m1", "1991-01-01")] } });
    assert.equal(changed.status, 409);
    assert.deepEqual(changed.body.data, { reason: "member-birth-locked", memberId: "m1" });
    assert.equal((await request("PUT", "/api/gold-list", { token: gold.token, body: { members: [{ ...member("m1"), name: "Renamed" }] } })).status, 200);

    const renamed = (await request("GET", "/api/gold-list", { token: gold.token })).body[0];
    assert.equal(renamed.name, "Renamed");
    assert.deepEqual(renamed.unlockedFeatureIds, [ADVANCED_FEATURE]);
  });
});

describe("membership questionnaire", () => {
  it("upgrades free members to lifetime advanced", async () => {
    const free = await createMember();
    const response = await request("POST", "/api/store/memberships/questionnaire", { token: free.token });
    assert.equal(response.status, 200);
    assert.equal(response.body.level, "advanced");
    assert.equal(response.body.levelExpiresAt, undefined);

    const gold = await createMember({ level: "gold" });
    assert.equal((await request("POST", "/api/store/memberships/questionnaire", { token: gold.token })).body.level, "gold");
  });
});

describe("in-app purchases", () => {
  const purchase = (token: string, body: unknown) => request("POST", "/api/store/iap/purchases", { token, body });

  it("credits a verified point pack once", async () => {
    const member = await createMember();
    appleTransaction("2000000001", "cc.iscim.app.points_10000", member.id);

    assert.equal((await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.points_10000" })).status, 400);
    assert.equal((await purchase(member.token, { store: "app_store", productId: "unknown", transactionId: "1" })).status, 400);
    assert.equal((await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.points_10000", transactionId: "404" })).status, 404);
    assert.equal((await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.points_500", transactionId: "2000000001" })).status, 400);

    const credited = await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.points_10000", transactionId: "2000000001" });
    assert.equal(credited.status, 200);
    assert.deepEqual(
      { orderNumber: credited.body.orderNumber, points: credited.body.points, rewardPoints: credited.body.rewardPoints, balance: credited.body.balance, level: credited.body.level },
      { orderNumber: "2000000001", points: 15000, rewardPoints: 0, balance: 15000, level: "free" },
    );

    const again = await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.points_10000", transactionId: "2000000001" });
    assert.equal(again.status, 409);
    assert.deepEqual(again.body.data, { reason: "already-processed" });

    const history = await request("GET", "/api/points/transactions", { token: member.token });
    assert.deepEqual(history.body.map((item: { type: string; amount: number }) => [item.type, item.amount]), [["purchase", 15000]]);
    const currency = await request("GET", "/api/store/transactions", { token: member.token });
    assert.deepEqual(currency.body.map(({ createdAt: _createdAt, ...item }: { createdAt: string }) => item), [
      { amount: -10000, store: "app_store", type: "point_pack", points: 15000 },
    ]);
  });

  it("rejects another member's or a refunded transaction", async () => {
    const owner = await createMember();
    const other = await createMember();
    appleTransaction("2000000002", "cc.iscim.app.points_100_v2", owner.id);
    appleTransaction("2000000003", "cc.iscim.app.points_100_v2", other.id, { revocationDate: Date.now() });

    assert.equal((await purchase(other.token, { store: "app_store", productId: "cc.iscim.app.points_100_v2", transactionId: "2000000002" })).status, 403);
    assert.equal((await purchase(other.token, { store: "app_store", productId: "cc.iscim.app.points_100_v2", transactionId: "2000000003" })).status, 422);
  });

  it("applies a membership plan with reward points, renewing from the current expiry", async () => {
    const member = await createMember();
    appleTransaction("2000000004", "cc.iscim.app.premium_month", member.id);
    appleTransaction("2000000005", "cc.iscim.app.premium_month", member.id);

    const first = await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.premium_month", transactionId: "2000000004" });
    assert.equal(first.status, 200);
    assert.equal(first.body.level, "premium");
    assert.equal(first.body.rewardPoints, 100);
    assert.equal(first.body.balance, 100);
    const firstExpiry = Date.parse(first.body.levelExpiresAt);

    const renewed = await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.premium_month", transactionId: "2000000005" });
    assert.equal(renewed.status, 200);
    assert.equal(Date.parse(renewed.body.levelExpiresAt) - firstExpiry, 30 * 24 * 60 * 60 * 1000);

    const currency = await request("GET", "/api/store/transactions", { token: member.token });
    assert.deepEqual(currency.body.map((item: { type: string; level: string }) => [item.type, item.level]), [["membership", "premium"], ["membership", "premium"]]);

    // 限期方案期間升級為終身黃金會員
    appleTransaction("2000000007", "cc.iscim.app.gold_lifetime", member.id);
    const gold = await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.gold_lifetime", transactionId: "2000000007" });
    assert.equal(gold.status, 200, JSON.stringify(gold.body));
    assert.equal(gold.body.level, "gold");
    assert.equal(gold.body.levelExpiresAt, undefined);
  });

  it("does not downgrade and rolls back when the level is already active", async () => {
    const gold = await createMember({ level: "gold" });
    appleTransaction("2000000006", "cc.iscim.app.premium_year", gold.id);

    const response = await purchase(gold.token, { store: "app_store", productId: "cc.iscim.app.premium_year", transactionId: "2000000006" });
    assert.equal(response.status, 409);
    // 入帳失敗時不保留佔用，App 之後可重送
    assert.equal((await purchase(gold.token, { store: "app_store", productId: "cc.iscim.app.premium_year", transactionId: "2000000006" })).body.data, undefined);
    assert.equal((await request("GET", "/api/auth/me", { token: gold.token })).body.points, 0);
  });

  it("credits exactly the reward points and referral caps advertised in the store", async () => {
    const cards = (await request("GET", "/api/store/memberships")).body as {
      level: string;
      buttons: { iapProductId?: string; rewardPoints?: number }[];
      benefits: { title: string; items: string[]; referralRewardCap?: number }[];
    }[];
    const paid = cards.filter(card => card.buttons.some(button => button.iapProductId));
    assert.deepEqual(paid.map(card => card.level), ["premium", "gold", "gold_plus", "platinum", "diamond"]);

    const member = await createMember();
    let balance = 0;
    for (const card of paid) {
      const advertised = Number.parseInt(card.benefits.find(benefit => benefit.title === "回饋艾點數")!.items[0]!, 10);
      const referral = card.benefits.find(benefit => benefit.referralRewardCap !== undefined)!;
      assert.equal(referral.items[0], `回饋上限${referral.referralRewardCap}點`);

      const productId = card.buttons[0]!.iapProductId!;
      const transactionId = `4000-${card.level}`;
      appleTransaction(transactionId, productId, member.id);
      const response = await purchase(member.token, { store: "app_store", productId, transactionId });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      balance += advertised;
      assert.deepEqual([response.body.level, response.body.rewardPoints, response.body.balance], [card.level, advertised, balance]);
    }
  });

  it("rewards two tiers of eligible referrers up to their cap", async () => {
    const pointsOf = async (token: string) => (await request("GET", "/api/auth/me", { token })).body.points as number;
    let sequence = 0;
    const buy = async (buyer: { id: string; token: string }, plan: string) => {
      resetRateLimits();
      const transactionId = `5000-${sequence += 1}`;
      const productId = `cc.iscim.app.${plan}`;
      appleTransaction(transactionId, productId, buyer.id);
      const response = await purchase(buyer.token, { store: "app_store", productId, transactionId });
      assert.equal(response.status, 200, JSON.stringify(response.body));
    };

    const top = await createMember({ level: "platinum" });
    const middle = await createMember({ level: "gold", referrerCode: top.inviteCode.toLowerCase() });
    const buyer = await createMember({ referrerCode: middle.inviteCode });

    await buy(buyer, "gold_lifetime");
    assert.deepEqual([await pointsOf(middle.token), await pointsOf(top.token)], [10000, 5000]);
    const history = await request("GET", "/api/points/transactions", { token: middle.token });
    assert.deepEqual(history.body.map((item: { type: string; amount: number }) => [item.type, item.amount]), [["referral_reward", 10000]]);

    // 方案等級高於推薦人時，只有等級足夠的上層取得回饋
    await buy(buyer, "platinum_lifetime");
    assert.deepEqual([await pointsOf(middle.token), await pointsOf(top.token)], [10000, 18500]);

    // 累計不超過上限（高級會員 100 點，每次月付 20 點）；一般會員不符資格
    const premium = await createMember({ level: "premium" });
    const subscriber = await createMember({ referrerCode: premium.inviteCode });
    for (let index = 0; index < 6; index += 1) await buy(subscriber, "premium_month");
    assert.equal(await pointsOf(premium.token), 100);

    const free = await createMember();
    await buy(await createMember({ referrerCode: free.inviteCode }), "premium_month");
    assert.equal(await pointsOf(free.token), 0);
    // 不存在的推薦碼不影響入帳
    await buy(await createMember({ referrerCode: "ZZZZZZZ" }), "premium_month");
  });

  it("upgrades to a lifetime gold plan with reward points", async () => {
    for (const level of [undefined, "premium"]) {
      const member = await createMember(level ? { level } : {});
      const id = `30000000${level ?? "free"}`;
      appleTransaction(id, "cc.iscim.app.gold_lifetime", member.id);
      const response = await purchase(member.token, { store: "app_store", productId: "cc.iscim.app.gold_lifetime", transactionId: id });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.level, "gold");
      assert.equal(response.body.rewardPoints, 50000);
    }
  });

  it("returns 501 when Google Play is not configured", async () => {
    const member = await createMember();
    const response = await purchase(member.token, { store: "play_store", productId: "cc.iscim.app.points_500", purchaseToken: "token" });
    assert.equal(response.status, 501);
  });
});
