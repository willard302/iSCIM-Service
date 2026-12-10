import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

// 產生的數字圖卡寫入暫存資料夾；需在載入 app 之前設定
const storageRoot = await mkdtemp(join(tmpdir(), "iscim-cosmos-storage-"));
process.env.STORAGE_DIR = storageRoot;
after(() => rm(storageRoot, { recursive: true, force: true }));

const { baseUrlForTests, createMember, internal, request } = await import("./support.js");

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);
const AURA_FEATURE = "82e6b0cd-4d7f-4e2f-bc21-67d9dfbc3007";
const CRASH_HESITATION_FEATURE = "82e6b0cd-4d7f-4e2f-bc21-67d9dfbc3001";

interface Card { id: string; permission: boolean; imageUrl?: string; crashHesitation?: unknown }

const fetchPath = (path: string, init?: RequestInit) => fetch(new URL(path, baseUrlForTests()), init);
const cardOf = (cards: Card[], id: string) => cards.find(card => card.id === id) as Card;
const today = () => new Date().toISOString().slice(0, 10);

const uploadAvatar = (token: string, file: Blob, fileName = "avatar.png", field = "file") => {
  const form = new FormData();
  form.set(field, file, fileName);
  return fetchPath("/api/user/avatar", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "X-Auth-Mode": "token" },
    body: form,
  });
};

describe("numbers", () => {
  it("returns demo metrics, horoscope images and paged history", async () => {
    assert.equal((await request("GET", "/api/numbers/profile")).status, 200);
    assert.equal((await request("GET", "/api/numbers/horoscope-images")).status, 200);

    const history = await request("GET", "/api/numbers/current-horoscope-history");
    assert.equal(history.status, 200);
    assert.ok(history.body.records.length <= 10);
    assert.equal(history.body.nextOffset, history.body.records.length);
    assert.equal((await request("GET", "/api/numbers/current-horoscope-history?offset=-1")).status, 400);
    assert.equal((await request("GET", "/api/numbers/current-horoscope-history?date=2026-02-30")).status, 400);
  });

  it("calculates metrics for the given birth date", async () => {
    const response = await request("POST", "/api/numbers/calculate", { body: { birthDate: "1990-05-01", gender: "female" } });
    assert.equal(response.status, 200);
    assert.equal(response.body.birthday, "1990-05-01");
    assert.equal((await request("POST", "/api/numbers/calculate", { body: { birthDate: "2999-01-01" } })).status, 400);
    assert.equal((await request("POST", "/api/numbers/calculate", { body: { birthDate: "1990-05-01", birthTime: "25:00" } })).status, 400);
  });

  it("returns guest cards without images and locks paid cards", async () => {
    const cards = (await request("GET", "/api/numbers/advanced-cards")).body as Card[];
    assert.ok(cards.length > 0);
    assert.ok(cards.every(card => card.imageUrl === undefined));
    assert.equal(cardOf(cards, "crash_hesitation").permission, false);
  });

  it("generates the member own charts behind signed URLs", async () => {
    const member = await createMember({ points: 100 });
    const withoutBirthday = (await request("GET", "/api/numbers/advanced-cards", { token: member.token })).body as Card[];
    assert.ok(withoutBirthday.every(card => card.imageUrl === undefined));

    await request("PUT", "/api/user/update", { token: member.token, body: { birthday: "1990-05-01" } });
    await request("POST", "/api/store/services/unlock", { token: member.token, body: { featureIds: [CRASH_HESITATION_FEATURE] } });
    const cards = (await request("GET", "/api/numbers/advanced-cards", { token: member.token })).body as Card[];
    const paid = cardOf(cards, "crash_hesitation");
    assert.equal(paid.permission, true);
    assert.ok(paid.crashHesitation);
    assert.match(paid.imageUrl ?? "", /^\/api\/charts\/numbers\/sets\/user-[\w-]+\/[\w-]+\.\w+\?exp=\d+&sig=[\w-]+$/);

    const signed = await fetchPath(paid.imageUrl!);
    assert.equal(signed.status, 200);
    assert.match(signed.headers.get("cache-control") ?? "", /^private, max-age=\d+$/);
    assert.equal((await fetchPath(paid.imageUrl!.split("?")[0]!)).status, 403);
    assert.equal((await fetchPath(paid.imageUrl!.replace(/sig=[\w-]+/, "sig=forged"))).status, 403);
  });

  it("returns today and calculated cards with public charts", async () => {
    assert.equal((await request("GET", "/api/numbers/advanced-cards/today?date=2000-01-01")).status, 400);
    const todayCards = await request("GET", `/api/numbers/advanced-cards/today?date=${today()}`);
    assert.equal(todayCards.status, 200);
    const free = (todayCards.body as Card[]).find(card => card.permission && card.imageUrl) as Card;
    assert.match(free.imageUrl ?? "", new RegExp(`^/api/charts/numbers/sets/today-${today()}/`));
    assert.equal((await fetchPath(free.imageUrl!)).status, 200);
    assert.equal(cardOf(todayCards.body, "crash_hesitation").imageUrl, undefined);

    const calculated = await request("POST", "/api/numbers/advanced-cards/calculate", { body: { birthDate: "1990-05-01" } });
    assert.equal(calculated.status, 200);
    assert.ok((calculated.body as Card[]).some(card => card.imageUrl?.startsWith("/api/charts/numbers/sets/calc-")));
  });
});

describe("five elements", () => {
  it("scopes chart paths and rejects unknown scopes", async () => {
    assert.equal((await request("GET", "/api/cosmos/five-elements/advanced-cards?scope=other")).status, 400);
    const cards = (await request("GET", "/api/cosmos/five-elements/advanced-cards?scope=today")).body as Card[];
    assert.equal(cardOf(cards, "eight_words").imageUrl, "/api/charts/five-elements/today/eight_words.jpg");
    assert.equal(cardOf(cards, "aura").permission, false);

    const chart = await fetchPath("/api/charts/five-elements/today/eight_words.jpg");
    assert.equal(chart.status, 200);
    assert.equal(chart.headers.get("cache-control"), "public, max-age=3600");
    assert.equal((await fetchPath("/api/charts/five-elements/other/eight_words.jpg")).status, 404);
    assert.equal((await fetchPath("/api/charts/five-elements/today/unknown.jpg")).status, 404);
  });

  it("serves paid charts only through signed URLs", async () => {
    assert.equal((await fetchPath("/api/charts/five-elements/self/aura.jpg")).status, 403);

    const member = await createMember({ level: "premium", points: 300 });
    const unlocked = await request("POST", "/api/store/services/unlock", { token: member.token, body: { featureIds: [AURA_FEATURE] } });
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.body));
    const cards = (await request("GET", "/api/cosmos/five-elements/advanced-cards", { token: member.token })).body as Card[];
    const aura = cardOf(cards, "aura");
    assert.equal(aura.permission, true);
    assert.match(aura.imageUrl ?? "", /^\/api\/charts\/five-elements\/self\/aura\.jpg\?exp=\d+&sig=[\w-]+$/);
    assert.equal((await fetchPath(aura.imageUrl!)).status, 200);
  });
});

describe("gold list member analysis", () => {
  it("requires a gold member and a listed member", async () => {
    assert.equal((await request("GET", "/api/gold-list/members/x/analysis")).status, 401);
    const free = await createMember();
    assert.equal((await request("GET", "/api/gold-list/members/x/analysis", { token: free.token })).status, 403);

    const gold = await createMember({ level: "gold" });
    const list = await request("GET", "/api/gold-list", { token: gold.token });
    assert.equal((await request("GET", "/api/gold-list/members/not-listed/analysis", { token: gold.token })).status, 404);

    const memberId = String(list.body[0].id);
    const analysis = await request("GET", `/api/gold-list/members/${encodeURIComponent(memberId)}/analysis`, { token: gold.token });
    assert.equal(analysis.status, 200);
    assert.equal(String(analysis.body.member.id), memberId);
    assert.deepEqual(analysis.body.member.unlockedFeatureIds, []);
    assert.ok(analysis.body.numbers.length > 0 && analysis.body.fiveElements.length > 0);
  });
});

describe("locations and activities", () => {
  it("serves the frontend location API", async () => {
    const countries = await request("GET", "/api/locations/countries");
    assert.ok(countries.body.some((country: { value: string }) => country.value === "TW"));
    assert.ok((await request("POST", "/api/locations/cities", { body: { country: "TW" } })).body.cities.length > 0);
    assert.equal((await request("POST", "/api/locations/cities", { body: { country: " " } })).status, 400);
    assert.equal((await request("POST", "/api/locations/coordinates", { body: { country: "TW", city: "Atlantis" } })).status, 404);
    assert.equal((await request("POST", "/api/locations/reverse", { body: { lat: 25.04, lng: 121.56 } })).body.country.value, "TW");
    assert.equal((await request("GET", "/api/activities")).status, 200);
  });
});

describe("avatar", () => {
  it("uploads, serves and deletes an avatar", async () => {
    assert.equal((await uploadAvatar("invalid", new Blob([PNG_1X1], { type: "image/png" }))).status, 401);

    const member = await createMember();
    const uploaded = await uploadAvatar(member.token, new Blob([PNG_1X1], { type: "image/png" }));
    assert.equal(uploaded.status, 200);
    const { avatar } = await uploaded.json() as { avatar: string };
    assert.match(avatar, new RegExp(`^/api/assets/avatar/${member.id}\\?v=\\d+$`));
    assert.equal((await request("GET", "/api/auth/me", { token: member.token })).body.avatar, avatar);

    const asset = await fetchPath(avatar);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), PNG_1X1);

    const deleted = await request("DELETE", "/api/user/avatar", { token: member.token });
    assert.deepEqual(deleted.body, { avatar: "" });
    assert.equal((await request("GET", "/api/auth/me", { token: member.token })).body.avatar, "");
    assert.equal((await fetchPath(avatar)).status, 404);
  });

  it("rejects missing, non-image and oversized files", async () => {
    const member = await createMember();
    assert.equal((await uploadAvatar(member.token, new Blob([PNG_1X1], { type: "image/png" }), "a.png", "other")).status, 400);
    assert.equal((await uploadAvatar(member.token, new Blob(["text"], { type: "text/plain" }), "a.txt")).status, 400);
    const oversized = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "image/png" });
    assert.equal((await uploadAvatar(member.token, oversized)).status, 400);
  });

  it("removes the avatar with the account", async () => {
    const member = await createMember();
    const { avatar } = await (await uploadAvatar(member.token, new Blob([PNG_1X1], { type: "image/png" }))).json() as { avatar: string };
    const deleted = await request("DELETE", "/api/user", { token: member.token, body: { email: member.email } });
    assert.equal(deleted.status, 204);
    assert.equal((await fetchPath(avatar)).status, 404);
  });

  it("imports a legacy avatar file without overwriting", async () => {
    const member = await createMember();
    const importFile = (body: Uint8Array<ArrayBuffer>, id = member.id) => fetchPath(`/api/internal/profiles/${id}/avatar-file`, {
      method: "PUT",
      headers: { "Content-Type": "image/png", "X-Internal-Api-Key": "feature-test-key" },
      body,
    });

    assert.equal((await fetchPath(`/api/internal/profiles/${member.id}/avatar-file`, { method: "PUT", body: PNG_1X1 })).status, 401);
    assert.deepEqual(await (await importFile(PNG_1X1)).json(), { imported: true });
    assert.deepEqual(await (await importFile(new Uint8Array([1, 2, 3]))).json(), { imported: false });
    assert.equal((await importFile(PNG_1X1, "00000000-0000-4000-8000-000000000000")).status, 404);

    const asset = await fetchPath(`/api/assets/avatar/${member.id}`);
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), PNG_1X1);
    assert.equal((await internal("GET", `/profiles/${member.id}`)).status, 200);
  });
});

describe("public assets", () => {
  it("rejects unknown buckets and unsafe paths", async () => {
    assert.equal((await fetchPath("/api/assets/private_bucket/file.png")).status, 404);
    assert.equal((await fetchPath("/api/assets/avatar/not-a-uuid")).status, 404);
    // fetch 會把 %2E%2E 正規化掉，改用 node:http 送出原始路徑
    const { hostname, port } = new URL(baseUrlForTests());
    const status = await new Promise<number | undefined>((resolve, reject) => {
      httpRequest({ host: hostname, port, path: "/api/assets/numbers/%2E%2E/secret.png" }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject).end();
    });
    assert.equal(status, 400);
  });
});
