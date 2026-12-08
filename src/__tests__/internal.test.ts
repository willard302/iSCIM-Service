import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const outboxDirectory = await mkdtemp(join(tmpdir(), "iscim-internal-outbox-"));
const INTERNAL_KEY = "internal-test-key";
process.env.DATABASE_URL = "pglite:memory";
process.env.MAIL_OUTBOX = "file";
process.env.MAIL_OUTBOX_DIR = outboxDirectory;
process.env.INTERNAL_API_KEY = INTERNAL_KEY;
delete process.env.SITE_URL;
delete process.env.SMTP_HOST;

const { default: app } = await import("../app.js");
const { resetRateLimits } = await import("../middlewares/rateLimit.js");

const PASSWORD = "Contract1234";
let baseUrl = "";
let server: ReturnType<typeof app.listen>;

const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

const internal = (method: string, path: string, body?: unknown) => (
  request(method, `/api/internal${path}`, body, { "X-Internal-Api-Key": INTERNAL_KEY })
);

const readMails = async (to: string) => {
  const fileNames = (await readdir(outboxDirectory)).filter(name => name.endsWith(".json")).sort();
  const mails = await Promise.all(fileNames.map(async name => JSON.parse(await readFile(join(outboxDirectory, name), "utf8"))));
  return mails.filter(mail => mail.to === to) as { text: string }[];
};

const signUp = async () => {
  const email = `internal-${randomUUID()}@example.com`;
  const response = await request("POST", "/api/auth/signup", {
    email, name: "Internal Tester", password: PASSWORD, confirmPassword: PASSWORD,
  }, { "X-Auth-Mode": "token" });
  assert.equal(response.status, 200);
  return { email, user: response.body.user as { id: string; inviteCode: string } };
};

before(async () => {
  server = app.listen(0);
  await new Promise(resolve => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => resetRateLimits());

after(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  await rm(outboxDirectory, { recursive: true, force: true });
});

describe("internal API for the frontend server", () => {
  it("rejects requests without the internal key", async () => {
    assert.equal((await request("GET", `/api/internal/profiles/${randomUUID()}`)).status, 401);
    assert.equal((await request("GET", `/api/internal/profiles/${randomUUID()}`, undefined, { "X-Internal-Api-Key": "wrong" })).status, 401);
  });

  it("finds profiles by id, email, invite code and in batches", async () => {
    const { email, user } = await signUp();

    const byId = await internal("GET", `/profiles/${user.id}`);
    assert.equal(byId.status, 200);
    assert.equal(byId.body.email, email);
    assert.equal(byId.body.points, 0);
    assert.equal(byId.body.level, "free");

    assert.equal((await internal("GET", `/profiles?email=${encodeURIComponent(email.toUpperCase())}`)).body.id, user.id);
    assert.equal((await internal("GET", `/profiles?inviteCode=${user.inviteCode}`)).body.id, user.id);
    assert.equal((await internal("GET", `/profiles?email=nobody@example.com`)).status, 404);
    assert.equal((await internal("GET", "/profiles/not-a-uuid")).status, 404);

    const batch = await internal("POST", "/profiles/batch", { ids: [user.id, randomUUID(), "not-a-uuid"] });
    assert.deepEqual(batch.body.map((profile: { id: string }) => profile.id), [user.id]);
  });

  it("updates points only when the balance is unchanged", async () => {
    const { user } = await signUp();

    assert.deepEqual((await internal("POST", `/profiles/${user.id}/points`, { expectedPoints: 0, nextPoints: 500 })).body, { updated: true });
    assert.deepEqual((await internal("POST", `/profiles/${user.id}/points`, { expectedPoints: 0, nextPoints: 900 })).body, { updated: false });
    assert.equal((await internal("GET", `/profiles/${user.id}`)).body.points, 500);
    assert.equal((await internal("POST", `/profiles/${user.id}/points`, { expectedPoints: 500, nextPoints: -1 })).status, 400);
  });

  it("updates the membership level and returns the user with the effective level", async () => {
    const { user } = await signUp();
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();

    const updated = await internal("PUT", `/profiles/${user.id}/membership`, {
      level: "premium", levelExpiresAt: expiresAt, levelFallback: "free",
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.level, "premium");
    assert.equal(updated.body.levelExpiresAt, expiresAt);

    const fullUser = await internal("GET", `/users/${user.id}`);
    assert.equal(fullUser.body.level, "premium");
    assert.equal(fullUser.body.levelExpiresAt, expiresAt);
    assert.equal(fullUser.body.hasPassword, true);

    assert.equal((await internal("PUT", `/profiles/${user.id}/membership`, { level: "admin", levelExpiresAt: null, levelFallback: null })).status, 400);
    assert.equal((await internal("PUT", `/profiles/${randomUUID()}/membership`, { level: "gold", levelExpiresAt: null, levelFallback: null })).status, 404);
  });

  it("records the avatar URL", async () => {
    const { user } = await signUp();

    assert.equal((await internal("PUT", `/profiles/${user.id}/avatar`, { avatar: "/api/assets/avatar/x?v=1" })).body.avatar, "/api/assets/avatar/x?v=1");
    assert.equal((await internal("PUT", `/profiles/${user.id}/avatar`, { avatar: null })).body.avatar, null);
    assert.equal((await internal("PUT", `/profiles/${user.id}/avatar`, {})).status, 400);
  });

  it("trusts the forwarded host and client IP only with the internal key", async () => {
    const forwarded = { "X-Frontend-Origin": "https://evil.example", "X-Client-IP": "203.0.113.9", "X-Auth-Mode": "token" };
    const { email } = await signUp();

    await request("POST", "/api/auth/password/forgot", { email }, forwarded);
    const [, untrusted] = await readMails(email);
    assert.ok(untrusted && !untrusted.text.includes("evil.example"), "an untrusted X-Frontend-Origin must not be used for links");

    // 帶內部金鑰時，每個轉送的使用者 IP 各自計算頻率限制
    for (let index = 0; index < 10; index += 1) {
      await request("POST", "/api/auth/token", { account: "nobody@example.com", password: PASSWORD }, {
        ...forwarded, "X-Internal-Api-Key": INTERNAL_KEY,
      });
    }
    const limited = await request("POST", "/api/auth/token", { account: "nobody@example.com", password: PASSWORD }, {
      ...forwarded, "X-Internal-Api-Key": INTERNAL_KEY,
    });
    const otherUser = await request("POST", "/api/auth/token", { account: "nobody@example.com", password: PASSWORD }, {
      ...forwarded, "X-Client-IP": "203.0.113.10", "X-Internal-Api-Key": INTERNAL_KEY,
    });
    assert.equal(limited.status, 429);
    assert.equal(otherUser.status, 401);
  });
});
