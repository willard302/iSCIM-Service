import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";

const { default: app } = await import("../app.js");
let baseUrl = "";
let server: ReturnType<typeof app.listen>;

const request = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/content`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
});

describe("public content API", () => {
  it("serves the activity, store, and music catalogs", async () => {
    const [activities, memberships, packs, services, music, playlists] = await Promise.all([
      request("GET", "/activities"),
      request("GET", "/store/memberships"),
      request("GET", "/store/point-packs"),
      request("GET", "/store/services"),
      request("GET", "/music/default"),
      request("GET", "/music/playlists"),
    ]);

    assert.equal(activities.status, 200);
    assert.deepEqual(Object.keys(activities.body).sort(), ["featuredMain", "featuredSide", "feed"]);
    assert.equal(memberships.status, 200);
    assert.ok(memberships.body.length > 0);
    assert.equal(packs.status, 200);
    assert.ok(packs.body.length > 0);
    assert.equal(services.status, 200);
    assert.ok(services.body.numberFeatures.length > 0);
    assert.equal(music.status, 200);
    assert.deepEqual(Object.keys(music.body).sort(), ["fast", "medium", "slow"]);
    assert.equal(playlists.status, 200);
    assert.deepEqual(Object.keys(playlists.body).sort(), ["custom", "fiveElements", "numbers"]);
  });

  it("serves the advanced card catalogs", async () => {
    const [numbers, fiveElements] = await Promise.all([
      request("GET", "/cosmos/numbers/advanced-cards"),
      request("GET", "/cosmos/five-elements/advanced-cards"),
    ]);

    assert.equal(numbers.status, 200);
    assert.ok(numbers.body.some((card: { id: string }) => card.id === "crash_hesitation"));
    assert.equal(fiveElements.status, 200);
    assert.ok(fiveElements.body.some((card: { id: string }) => card.id === "eight_words"));
  });

  it("serves the demo number profile content", async () => {
    const [metrics, images, history] = await Promise.all([
      request("GET", "/numbers/profile-metrics"),
      request("GET", "/numbers/horoscope-images"),
      request("GET", "/numbers/current-horoscope-history"),
    ]);

    assert.equal(metrics.status, 200);
    assert.deepEqual(Object.keys(metrics.body.metrics).sort(), ["lunar", "meta", "solar"]);
    assert.equal(images.status, 200);
    assert.deepEqual(Object.keys(images.body).sort(), ["lunar", "solar"]);
    assert.equal(history.status, 200);
    assert.ok(history.body.length > 0);
  });

  it("serves the demo uploaded music and gold list seed", async () => {
    const [uploads, goldList] = await Promise.all([
      request("GET", "/music/uploads"),
      request("GET", "/gold-list/default-members"),
    ]);

    assert.equal(uploads.status, 200);
    assert.ok(uploads.body.every((track: { id: unknown; src: unknown }) =>
      typeof track.id === "string" && typeof track.src === "string"));
    assert.equal(goldList.status, 200);
    assert.ok(goldList.body.length > 0);
  });

  it("serves country, city, and coordinate lookups", async () => {
    const countries = await request("GET", "/locations/countries");
    const cities = await request("POST", "/locations/cities", { country: "TW" });
    const coordinates = await request("POST", "/locations/coordinates", { country: "TW", city: "Taipei" });
    const reverse = await request("POST", "/locations/reverse", { lat: 25.04, lng: 121.56 });

    assert.equal(countries.status, 200);
    assert.ok(countries.body.some((country: { value: string }) => country.value === "TW"));
    assert.equal(cities.status, 200);
    assert.ok(cities.body.cities.includes("Taipei"));
    assert.equal(coordinates.status, 200);
    assert.equal(typeof coordinates.body.coordinates.lat, "number");
    assert.equal(reverse.status, 200);
    assert.equal(reverse.body.country.value, "TW");
  });

  it("validates location lookup requests and reports missing cities", async () => {
    assert.equal((await request("POST", "/locations/cities", { country: " " })).status, 400);
    assert.equal((await request("POST", "/locations/coordinates", { country: "TW", city: "Atlantis" })).status, 404);
    assert.equal((await request("POST", "/locations/reverse", { lat: 91, lng: 0 })).status, 400);
  });
});
