import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";
import { createMember, internal, request } from "./support.js";

const FREE_FEATURE = "82e6b0cd-4d7f-4e2f-bc21-67d9dfbc3001";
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
    assert.deepEqual((await request("GET", "/api/store/services/unlocked")).body, { featureIds: [] });
  });
});

describe("service unlock", () => {
  it("charges catalog prices once and rejects duplicates", async () => {
    const member = await createMember({ level: "premium", points: 100 });

    assert.equal((await unlock(member.token, { featureIds: [] })).status, 400);
    assert.equal((await unlock(member.token, { featureIds: ["unknown"] })).status, 400);

    const unlocked = await unlock(member.token, { featureIds: [FREE_FEATURE, PREMIUM_FEATURE, FREE_FEATURE] });
    assert.equal(unlocked.status, 200);
    assert.deepEqual(
      { featureIds: unlocked.body.featureIds, points: unlocked.body.points, balance: unlocked.body.balance },
      { featureIds: [FREE_FEATURE, PREMIUM_FEATURE], points: 60, balance: 40 },
    );

    const duplicate = await unlock(member.token, { featureIds: [PREMIUM_FEATURE] });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(duplicate.body.data, { reason: "already-unlocked" });

    const insufficient = await unlock(member.token, { featureIds: ["music_therapy"] });
    assert.equal(insufficient.status, 409);
    assert.deepEqual(insufficient.body.data, { reason: "insufficient-points" });

    const status = await request("GET", "/api/store/services/unlocked", { token: member.token });
    assert.deepEqual(status.body.featureIds.sort(), [FREE_FEATURE, PREMIUM_FEATURE].sort());

    const history = await request("GET", "/api/points/transactions", { token: member.token });
    assert.deepEqual(history.body.map((item: { type: string; amount: number }) => [item.type, item.amount]), [["service_unlock", -60]]);
  });

  it("checks the membership qualification", async () => {
    const free = await createMember({ points: 100 });
    assert.equal((await unlock(free.token, { featureIds: [PREMIUM_FEATURE] })).status, 403);
    assert.equal(await (await request("GET", "/api/auth/me", { token: free.token })).body.points, 100);
  });

  it("does not double charge under concurrent unlocks", async () => {
    const member = await createMember({ points: 100 });
    const results = await Promise.all(Array.from({ length: 4 }, () => unlock(member.token, { featureIds: [FREE_FEATURE] })));
    assert.equal(results.filter(result => result.status === 200).length, 1);
    assert.equal((await request("GET", "/api/auth/me", { token: member.token })).body.points, 70);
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
    assert.equal(list.body.length, 5);
    assert.equal((await request("PUT", "/api/gold-list", { token: gold.token, body: {} })).status, 400);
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

    assert.equal((await unlock(gold.token, { featureIds: [FREE_FEATURE], memberId: "missing" })).status, 404);
    assert.equal((await unlock(gold.token, { featureIds: [FREE_FEATURE], memberId: "m2" })).status, 400);
    assert.equal((await unlock(gold.token, { featureIds: ["music_therapy"], memberId: "m1" })).status, 400);

    const unlocked = await unlock(gold.token, { featureIds: [FREE_FEATURE], memberId: "m1" });
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.body.memberId, "m1");
    // 替成員解鎖不影響本人
    assert.equal((await unlock(gold.token, { featureIds: [FREE_FEATURE] })).status, 200);

    const list = await request("GET", "/api/gold-list", { token: gold.token });
    assert.deepEqual(list.body[0].unlockedFeatureIds, [FREE_FEATURE]);

    const changed = await request("PUT", "/api/gold-list", { token: gold.token, body: { members: [member("m1", "1991-01-01")] } });
    assert.equal(changed.status, 409);
    assert.deepEqual(changed.body.data, { reason: "member-birth-locked", memberId: "m1" });
    assert.equal((await request("PUT", "/api/gold-list", { token: gold.token, body: { members: [{ ...member("m1"), name: "Renamed" }] } })).status, 200);

    const internalMember = await internal("GET", `/users/${gold.id}/gold-list/members/m1`);
    assert.equal(internalMember.body.name, "Renamed");
    assert.deepEqual(internalMember.body.unlockedFeatureIds, [FREE_FEATURE]);
    assert.equal((await internal("GET", `/users/${gold.id}/gold-list/members/m2`)).status, 404);
    assert.deepEqual((await internal("GET", `/users/${gold.id}/unlocks`)).body.members, { m1: [FREE_FEATURE] });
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
