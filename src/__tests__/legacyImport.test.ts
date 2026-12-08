import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createMember, internal, request } from "./support.js";

const FEATURE = "82e6b0cd-4d7f-4e2f-bc21-67d9dfbc3001";

const importRecords = async (dataset: string, records: unknown[]) => {
  const response = await internal("POST", "/legacy-import", { dataset, records });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body as { imported: number; skipped: number };
};

describe("legacy import", () => {
  it("requires the internal key and a known dataset", async () => {
    assert.equal((await request("POST", "/api/internal/legacy-import", { body: { dataset: "gold-lists", records: [] } })).status, 401);
    assert.equal((await internal("POST", "/legacy-import", { dataset: "unknown", records: [] })).status, 400);
  });

  it("imports old records once and skips unknown members", async () => {
    const gold = await createMember({ level: "gold", points: 100 });
    const recipient = await createMember();
    const unknownId = randomUUID();
    const at = "2026-11-01T00:00:00.000Z";

    const transactions = [
      { profileId: gold.id, amount: -30, balanceAfter: 70, description: "解鎖", referenceId: "store:unlock:abc", createdAt: at },
      { profileId: unknownId, amount: 5, balanceAfter: 5, description: "x", referenceId: "other", createdAt: at },
      { profileId: "demo-user", amount: 5, balanceAfter: 5, description: "x", referenceId: "other", createdAt: at },
    ];
    assert.deepEqual(await importRecords("point-transactions", transactions), { imported: 1, skipped: 2 });
    assert.deepEqual(await importRecords("point-transactions", transactions), { imported: 0, skipped: 3 });
    const history = await request("GET", "/api/points/transactions", { token: gold.token });
    assert.deepEqual(history.body, [{ type: "service_unlock", amount: -30, balanceAfter: 70, createdAt: at }]);

    await importRecords("service-unlocks", [{ id: randomUUID(), profileId: gold.id, featureId: FEATURE, memberId: null, points: 30, unlockedAt: at }]);
    assert.deepEqual((await request("GET", "/api/store/services/unlocked", { token: gold.token })).body, { featureIds: [FEATURE] });

    await importRecords("point-transfer-favorites", [{ profileId: gold.id, recipientId: recipient.id, createdAt: at }]);
    assert.equal((await request("GET", "/api/points/transfer", { token: gold.token })).body.favorites.length, 1);

    // 已有使用次數的會員：匯入的使用次數計入額度
    await importRecords("lottery-usage", [{ profileId: gold.id, used: 2 }]);
    await importRecords("lottery-draws", [{ id: randomUUID(), profileId: gold.id, name: "T***", orbId: "crown", points: 300, createdAt: at }]);
    const lottery = await request("GET", "/api/points/lottery", { token: gold.token });
    assert.deepEqual(lottery.body.quota, { unlockedCharts: 1, total: 2, remaining: 0 });

    await importRecords("iap-transactions", [{ transactionId: "apple:1", profileId: gold.id, productId: "cc.iscim.app.points_500", store: "app_store", processedAt: at }]);
    assert.deepEqual((await request("GET", "/api/store/transactions", { token: gold.token })).body, [
      { amount: -500, store: "app_store", createdAt: at, type: "point_pack", points: 500 },
    ]);
  });

  it("replaces only a default gold list", async () => {
    const viewed = await createMember({ level: "gold" });
    const saved = await createMember({ level: "gold" });
    assert.equal((await request("GET", "/api/gold-list", { token: viewed.token })).body.length, 5);
    await request("PUT", "/api/gold-list", { token: saved.token, body: { members: [{ id: "new", name: "New" }] } });

    const legacy = (ownerId: string) => ({ ownerId, members: [{ id: "old", name: "Old" }] });
    assert.deepEqual(await importRecords("gold-lists", [legacy(viewed.id), legacy(saved.id)]), { imported: 1, skipped: 1 });
    assert.deepEqual((await request("GET", "/api/gold-list", { token: viewed.token })).body.map((m: { id: string }) => m.id), ["old"]);
    assert.deepEqual((await request("GET", "/api/gold-list", { token: saved.token })).body.map((m: { id: string }) => m.id), ["new"]);
  });

  it("imports chakra detections and music", async () => {
    const member = await createMember({ level: "platinum" });
    const at = new Date().toISOString();
    await importRecords("chakra-detections", [{ ownerId: member.id, record: { id: randomUUID(), subjectId: "self", completedAt: at, peakChakra: "root" } }]);
    const overview = await request("GET", "/api/chakra-detection", { token: member.token });
    assert.equal(overview.body.latest.peakChakra, "root");
    assert.equal(overview.body.quota.usedToday, 1);

    const playlistId = randomUUID();
    await importRecords("music-playlists", [{ id: playlistId, profileId: member.id, title: "Old", intro: "", content: [{ id: "t1", title: "T", src: "x" }], createdAt: at, updatedAt: at }]);
    await importRecords("music-schedules", [{ id: randomUUID(), profileId: member.id, time: "07:00", weekdays: [1, 2], playlistId, fadeInSeconds: 0, enabled: true, createdAt: at, updatedAt: at }]);
    const playlists = (await request("GET", "/api/music/playlists/custom", { token: member.token })).body as { id: string }[];
    assert.ok(playlists.some(playlist => playlist.id === playlistId));
    assert.equal((await request("GET", "/api/music/schedules", { token: member.token })).body.length, 1);
  });
});
