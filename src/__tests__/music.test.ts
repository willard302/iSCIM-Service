import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createMember, createMusicTherapyMember, expireServiceUnlocks, internal, request, restoreLegacyServiceUnlocks } from "./support.js";

const schedule = (playlistId: string, overrides: Record<string, unknown> = {}) => ({
  time: "07:30", weekdays: [5, 1, 3], playlistId, fadeInSeconds: 30, enabled: true, ...overrides,
});

describe("music catalog", () => {
  it("serves default tracks and playlists to everyone", async () => {
    const tracks = await request("GET", "/api/music/default");
    assert.equal(tracks.status, 200);
    assert.ok(Array.isArray(tracks.body.fast));

    const playlists = await request("GET", "/api/music/playlists");
    assert.ok(Array.isArray(playlists.body.numbers) && Array.isArray(playlists.body.custom));
  });
});

describe("paid music therapy", () => {
  const PAID_PATHS = ["/api/music/upload", "/api/music/playlists/custom", "/api/music/schedules"];
  const expectPaidStatus = async (token: string | undefined, status: number) => {
    for (const path of PAID_PATHS) {
      assert.equal((await request("GET", path, token ? { token } : {})).status, status, path);
    }
  };

  it("rejects guests and members who have not unlocked it, whatever their level", async () => {
    await expectPaidStatus(undefined, 401);
    const gold = await createMember({ level: "gold" });
    await expectPaidStatus(gold.token, 403);

    const id = randomUUID();
    for (const path of ["/api/music/playlists/custom", "/api/music/schedules"]) {
      assert.equal((await request("POST", path, { token: gold.token, body: {} })).status, 403);
      assert.equal((await request("PUT", `${path}/${id}`, { token: gold.token, body: {} })).status, 403);
      assert.equal((await request("DELETE", `${path}/${id}`, { token: gold.token })).status, 403);
    }
  });

  it("only honours unlocks recorded without an expiry when bought within the past 30 days", async () => {
    const member = await createMusicTherapyMember();

    await restoreLegacyServiceUnlocks(member.id, 29);
    await expectPaidStatus(member.token, 200);

    await restoreLegacyServiceUnlocks(member.id, 31);
    await expectPaidStatus(member.token, 403);
  });

  it("opens the paid features until the unlock expires and keeps the data", async () => {
    const member = await createMusicTherapyMember();
    await expectPaidStatus(member.token, 200);

    const { body: collections } = await request("GET", "/api/music/playlists");
    const created = await request("POST", "/api/music/schedules", { token: member.token, body: schedule(collections.numbers[0].id) });
    assert.equal(created.status, 200);

    await expireServiceUnlocks(member.id);
    await expectPaidStatus(member.token, 403);
    const status = await request("GET", "/api/store/services/unlocked", { token: member.token });
    assert.deepEqual(status.body, { featureIds: [], expiresAt: {} });

    await internal("POST", `/profiles/${member.id}/points`, { expectedPoints: 0, nextPoints: 100 });
    assert.equal((await request("POST", "/api/store/services/unlock", { token: member.token, body: { featureIds: ["music_therapy"] } })).status, 200);
    const restored = await request("GET", "/api/music/schedules", { token: member.token });
    assert.deepEqual(restored.body.map((item: { id: string }) => item.id), [created.body.id]);
  });
});

describe("custom playlists", () => {
  it("requires sign-in", async () => {
    assert.equal((await request("GET", "/api/music/playlists/custom")).status, 401);
  });

  it("creates, lists, updates and deletes personal playlists", async () => {
    const member = await createMusicTherapyMember();
    const { body: catalog } = await request("GET", "/api/music/default");
    const [first, second] = catalog.fast as { id: string; title: string }[];

    const created = await request("POST", "/api/music/playlists/custom", {
      token: member.token,
      body: { title: "  Morning  ", intro: "", trackIds: [first!.id, second!.id], trackChakra: { [first!.id]: 99 } },
    });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.title, "Morning");
    assert.equal(created.body.source, "personal");
    assert.equal("intro" in created.body, false);
    assert.equal(created.body.content[0].chakra, 99);
    assert.equal(created.body.content[1].title, second!.title);

    const later = await request("POST", "/api/music/playlists/custom", {
      token: member.token, body: { title: "Evening", trackIds: [second!.id] },
    });
    const list = await request("GET", "/api/music/playlists/custom", { token: member.token });
    const personal = list.body.filter((playlist: { source: string }) => playlist.source === "personal");
    assert.ok(list.body[0].source === "default");
    assert.deepEqual(personal.map((playlist: { id: string }) => playlist.id), [later.body.id, created.body.id]);

    const updated = await request("PUT", `/api/music/playlists/custom/${created.body.id}`, {
      token: member.token, body: { title: "Renamed", intro: "Hi", trackIds: [second!.id] },
    });
    assert.equal(updated.body.title, "Renamed");
    assert.equal(updated.body.intro, "Hi");

    // 其他會員看不到也改不了
    const other = await createMusicTherapyMember();
    assert.equal((await request("PUT", `/api/music/playlists/custom/${created.body.id}`, {
      token: other.token, body: { title: "X", trackIds: [second!.id] },
    })).status, 404);
    assert.equal((await request("DELETE", `/api/music/playlists/custom/${created.body.id}`, { token: other.token })).status, 404);

    const deleted = await request("DELETE", `/api/music/playlists/custom/${created.body.id}`, { token: member.token });
    assert.deepEqual(deleted.body, { success: true });
    assert.equal((await request("DELETE", `/api/music/playlists/custom/${created.body.id}`, { token: member.token })).status, 404);
  });

  it("validates the payload against the catalog", async () => {
    const member = await createMusicTherapyMember();
    const { body: catalog } = await request("GET", "/api/music/default");
    const trackId = catalog.fast[0].id as string;
    const post = (body: unknown) => request("POST", "/api/music/playlists/custom", { token: member.token, body });

    assert.equal((await post({ title: "", trackIds: [trackId] })).status, 400);
    assert.equal((await post({ title: "A", intro: "x".repeat(251), trackIds: [trackId] })).status, 400);
    assert.equal((await post({ title: "A", trackIds: [] })).status, 400);
    assert.equal((await post({ title: "A", trackIds: [trackId, trackId] })).status, 400);
    assert.equal((await post({ title: "A", trackIds: ["missing-track"] })).status, 400);
    assert.equal((await post({ title: "A", trackIds: [trackId], trackChakra: { [trackId]: 10 } })).status, 400);
    assert.equal((await post({ title: "A", trackIds: [trackId], trackChakra: { other: 1 } })).status, 400);
    assert.equal((await request("PUT", "/api/music/playlists/custom/not-a-uuid", { token: member.token, body: {} })).status, 400);
  });
});

describe("music schedules", () => {
  it("creates schedules for available playlists with their titles", async () => {
    const member = await createMusicTherapyMember();
    const { body: collections } = await request("GET", "/api/music/playlists");
    const recommended = collections.numbers[0] as { id: string; title: string };

    const created = await request("POST", "/api/music/schedules", { token: member.token, body: schedule(recommended.id) });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.deepEqual(created.body.weekdays, [1, 3, 5]);
    assert.equal(created.body.playlistTitle, recommended.title);

    const early = await request("POST", "/api/music/schedules", { token: member.token, body: schedule(recommended.id, { time: "06:00" }) });
    const list = await request("GET", "/api/music/schedules", { token: member.token });
    assert.deepEqual(list.body.map((item: { id: string }) => item.id), [early.body.id, created.body.id]);

    const updated = await request("PUT", `/api/music/schedules/${created.body.id}`, {
      token: member.token, body: schedule(recommended.id, { enabled: false, fadeInSeconds: 0 }),
    });
    assert.equal(updated.body.enabled, false);

    assert.deepEqual((await request("DELETE", `/api/music/schedules/${created.body.id}`, { token: member.token })).body, { success: true });
    assert.equal((await request("DELETE", `/api/music/schedules/${randomUUID()}`, { token: member.token })).status, 404);
  });

  it("shows a null title after the personal playlist is deleted", async () => {
    const member = await createMusicTherapyMember();
    const { body: catalog } = await request("GET", "/api/music/default");
    const playlist = await request("POST", "/api/music/playlists/custom", {
      token: member.token, body: { title: "Mine", trackIds: [catalog.fast[0].id] },
    });
    const created = await request("POST", "/api/music/schedules", { token: member.token, body: schedule(playlist.body.id) });
    assert.equal(created.body.playlistTitle, "Mine");

    await request("DELETE", `/api/music/playlists/custom/${playlist.body.id}`, { token: member.token });
    const [listed] = (await request("GET", "/api/music/schedules", { token: member.token })).body;
    assert.equal(listed.playlistTitle, null);
  });

  it("validates schedules and enforces the limit of 20", async () => {
    const member = await createMusicTherapyMember();
    const { body: collections } = await request("GET", "/api/music/playlists");
    const playlistId = collections.custom[0].id as string;
    const post = (body: unknown) => request("POST", "/api/music/schedules", { token: member.token, body });

    assert.equal((await post(schedule(playlistId, { time: "24:00" }))).status, 400);
    assert.equal((await post(schedule(playlistId, { weekdays: [] }))).status, 400);
    assert.equal((await post(schedule(playlistId, { weekdays: [7] }))).status, 400);
    assert.equal((await post(schedule("unknown-playlist"))).status, 400);
    assert.equal((await post(schedule(playlistId, { fadeInSeconds: 5 }))).status, 400);
    assert.equal((await post(schedule(playlistId, { enabled: "yes" }))).status, 400);

    for (let index = 0; index < 20; index += 1) {
      assert.equal((await post(schedule(playlistId))).status, 200);
    }
    assert.equal((await post(schedule(playlistId))).status, 409);
  });

  it("deletes playlists and schedules with the account", async () => {
    const member = await createMusicTherapyMember();
    const { body: catalog } = await request("GET", "/api/music/default");
    await request("POST", "/api/music/playlists/custom", { token: member.token, body: { title: "Mine", trackIds: [catalog.fast[0].id] } });

    const deleted = await request("DELETE", "/api/user", { token: member.token, body: { email: member.email } });
    assert.equal(deleted.status, 204);
    assert.equal((await request("GET", "/api/music/playlists/custom", { token: member.token })).status, 401);
  });
});
