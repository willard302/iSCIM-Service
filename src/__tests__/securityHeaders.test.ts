import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { baseUrlForTests, createMember } from "./support.js";

const fetchPath = (path: string, init?: RequestInit) => fetch(new URL(path, baseUrlForTests()), init);

const postJson = (path: string, body: unknown, init: { method?: string; token?: string } = {}) => fetchPath(path, {
  method: init.method ?? "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Auth-Mode": "token",
    ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
  },
  body: JSON.stringify(body),
});

describe("security headers", () => {
  it("adds security headers to every response and hides the framework", async () => {
    for (const path of ["/api/health", "/api/content/activities", "/api/not-found"]) {
      const response = await fetchPath(path);
      const csp = response.headers.get("content-security-policy");
      // 沒有對應路由時由 Express 內建的 404 回應，它會改寫為自己的 `default-src 'none'`，同樣禁止一切資源
      if (path === "/api/not-found") assert.match(csp ?? "", /^default-src 'none'/, path);
      else assert.equal(csp, "default-src 'none'; frame-ancestors 'none'; sandbox", path);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff", path);
      assert.equal(response.headers.get("x-frame-options"), "DENY", path);
      assert.equal(response.headers.get("referrer-policy"), "no-referrer", path);
      assert.equal(response.headers.get("cross-origin-resource-policy"), "cross-origin", path);
      assert.equal(response.headers.get("x-powered-by"), null, path);
    }
  });

  it("sends HSTS only for HTTPS requests", async () => {
    assert.equal((await fetchPath("/api/health")).headers.get("strict-transport-security"), null);
    const https = await fetchPath("/api/health", { headers: { "X-Forwarded-Proto": "https" } });
    assert.equal(https.headers.get("strict-transport-security"), "max-age=31536000");
  });
});

describe("JSON body limits", () => {
  // 約 200 KB：超過一般端點的 100kb，未超過黃金名單的 1mb
  const padding = "x".repeat(200 * 1024);

  it("rejects large JSON bodies on regular endpoints", async () => {
    const response = await postJson("/api/auth/signin", { email: "a@example.com", password: padding });
    assert.equal(response.status, 413);
  });

  it("accepts large JSON bodies on the gold list", async () => {
    const gold = await createMember({ level: "gold" });
    const members = Array.from({ length: 1000 }, (_, index) => ({
      id: `m${index}`,
      name: `Member ${index} ${"n".repeat(150)}`,
      birthDate: "1990-01-01",
    }));
    const body = { members };
    assert.ok(JSON.stringify(body).length > 100 * 1024);

    const response = await postJson("/api/gold-list", body, { method: "PUT", token: gold.token });
    assert.notEqual(response.status, 413);
  });
});
