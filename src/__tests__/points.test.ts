import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMember, internal, request } from "./support.js";

const NUMBER_FEATURE = "82e6b0cd-4d7f-4e2f-bc21-67d9dfbc3001";

const balanceOf = async (token: string) => (await request("GET", "/api/auth/me", { token })).body.points as number;

describe("point transfer", () => {
  it("requires a gold member", async () => {
    assert.equal((await request("GET", "/api/points/transfer")).status, 401);
    const free = await createMember();
    assert.equal((await request("GET", "/api/points/transfer", { token: free.token })).status, 403);
    assert.equal((await request("POST", "/api/points/transfer", { token: free.token, body: { recipientEmail: "a@example.com", amount: 1 } })).status, 403);
  });

  it("transfers points within the daily limit and records both sides", async () => {
    const sender = await createMember({ level: "gold", points: 500 });
    const recipient = await createMember();
    const transfer = (amount: unknown) => request("POST", "/api/points/transfer", {
      token: sender.token,
      body: { recipientEmail: recipient.email.toUpperCase(), amount },
    });

    const overview = await request("GET", "/api/points/transfer", { token: sender.token });
    assert.deepEqual(overview.body, { balance: 500, dailyLimit: 100, fee: 0, favoriteLimit: 20, favorites: [] });

    const lookup = await request("GET", `/api/points/transfer/recipient?email=${encodeURIComponent(recipient.email)}`, { token: sender.token });
    assert.equal(lookup.status, 200);
    assert.equal(lookup.body.remainingToday, 100);
    assert.equal(lookup.body.id, undefined);

    const first = await transfer(60);
    assert.equal(first.status, 200);
    assert.equal(first.body.balance, 440);
    assert.equal(first.body.recipient.remainingToday, 40);
    assert.equal((await transfer(41)).status, 429);
    assert.equal((await transfer(1.5)).status, 400);
    assert.equal((await transfer("10")).status, 400);
    assert.equal((await transfer(40)).body.recipient.remainingToday, 0);
    assert.equal(await balanceOf(recipient.token), 100);

    const senderHistory = await request("GET", "/api/points/transactions", { token: sender.token });
    assert.ok(senderHistory.body.every((item: { type: string }) => item.type === "transfer_out"));
    assert.deepEqual(senderHistory.body.map((item: { amount: number }) => item.amount).sort(), [-40, -60]);
    assert.equal(senderHistory.body.find((item: { amount: number }) => item.amount === -40).balanceAfter, 400);
    const recipientHistory = await request("GET", "/api/points/transactions", { token: recipient.token });
    assert.ok(recipientHistory.body.every((item: { type: string }) => item.type === "transfer_in"));
    assert.equal(recipientHistory.body.length, 2);
  });

  it("rejects insufficient points, yourself and unknown members", async () => {
    const sender = await createMember({ level: "gold", points: 5 });
    const recipient = await createMember();
    const transfer = (recipientEmail: string, amount: number) => request("POST", "/api/points/transfer", {
      token: sender.token,
      body: { recipientEmail, amount },
    });

    assert.equal((await transfer(recipient.email, 6)).status, 409);
    assert.equal((await transfer(sender.email, 1)).status, 400);
    assert.equal((await transfer("nobody-here@example.com", 1)).status, 404);
    assert.equal(await balanceOf(sender.token), 5);
  });

  it("keeps the balance consistent under concurrent transfers", async () => {
    const sender = await createMember({ level: "gold", points: 50 });
    const recipient = await createMember();
    const results = await Promise.all(Array.from({ length: 5 }, () => request("POST", "/api/points/transfer", {
      token: sender.token,
      body: { recipientEmail: recipient.email, amount: 20 },
    })));

    assert.equal(results.filter(result => result.status === 200).length, 2);
    assert.equal(await balanceOf(sender.token), 10);
    assert.equal(await balanceOf(recipient.token), 40);
  });

  it("manages favorite recipients", async () => {
    const owner = await createMember({ level: "gold" });
    const recipient = await createMember();
    const recipientCode = (await request("GET", "/api/auth/me", { token: recipient.token })).body.inviteCode as string;

    const added = await request("POST", "/api/points/transfer/favorites", { token: owner.token, body: { recipientEmail: recipient.email } });
    assert.equal(added.status, 200);
    assert.deepEqual(added.body.map((item: { memberCode: string }) => item.memberCode), [recipientCode]);
    // 重複加入不會重複
    assert.equal((await request("POST", "/api/points/transfer/favorites", { token: owner.token, body: { recipientEmail: recipient.email } })).body.length, 1);

    const removed = await request("DELETE", `/api/points/transfer/favorites/%23${recipientCode.toLowerCase()}`, { token: owner.token });
    assert.equal(removed.status, 200);
    assert.deepEqual(removed.body, []);
    assert.equal((await request("DELETE", `/api/points/transfer/favorites/${recipientCode}`, { token: owner.token })).status, 404);
  });
});

describe("lottery", () => {
  it("grants two draws per unlocked cosmos chart", async () => {
    const member = await createMember({ level: "advanced", points: 100 });
    const overview = await request("GET", "/api/points/lottery", { token: member.token });
    assert.equal(overview.status, 200);
    assert.deepEqual(overview.body.quota, { unlockedCharts: 0, total: 0, remaining: 0 });
    assert.equal((await request("POST", "/api/points/lottery", { token: member.token, body: { orbId: "crown" } })).status, 403);

    const unlocked = await request("POST", "/api/store/services/unlock", { token: member.token, body: { featureIds: [NUMBER_FEATURE] } });
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.body.balance, 70);

    assert.equal((await request("POST", "/api/points/lottery", { token: member.token, body: { orbId: "nope" } })).status, 400);
    const first = await request("POST", "/api/points/lottery", { token: member.token, body: { orbId: "crown" } });
    assert.equal(first.status, 200);
    assert.ok(first.body.points >= 200 && first.body.points <= 1000);
    assert.equal(first.body.balance, 70 + first.body.points);
    assert.deepEqual(first.body.quota, { unlockedCharts: 1, total: 2, remaining: 1 });
    assert.equal(first.body.entry.mine, true);
    assert.equal(first.body.entry.name, "T***");

    assert.equal((await request("POST", "/api/points/lottery", { token: member.token, body: { orbId: "heart" } })).status, 200);
    assert.equal((await request("POST", "/api/points/lottery", { token: member.token, body: { orbId: "heart" } })).status, 429);

    const feed = (await request("GET", "/api/points/lottery", { token: member.token })).body.feed as { mine: boolean }[];
    assert.ok(feed.length >= 2 && feed[0]!.mine);
    const other = await createMember();
    assert.equal((await request("GET", "/api/points/lottery", { token: other.token })).body.feed[0].mine, false);
  });
});

describe("unlocked services", () => {
  it("returns own unlocks", async () => {
    const member = await createMember({ level: "advanced", points: 100 });
    await request("POST", "/api/store/services/unlock", { token: member.token, body: { featureIds: [NUMBER_FEATURE] } });
    const unlocks = await request("GET", "/api/store/services/unlocked", { token: member.token });
    assert.deepEqual(unlocks.body, { featureIds: [NUMBER_FEATURE], expiresAt: {} });
  });
});
