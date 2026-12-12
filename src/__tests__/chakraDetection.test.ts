import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { baseUrlForTests, createMember, request } from "./support.js";

const detect = async (token: string, parts: { voice?: Blob; photo?: Blob; subjectId?: string } = {}) => {
  const form = new FormData();
  form.set("voice", parts.voice ?? new Blob([new Uint8Array(32)], { type: "audio/webm" }), "voice.webm");
  form.set("photo", parts.photo ?? new Blob([new Uint8Array(32)], { type: "image/jpeg" }), "photo.jpg");
  if (parts.subjectId) form.set("subjectId", parts.subjectId);

  const response = await fetch(`${baseUrlForTests()}/api/chakra-detection`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "X-Auth-Mode": "token" },
    body: form,
  });
  return { status: response.status, body: await response.json() };
};

describe("chakra detection", () => {
  it("requires a platinum member", async () => {
    for (const level of ["platinum", "diamond"]) {
      const member = await createMember({ level });
      assert.equal((await request("GET", "/api/chakra-detection", { token: member.token })).status, 200, level);
    }
    const goldPlus = await createMember({ level: "gold_plus" });
    assert.equal((await request("GET", "/api/chakra-detection", { token: goldPlus.token })).status, 403);
    assert.equal((await request("GET", "/api/chakra-detection")).status, 401);
    const gold = await createMember({ level: "gold" });
    assert.equal((await request("GET", "/api/chakra-detection", { token: gold.token })).status, 403);
  });

  it("records a detection and enforces the cooldown", async () => {
    const member = await createMember({ level: "platinum" });
    const empty = await request("GET", "/api/chakra-detection", { token: member.token });
    assert.equal(empty.status, 200);
    assert.equal(empty.body.latest, null);
    assert.equal(empty.body.quota.dailyLimit, null);

    assert.equal((await detect(member.token, { voice: new Blob([new Uint8Array(4)], { type: "text/plain" }) })).status, 400);
    assert.equal((await detect(member.token, { subjectId: "not-listed" })).status, 404);

    const created = await detect(member.token);
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.latest.subjectId, "self");
    assert.equal(created.body.latest.fiveElements.reduce((sum: number, item: { percent: number }) => sum + item.percent, 0), 100);
    assert.equal(created.body.quota.usedToday, 1);
    assert.notEqual(created.body.quota.nextAvailableAt, null);

    const cooling = await detect(member.token);
    assert.equal(cooling.status, 429);
    assert.equal(cooling.body.data.quota.usedToday, 1);

    const overview = await request("GET", "/api/chakra-detection?subjectId=self", { token: member.token });
    assert.equal(overview.body.history.length, 1);
    assert.deepEqual(overview.body.latest, created.body.latest);
  });

  it("activates energy charts after a chakra detection", async () => {
    const member = await createMember({ level: "platinum" });
    const activate = () => request("POST", "/api/chakra-detection/energy", { token: member.token, body: { action: "activate" } });

    assert.equal((await activate()).status, 409);
    assert.equal((await request("POST", "/api/chakra-detection/energy", { token: member.token, body: { chartIds: ["heart"] } })).status, 409);
    assert.equal((await request("POST", "/api/chakra-detection/energy", { token: member.token, body: { chartIds: ["nope"] } })).status, 400);
    assert.equal((await request("POST", "/api/chakra-detection/energy", { token: member.token, body: { action: "x" } })).status, 400);

    assert.equal((await detect(member.token)).status, 200);
    const activated = await activate();
    assert.equal(activated.status, 200);
    assert.equal(activated.body.charts.length, 16);
    assert.ok(activated.body.charts.every((chart: { history: unknown[] }) => chart.history.length === 1));

    const redetect = await request("POST", "/api/chakra-detection/energy", { token: member.token, body: { action: "redetect", chartIds: ["heart"] } });
    assert.equal(redetect.status, 429);
    assert.equal(redetect.body.data.chartId, "heart");

    const overview = await request("GET", "/api/chakra-detection/energy", { token: member.token });
    assert.equal(overview.body.charts[0].quota.dailyLimit, null);
  });
});
