import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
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

interface Card { id: string; permission: boolean; requiredLevel?: string; imageUrl?: string; crashHesitation?: unknown }

const readChart = (path: string) => readFile(join(process.cwd(), "public/charts", path));
const readDemoMemberChart = (path: string) => readChart(`demo-user-01/gold-list/demo-member-01/${path}`);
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

    const { token } = await createMember({ level: "premium" });
    const history = await request("GET", "/api/numbers/current-horoscope-history", { token });
    assert.equal(history.status, 200);
    assert.ok(history.body.records.length <= 10);
    assert.equal(history.body.nextOffset, history.body.records.length);
    assert.equal((await request("GET", "/api/numbers/current-horoscope-history?offset=-1", { token })).status, 400);
    assert.equal((await request("GET", "/api/numbers/current-horoscope-history?date=2026-02-30", { token })).status, 400);
  });

  it("gives the yearly horoscope to premium members only", async () => {
    const advanced = await createMember({ level: "advanced" });
    const premium = await createMember({ level: "premium" });
    const load = async (token?: string) => {
      const options = token ? { token } : {};
      const [images, history] = await Promise.all([
        request("GET", "/api/numbers/horoscope-images", options),
        request("GET", "/api/numbers/current-horoscope-history", options),
      ]);
      assert.ok(images.body.solar.horoscope && images.body.lunar.horoscope);
      return [Boolean(images.body.solar.current), history.status];
    };
    assert.deepEqual(await load(), [false, 401]);
    assert.deepEqual(await load(advanced.token), [false, 403]);
    assert.deepEqual(await load(premium.token), [true, 200]);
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
    const member = await createMember({ level: "advanced", points: 100 });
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

  it("returns today and calculated cards with charts by member level", async () => {
    assert.equal((await request("GET", "/api/numbers/advanced-cards/today?date=2000-01-01")).status, 400);
    const todayCards = await request("GET", `/api/numbers/advanced-cards/today?date=${today()}`);
    assert.equal(todayCards.status, 200);
    assert.equal(cardOf(todayCards.body, "odd_even").requiredLevel, "advanced");
    assert.equal(cardOf(todayCards.body, "crash_hesitation").imageUrl, undefined);

    const { token } = await createMember({ level: "premium" });
    const premiumToday = (await request("GET", `/api/numbers/advanced-cards/today?date=${today()}`, { token })).body as Card[];
    const ego = cardOf(premiumToday, "ego_chakras");
    assert.match(ego.imageUrl ?? "", new RegExp(`^/api/charts/numbers/sets/today-${today()}/.+\\?exp=\\d+&sig=`));
    assert.equal((await fetchPath(ego.imageUrl!)).status, 200);
    assert.equal((await fetchPath(ego.imageUrl!.split("?")[0]!)).status, 403);

    const calculated = await request("POST", "/api/numbers/advanced-cards/calculate", { token, body: { birthDate: "1990-05-01" } });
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

  it("opens gift cards by member level", async () => {
    const gifts = {
      free: ["eight_words", "tiengan", "ten_star"],
      advanced: ["energy_activity"],
      premium: ["big_transit_energy", "big_transit_activity", "chakra_energy", "five_elements"],
    };
    const opened = async (level?: string) => {
      const options = level ? { token: (await createMember({ level })).token } : {};
      const cards = (await request("GET", "/api/cosmos/five-elements/advanced-cards", options)).body as Card[];
      assert.ok(cards.every(card => !("minLevel" in card)));
      return cards.filter(card => card.permission).map(card => card.id).sort();
    };
    assert.deepEqual(await opened(), [...gifts.free].sort());
    assert.deepEqual(await opened("advanced"), [...gifts.free, ...gifts.advanced].sort());
    for (const level of ["premium", "gold_plus", "diamond"]) {
      assert.deepEqual(await opened(level), Object.values(gifts).flat().sort(), level);
    }
    assert.equal((await fetchPath("/api/charts/five-elements/self/chakra_energy.png")).status, 403);
  });

  it("serves an image for every opened gift card in each scope", async () => {
    const { token } = await createMember({ level: "premium" });
    const folders = { self: "demo-user-01", today: "today", calculation: "calculation" };
    for (const [scope, folder] of Object.entries(folders)) {
      const cards = (await request("GET", `/api/cosmos/five-elements/advanced-cards?scope=${scope}`, { token })).body as Card[];
      for (const card of cards.filter(({ permission }) => permission)) {
        assert.ok(card.imageUrl, `${scope} ${card.id}`);
        const image = await fetchPath(card.imageUrl);
        assert.equal(image.status, 200, `${scope} ${card.id}`);
        const fileName = decodeURIComponent(new URL(card.imageUrl, "http://x").pathname.split("/").pop()!);
        assert.deepEqual(
          Buffer.from(await image.arrayBuffer()),
          await readChart(`${folder}/five-elements/${fileName}`),
          `${scope} ${card.id}`,
        );
      }
    }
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

  it("serves every member the shared demo member charts", async () => {
    const gold = await createMember({ level: "gold", points: 300 });
    const memberId = String((await request("GET", "/api/gold-list", { token: gold.token })).body[0].id);
    const analysisPath = `/api/gold-list/members/${encodeURIComponent(memberId)}/analysis`;

    const before = (await request("GET", analysisPath, { token: gold.token })).body as { numbers: Card[]; fiveElements: Card[] };
    // 數字卡片皆需會員等級或點數解鎖，等級贈送的圖為簽章網址；五行的免費卡片為公開網址
    const oddEven = cardOf(before.numbers, "odd_even");
    const eightWords = cardOf(before.fiveElements, "eight_words");
    assert.match(oddEven.imageUrl ?? "", /^\/api\/charts\/gold-list-member\/numbers\/odd_even\.png\?exp=\d+&sig=[\w-]+$/);
    assert.equal(eightWords.imageUrl, "/api/charts/gold-list-member/five-elements/eight_words.jpg");
    assert.equal(cardOf(before.numbers, "five_traits").imageUrl, undefined);
    assert.equal((await fetchPath("/api/charts/gold-list-member/numbers/odd_even.png")).status, 403);
    for (const [url, path] of [
      [oddEven.imageUrl, "numbers/odd_even.png"],
      [eightWords.imageUrl, "five-elements/eight_words.jpg"],
    ] as const) {
      const image = await fetchPath(url!);
      assert.equal(image.status, 200);
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), await readDemoMemberChart(path));
    }
    assert.equal(cardOf(before.fiveElements, "aura").imageUrl, undefined);
    assert.equal((await fetchPath("/api/charts/gold-list-member/five-elements/aura.jpg")).status, 403);
    assert.equal((await fetchPath("/api/charts/gold-list-member/five-elements/missing.jpg")).status, 404);
    assert.equal((await fetchPath("/api/charts/gold-list-member/music/aura.jpg")).status, 404);

    const unlocked = await request("POST", "/api/store/services/unlock", {
      token: gold.token,
      body: { featureIds: [AURA_FEATURE], memberId },
    });
    assert.equal(unlocked.status, 200, JSON.stringify(unlocked.body));
    const after = (await request("GET", analysisPath, { token: gold.token })).body as { fiveElements: Card[] };
    const aura = cardOf(after.fiveElements, "aura");
    assert.match(aura.imageUrl ?? "", /^\/api\/charts\/gold-list-member\/five-elements\/aura\.jpg\?exp=\d+&sig=[\w-]+$/);
    const auraImage = await fetchPath(aura.imageUrl!);
    assert.equal(auraImage.status, 200);
    assert.deepEqual(Buffer.from(await auraImage.arrayBuffer()), await readDemoMemberChart("five-elements/aura.jpg"));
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

  it("accepts only raster images and detects the type from the content", async () => {
    const member = await createMember();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>';
    assert.equal((await uploadAvatar(member.token, new Blob([svg], { type: "image/svg+xml" }), "a.svg")).status, 400);
    // 宣告為點陣圖、內容卻是 SVG
    assert.equal((await uploadAvatar(member.token, new Blob([svg], { type: "image/png" }), "a.png")).status, 400);

    // 宣告的類型與內容不符時，以內容為準
    const { avatar } = await (await uploadAvatar(member.token, new Blob([PNG_1X1], { type: "image/jpeg" }), "a.jpg")).json() as { avatar: string };
    assert.equal((await fetchPath(avatar)).headers.get("content-type"), "image/png");

    const signatures: Array<[string, Uint8Array<ArrayBuffer>]> = [
      ["image/jpeg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])],
      ["image/gif", new TextEncoder().encode("GIF89a\x01\x00\x01\x00")],
      ["image/webp", new TextEncoder().encode("RIFF\x1a\x00\x00\x00WEBPVP8 ")],
    ];
    for (const [type, bytes] of signatures) {
      const uploaded = await uploadAvatar(member.token, new Blob([bytes], { type }), "a.img");
      assert.equal(uploaded.status, 200, type);
      const { avatar: url } = await uploaded.json() as { avatar: string };
      assert.equal((await fetchPath(url)).headers.get("content-type"), type);
    }
  });

  it("does not serve avatars stored before the format restriction that are not raster images", async () => {
    const member = await createMember();
    const { query } = await import("../database/db.js");
    await query(
      "INSERT INTO avatars (account_id, content_type, data) VALUES ($1, 'image/svg+xml', $2)",
      [member.id, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    );
    const path = `/api/assets/avatar/${member.id}`;
    assert.equal((await fetchPath(path)).status, 404);
    assert.equal((await fetchPath(path, { headers: { "If-None-Match": "*" } })).status, 404);
  });

  it("caches versioned avatar URLs and answers conditional requests with 304", async () => {
    const member = await createMember();
    const { avatar } = await (await uploadAvatar(member.token, new Blob([PNG_1X1], { type: "image/png" }))).json() as { avatar: string };

    const asset = await fetchPath(avatar);
    const etag = asset.headers.get("etag");
    assert.equal(asset.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.match(etag ?? "", /^"\d+"$/);
    assert.equal(etag, `"${new URL(avatar, "http://x").searchParams.get("v")}"`);
    assert.ok(asset.headers.get("last-modified"));

    // 舊版本或未帶版本的網址不可長期快取，否則換頭像後仍顯示舊圖
    const unversioned = await fetchPath(`/api/assets/avatar/${member.id}`);
    assert.equal(unversioned.status, 200);
    assert.equal(unversioned.headers.get("cache-control"), "public, max-age=3600");

    const notModified = await fetchPath(avatar, { headers: { "If-None-Match": etag! } });
    assert.equal(notModified.status, 304);
    assert.equal(notModified.headers.get("etag"), etag);
    assert.equal((await notModified.arrayBuffer()).byteLength, 0);
    assert.equal((await fetchPath(avatar, { headers: { "If-None-Match": `W/${etag}` } })).status, 304);
    const sinceModified = await fetchPath(avatar, { headers: { "If-Modified-Since": asset.headers.get("last-modified")! } });
    assert.equal(sinceModified.status, 304);

    // 換頭像後網址與 ETag 都改變，舊的 ETag 取得新圖
    await new Promise(resolve => setTimeout(resolve, 5));
    const { avatar: replaced } = await (await uploadAvatar(member.token, new Blob([PNG_1X1], { type: "image/png" }))).json() as { avatar: string };
    assert.notEqual(replaced, avatar);
    const refreshed = await fetchPath(avatar, { headers: { "If-None-Match": etag! } });
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.headers.get("etag"), etag);
    assert.equal(refreshed.headers.get("cache-control"), "public, max-age=3600");

    await request("DELETE", "/api/user/avatar", { token: member.token });
    assert.equal((await fetchPath(replaced, { headers: { "If-None-Match": etag! } })).status, 404);
  });

  it("removes the avatar with the account", async () => {
    const member = await createMember();
    const { avatar } = await (await uploadAvatar(member.token, new Blob([PNG_1X1], { type: "image/png" }))).json() as { avatar: string };
    const deleted = await request("DELETE", "/api/user", { token: member.token, body: { email: member.email } });
    assert.equal(deleted.status, 204);
    assert.equal((await fetchPath(avatar)).status, 404);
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

  it("serves every catalog track from the project without contacting Supabase", async () => {
    const directory = new URL("../../data/content/", import.meta.url);
    const paths = new Set<string>();
    for (const name of await readdir(directory)) {
      if (!name.endsWith(".json")) continue;
      for (const [path] of (await readFile(new URL(name, directory), "utf8")).matchAll(/\/api\/assets\/music_[^"?]+/g)) paths.add(path);
    }
    assert.ok(paths.size > 0);

    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes("supabase.co")) throw new Error(`unexpected upstream request: ${String(input)}`);
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      for (const path of paths) {
        const response = await fetchPath(path, { method: "HEAD" });
        assert.equal(response.status, 200, path);
        assert.equal(response.headers.get("content-type"), "audio/mpeg", path);
        assert.equal(response.headers.get("cache-control"), "public, max-age=2592000", path);
      }

      // 拖曳播放進度與重新驗證快取
      const [path] = paths;
      const partial = await fetchPath(path!, { headers: { Range: "bytes=100-199" } });
      assert.equal(partial.status, 206);
      assert.match(partial.headers.get("content-range") ?? "", /^bytes 100-199\/\d+$/);
      assert.equal((await partial.arrayBuffer()).byteLength, 100);
      const etag = (await fetchPath(path!, { method: "HEAD" })).headers.get("etag")!;
      // fetch 手動帶 If-None-Match 時會自動加上 Cache-Control: no-cache，需覆寫才等同瀏覽器的重新驗證
      const revalidated = await fetchPath(path!, { headers: { "If-None-Match": etag, "Cache-Control": "max-age=0" } });
      assert.equal(revalidated.status, 304);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("does not read files outside the music directory", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => (
      String(input).includes("supabase.co") ? new Response(null, { status: 404 }) : realFetch(input, init)
    )) as typeof fetch;
    try {
      for (const file of ["..%2F..%2F..%2Fpackage.json", "..%2Fmusic_custom%2Fmymusic_01.mp3", "none.mp3"]) {
        assert.equal((await fetchPath(`/api/assets/music_default/${file}`)).status, 404, file);
      }
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  /** 以假的上游回應取代 Supabase；回傳上游 body 是否已被取消與請求使用的 signal */
  const withUpstream = async (
    pull: (controller: ReadableStreamDefaultController<Uint8Array>, count: number) => void,
    run: (state: { cancelled: boolean; signal: AbortSignal | null | undefined }) => Promise<void>,
  ) => {
    const realFetch = globalThis.fetch;
    const state: { cancelled: boolean; signal: AbortSignal | null | undefined } = { cancelled: false, signal: undefined };
    let count = 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).includes("supabase.co")) return realFetch(input, init);
      state.signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        pull: controller => pull(controller, count++),
        cancel: () => { state.cancelled = true; },
      });
      return new Response(body, { status: 200, headers: { "content-type": "audio/mpeg" } });
    }) as typeof fetch;
    try {
      await run(state);
    } finally {
      globalThis.fetch = realFetch;
    }
  };

  it("keeps serving requests when the upstream fails in the middle of a stream", async () => {
    await withUpstream(
      (controller, count) => (count < 3 ? controller.enqueue(new Uint8Array(1024)) : controller.error(new Error("upstream aborted"))),
      async () => {
        // 內容不完整：連線中斷，不可當成下載成功
        await assert.rejects(async () => (await fetchPath("/api/assets/music_default/a.mp3")).arrayBuffer());
        assert.equal((await fetchPath("/api/health")).status, 200);
      },
    );
  });

  it("cancels the upstream when the listener leaves", async () => {
    await withUpstream(
      controller => controller.enqueue(new Uint8Array(64 * 1024)),
      async (state) => {
        const client = new AbortController();
        const response = await fetchPath("/api/assets/music_default/a.mp3", { signal: client.signal });
        await response.body!.getReader().read();
        client.abort();
        for (let attempt = 0; attempt < 100 && !state.cancelled; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(state.cancelled, true);
        assert.equal((await fetchPath("/api/health")).status, 200);
      },
    );
  });
});
