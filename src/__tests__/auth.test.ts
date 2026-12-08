import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

// 記憶體資料庫與暫存寄件匣；config 於呼叫時才讀取環境變數
const outboxDirectory = await mkdtemp(join(tmpdir(), "iscim-auth-outbox-"));
process.env.DATABASE_URL = "pglite:memory";
process.env.MAIL_OUTBOX = "file";
process.env.MAIL_OUTBOX_DIR = outboxDirectory;
process.env.SITE_URL = "https://app.example";
delete process.env.SMTP_HOST;

const { default: app } = await import("../app.js");
const { resetRateLimits } = await import("../middlewares/rateLimit.js");

const PASSWORD = "Contract1234";
let baseUrl = "";
let server: ReturnType<typeof app.listen>;

interface Session {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

interface RequestOptions {
  body?: unknown;
  token?: string | undefined;
  cookie?: string;
  headers?: Record<string, string>;
  /** App 為 token 模式；false 時模擬網頁版的 cookie 模式 */
  tokenMode?: boolean;
}

const request = async (method: string, path: string, options: RequestOptions = {}) => {
  const headers: Record<string, string> = { ...options.headers };
  if (options.tokenMode !== false) headers["X-Auth-Mode"] = "token";
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
};

const readLinkToken = async (to: string, path: "/auth/confirm" | "/auth/reset-password") => {
  const fileNames = (await readdir(outboxDirectory)).filter(name => name.endsWith(".json")).sort();
  const mails = await Promise.all(fileNames.map(async name => JSON.parse(await readFile(join(outboxDirectory, name), "utf8"))));
  const pattern = new RegExp(`^https://app\\.example/#${path}\\?token=(\\S+)$`, "m");
  const token = mails.filter(mail => mail.to === to).map(mail => mail.text.match(pattern)?.[1]).filter(Boolean).at(-1);
  assert.ok(token, `No ${path} link was sent to ${to}`);
  return decodeURIComponent(token);
};

const uniqueEmail = () => `auth-${randomUUID()}@example.com`;

/** 註冊並完成 Email 驗證後以 token 模式登入 */
const signUpVerified = async (email = uniqueEmail()) => {
  const signup = await request("POST", "/api/auth/signup", {
    body: { email, name: "Contract Tester", password: PASSWORD, confirmPassword: PASSWORD },
  });
  assert.equal(signup.status, 200, JSON.stringify(signup.body));
  const verify = await request("POST", "/api/auth/confirmation/verify", {
    body: { token: await readLinkToken(email, "/auth/confirm") },
  });
  assert.equal(verify.status, 200);
  const signin = await request("POST", "/api/auth/token", { body: { account: email, password: PASSWORD } });
  assert.equal(signin.status, 200);
  return { email, user: signin.body.user, session: signin.body.session as Session };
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

describe("sign up and email confirmation", () => {
  it("creates a free member, sends a confirmation email and blocks sign-in until verified", async () => {
    const email = uniqueEmail().toUpperCase();
    const signup = await request("POST", "/api/auth/signup", {
      body: { email, name: "Contract Tester", password: PASSWORD, confirmPassword: PASSWORD },
    });

    assert.equal(signup.status, 200);
    assert.equal(signup.body.requiresEmailConfirmation, true);
    assert.equal(typeof signup.body.confirmationToken, "string");
    assert.equal(signup.body.session, undefined);
    assert.equal(signup.body.user.email, email.toLowerCase());
    assert.equal(signup.body.user.level, "free");
    assert.equal(signup.body.user.points, 0);
    assert.match(signup.body.user.inviteCode, /^[A-Z0-9]{7}$/);
    assert.match(signup.body.user.avatar, /^data:image\/svg\+xml/);

    const blocked = await request("POST", "/api/auth/token", { body: { account: email, password: PASSWORD } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.data.reason, "email-unverified");

    const status = await request("GET", "/api/auth/confirmation", {
      headers: { "X-Confirmation-Token": signup.body.confirmationToken },
    });
    assert.equal(status.status, 200);
    assert.equal(status.body.email, email.toLowerCase());
    assert.ok(status.body.retryAfterSeconds > 0);

    const token = await readLinkToken(email.toLowerCase(), "/auth/confirm");
    assert.equal((await request("POST", "/api/auth/confirmation/verify", { body: { token } })).status, 200);
    assert.equal((await request("POST", "/api/auth/confirmation/verify", { body: { token } })).status, 400);

    const signin = await request("POST", "/api/auth/token", { body: { account: email, password: PASSWORD } });
    assert.equal(signin.status, 200);
    assert.equal(signin.body.user.hasPassword, true);
    assert.deepEqual(signin.body.user.linkedAccounts, { google: null, apple: null });
  });

  it("rejects a duplicate email with 409 and invalid fields with 400", async () => {
    const { email } = await signUpVerified();
    const body = { email: email.toUpperCase(), name: "Again", password: PASSWORD, confirmPassword: PASSWORD };

    assert.equal((await request("POST", "/api/auth/signup", { body })).status, 409);
    assert.equal((await request("POST", "/api/auth/signup", { body: { ...body, email: uniqueEmail(), confirmPassword: "Other1234" } })).status, 400);
    assert.equal((await request("POST", "/api/auth/signup", { body: { ...body, email: uniqueEmail(), password: "weak", confirmPassword: "weak" } })).status, 400);
  });
});

describe("token sessions", () => {
  it("returns the guest for no token and 401 for an invalid token", async () => {
    const guest = await request("GET", "/api/auth/me");
    assert.deepEqual(guest.body, { id: "guest", name: "Guest", avatar: "", level: "guest" });
    assert.equal((await request("GET", "/api/auth/me", { token: "invalid" })).status, 401);
  });

  it("rotates the refresh token and revokes the session on sign-out", async () => {
    const { user, session } = await signUpVerified();

    const refreshed = await request("POST", "/api/auth/token/refresh", { body: { refreshToken: session.refreshToken } });
    assert.equal(refreshed.status, 200);
    assert.notEqual(refreshed.body.session.refreshToken, session.refreshToken);
    assert.equal((await request("POST", "/api/auth/token/refresh", { body: { refreshToken: session.refreshToken } })).status, 401);

    const next: Session = refreshed.body.session;
    assert.deepEqual((await request("GET", "/api/user", { token: next.accessToken })).body, user);

    assert.equal((await request("POST", "/api/auth/signout", { token: next.accessToken })).status, 204);
    assert.equal((await request("GET", "/api/auth/me", { token: next.accessToken })).status, 401);
    assert.equal((await request("POST", "/api/auth/token/refresh", { body: { refreshToken: next.refreshToken } })).status, 401);
  });

  it("rejects malformed refresh tokens without a server error", async () => {
    assert.equal((await request("POST", "/api/auth/token/refresh", { body: { refreshToken: "unknown.refresh-token" } })).status, 401);
    assert.equal((await request("POST", "/api/auth/token/refresh", { body: {} })).status, 400);
  });
});

describe("cookie sessions for the website", () => {
  it("signs in with a cookie and signs out by clearing it", async () => {
    const { email } = await signUpVerified();

    const signin = await request("POST", "/api/auth/signin", {
      tokenMode: false,
      body: { account: email, password: PASSWORD, rememberMe: true },
    });
    assert.equal(signin.status, 200);
    assert.equal(signin.body.email, email);
    const setCookie = signin.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /auth-session=[^;]+;.*HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const cookie = setCookie.split(";")[0] ?? "";

    assert.equal((await request("GET", "/api/auth/me", { tokenMode: false, cookie })).body.email, email);

    const signout = await request("POST", "/api/auth/signout", { tokenMode: false, cookie });
    assert.equal(signout.status, 204);
    assert.equal((await request("GET", "/api/auth/me", { tokenMode: false, cookie })).body.level, "guest");
  });
});

describe("profile and password", () => {
  it("updates only the given fields and validates them", async () => {
    const { session } = await signUpVerified();
    const token = session.accessToken;

    const updated = await request("PUT", "/api/user/update", {
      token,
      body: {
        name: "Updated",
        gender: "female",
        birthday: "1995-06-15",
        birthLatitude: "25.03",
        birthLongitude: "121.56",
        tags: [{ label: " Friend ", colorType: "cyan" }, { label: "  " }],
        avatar: "https://tracker.example/pixel.png",
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.name, "Updated");
    assert.equal(updated.body.gender, "female");
    assert.equal(updated.body.birthday, "1995-06-15");
    assert.deepEqual(updated.body.birthGeo, { lat: "25.03", lng: "121.56" });
    assert.deepEqual(updated.body.tags, [{ label: "Friend", colorType: "cyan" }]);
    assert.match(updated.body.avatar, /^data:image\/svg\+xml/);

    const nameOnly = await request("PUT", "/api/user/update", { token, body: { name: "Only Name" } });
    assert.equal(nameOnly.body.birthday, "1995-06-15");

    assert.equal((await request("PUT", "/api/user/update", { token, body: { birthday: "1995-02-30" } })).status, 400);
    assert.equal((await request("PUT", "/api/user/update", { token, body: { gender: "unknown" } })).status, 400);
    assert.equal((await request("PUT", "/api/user/update", { token, body: { birthLatitude: "25" } })).status, 400);
    assert.equal((await request("PUT", "/api/user/update", { body: { name: "Guest" } })).status, 401);
  });

  it("requires re-verification after changing the email and rejects a taken email", async () => {
    const { email: takenEmail } = await signUpVerified();
    const { email, session } = await signUpVerified();
    const nextEmail = uniqueEmail();

    assert.equal((await request("PUT", "/api/user/update", { token: session.accessToken, body: { email: takenEmail } })).status, 409);

    const changed = await request("PUT", "/api/user/update", { token: session.accessToken, body: { email: nextEmail } });
    assert.equal(changed.status, 200);
    assert.equal(changed.body.email, nextEmail);

    assert.equal((await request("POST", "/api/auth/token", { body: { account: nextEmail, password: PASSWORD } })).status, 403);
    const token = await readLinkToken(nextEmail, "/auth/confirm");
    assert.equal((await request("POST", "/api/auth/confirmation/verify", { body: { token } })).status, 200);
    assert.equal((await request("POST", "/api/auth/token", { body: { account: nextEmail, password: PASSWORD } })).status, 200);
    assert.equal((await request("POST", "/api/auth/token", { body: { account: email, password: PASSWORD } })).status, 401);
  });

  it("changes the password and revokes the other sessions only", async () => {
    const { email, session } = await signUpVerified();
    const other = await request("POST", "/api/auth/token", { body: { account: email, password: PASSWORD } });

    const wrong = await request("POST", "/api/user/change-password", {
      token: session.accessToken,
      body: { oldPassword: "Wrong1234", newPassword: "Changed5678", confirmPassword: "Changed5678" },
    });
    assert.equal(wrong.status, 400);

    const changed = await request("POST", "/api/user/change-password", {
      token: session.accessToken,
      body: { oldPassword: PASSWORD, newPassword: "Changed5678", confirmPassword: "Changed5678" },
    });
    assert.equal(changed.status, 200);
    assert.equal((await request("GET", "/api/auth/me", { token: session.accessToken })).status, 200);
    assert.equal((await request("GET", "/api/auth/me", { token: other.body.session.accessToken })).status, 401);
    assert.equal((await request("POST", "/api/auth/token", { body: { account: email, password: "Changed5678" } })).status, 200);
  });

  it("resets a forgotten password and signs out every session", async () => {
    const { email, session } = await signUpVerified();

    const unknown = await request("POST", "/api/auth/password/forgot", { body: { email: uniqueEmail() } });
    assert.deepEqual(unknown.body, { success: true });

    assert.equal((await request("POST", "/api/auth/password/forgot", { body: { email } })).status, 200);
    const token = await readLinkToken(email, "/auth/reset-password");
    const reset = await request("POST", "/api/auth/password/reset", {
      body: { token, password: "Changed1234", confirmPassword: "Changed1234" },
    });
    assert.equal(reset.status, 200);
    assert.equal((await request("POST", "/api/auth/token/refresh", { body: { refreshToken: session.refreshToken } })).status, 401);
    assert.equal((await request("POST", "/api/auth/token", { body: { account: email, password: "Changed1234" } })).status, 200);
  });
});

describe("account deletion", () => {
  it("requires a matching email, then deletes the account and frees the email", async () => {
    const { email, user, session } = await signUpVerified();

    assert.equal((await request("DELETE", "/api/user", { token: session.accessToken, body: { email: "other@example.com" } })).status, 400);
    assert.equal((await request("DELETE", "/api/user", { token: session.accessToken, body: { email: email.toUpperCase() } })).status, 204);
    assert.equal((await request("GET", "/api/auth/me", { token: session.accessToken })).status, 401);
    assert.equal((await request("POST", "/api/auth/token", { body: { account: email, password: PASSWORD } })).status, 401);

    const again = await signUpVerified(email);
    assert.notEqual(again.user.id, user.id);
  });
});

describe("platform", () => {
  it("responds to the health check and limits sign-in attempts per IP", async () => {
    assert.deepEqual((await request("GET", "/api/health")).body, { status: "ok" });

    for (let index = 0; index < 10; index += 1) {
      assert.equal((await request("POST", "/api/auth/token", { body: { account: uniqueEmail(), password: PASSWORD } })).status, 401);
    }
    const limited = await request("POST", "/api/auth/token", { body: { account: uniqueEmail(), password: PASSWORD } });
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
  });

  it("allows CORS only for the app origins on auth endpoints", async () => {
    const preflight = (origin: string) => fetch(`${baseUrl}/api/auth/token`, {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,x-auth-mode" },
    });

    const allowed = await preflight("capacitor://localhost");
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "capacitor://localhost");
    assert.notEqual(allowed.headers.get("access-control-allow-credentials"), "true");
    assert.equal((await preflight("https://attacker.example")).headers.get("access-control-allow-origin"), null);
  });
});
