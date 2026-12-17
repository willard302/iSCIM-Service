import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const outboxDirectory = await mkdtemp(join(tmpdir(), "iscim-oauth-outbox-"));
const INTERNAL_KEY = "oauth-test-key";
const GOOGLE_CLIENT_ID = "test.apps.googleusercontent.com";
const APPLE_CLIENT_ID = "cc.iscim.app.test";
process.env.DATABASE_URL = "pglite:memory";
process.env.MAIL_OUTBOX = "file";
process.env.MAIL_OUTBOX_DIR = outboxDirectory;
process.env.INTERNAL_API_KEY = INTERNAL_KEY;
process.env.GOOGLE_CLIENT_ID = GOOGLE_CLIENT_ID;
process.env.GOOGLE_CLIENT_SECRET = "test-secret";
process.env.APPLE_CLIENT_ID = APPLE_CLIENT_ID;
process.env.APPLE_TEAM_ID = "TEAM000000";
process.env.APPLE_KEY_ID = "KEY0000000";
process.env.APPLE_PRIVATE_KEY = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
delete process.env.SITE_URL;
delete process.env.SMTP_HOST;

const { default: app } = await import("../app.js");
const { resetRateLimits } = await import("../middlewares/rateLimit.js");
const { accountModel } = await import("../models/accountModel.js");

const PASSWORD = "Contract1234";
let baseUrl = "";
let server: ReturnType<typeof app.listen>;

// ---- Google／Apple token endpoint 替身：授權碼對應到預先登記的身分 ----

interface FakeIdentity {
  sub: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
}

const googleCodes = new Map<string, FakeIdentity>();
const appleCodes = new Map<string, FakeIdentity>();
const appleRevocations: string[] = [];
/** Apple 的 ID token 須帶發起授權時的 nonce；由 token endpoint 依 code 查詢 */
const appleNonces = new Map<string, string>();

let providerStalled = false;

/** 模擬 Google／Apple 沒有回應，並縮短逾時以免測試等待 10 秒 */
const withStalledProvider = async (run: () => Promise<void>) => {
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), 20);
    return controller.signal;
  };
  providerStalled = true;
  try {
    await run();
  } finally {
    providerStalled = false;
    AbortSignal.timeout = realTimeout;
  }
};

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const idToken = (payload: object) => `${encode({ alg: "none" })}.${encode(payload)}.signature`;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const form = new URLSearchParams(String(init?.body ?? ""));
  const exp = Math.floor(Date.now() / 1000) + 600;

  if (providerStalled && /googleapis\.com|appleid\.apple\.com/.test(url)) {
    // 已送出 header 但內容遲遲不來，直到請求的 signal 中斷
    assert.ok(init?.signal, "OAuth requests must have a timeout");
    const { signal } = init;
    return new Response(new ReadableStream({
      start: controller => signal.addEventListener("abort", () => controller.error(signal.reason)),
    }));
  }
  if (url === "https://oauth2.googleapis.com/token") {
    const identity = googleCodes.get(form.get("code") ?? "");
    if (!identity) return new Response('{"error":"invalid_grant"}', { status: 400 });
    return Response.json({
      id_token: idToken({
        iss: "https://accounts.google.com", aud: GOOGLE_CLIENT_ID, exp,
        sub: identity.sub, email: identity.email, email_verified: identity.emailVerified ?? true, name: identity.name,
      }),
    });
  }
  if (url === "https://appleid.apple.com/auth/token") {
    const code = form.get("code") ?? "";
    const identity = appleCodes.get(code);
    if (!identity) return new Response('{"error":"invalid_grant"}', { status: 400 });
    return Response.json({
      id_token: idToken({
        iss: "https://appleid.apple.com", aud: APPLE_CLIENT_ID, exp, nonce: appleNonces.get(code),
        sub: identity.sub, email: identity.email, email_verified: "true",
      }),
      refresh_token: `apple-refresh-${identity.sub}`,
    });
  }
  if (url === "https://appleid.apple.com/auth/revoke") {
    appleRevocations.push(form.get("token") ?? "");
    return new Response(null, { status: 200 });
  }
  return realFetch(input, init);
}) as typeof fetch;

// ---- HTTP helpers ----

interface Options {
  body?: unknown;
  form?: Record<string, string>;
  headers?: Record<string, string>;
}

const request = async (method: string, path: string, options: Options = {}) => {
  const headers: Record<string, string> = { ...options.headers };
  let body: string | undefined;
  if (options.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(options.form).toString();
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await fetch(`${baseUrl}${path}`, { method, headers, redirect: "manual", ...(body !== undefined ? { body } : {}) });
  const text = await response.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: response.status, headers: response.headers, body: json };
};

const token = (headers: Record<string, string> = {}) => ({ "X-Auth-Mode": "token", ...headers });

/** 取出 Set-Cookie 中某個 cookie 的 `name=value`，供下一個請求帶回 */
const readSetCookie = (headers: Headers, name: string) => (
  headers.getSetCookie().find(cookie => cookie.startsWith(`${name}=`))?.split(";")[0]
);

const startNative = async (provider: "google" | "apple", headers: Record<string, string> = {}, path = `/api/auth/${provider}`) => {
  const response = await request("POST", path, { body: { platform: "native" }, headers });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body as { redirectUrl: string; oauthState: string };
};

const registerAppleCode = (redirectUrl: string, identity: FakeIdentity) => {
  const code = `apple-${randomUUID()}`;
  appleCodes.set(code, identity);
  appleNonces.set(code, new URL(redirectUrl).searchParams.get("nonce") ?? "");
  return code;
};

const registerGoogleCode = (identity: FakeIdentity) => {
  const code = `google-${randomUUID()}`;
  googleCodes.set(code, identity);
  return code;
};

const signUpVerified = async (email: string) => {
  const response = await request("POST", "/api/auth/signup", {
    body: { email, name: "Password User", password: PASSWORD, confirmPassword: PASSWORD },
    headers: token(),
  });
  assert.equal(response.status, 200);
  const fileNames = (await readdir(outboxDirectory)).filter(name => name.endsWith(".json")).sort();
  for (const name of fileNames.reverse()) {
    const mail = JSON.parse(await readFile(join(outboxDirectory, name), "utf8"));
    const confirmToken = mail.to === email ? mail.text.match(/\/#\/auth\/confirm\?token=(\S+)/)?.[1] : null;
    if (confirmToken) {
      const verified = await request("POST", "/api/auth/confirmation/verify", { body: { token: decodeURIComponent(confirmToken) } });
      assert.equal(verified.status, 200);
      return;
    }
  }
  assert.fail(`No confirmation mail for ${email}`);
};

const signInWithPassword = (email: string) => request("POST", "/api/auth/token", {
  body: { account: email, password: PASSWORD }, headers: token(),
});

before(() => {
  server = app.listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await rm(outboxDirectory, { recursive: true, force: true });
});

beforeEach(() => resetRateLimits());

describe("OAuth sign-in", () => {
  it("validates the platform and intent", async () => {
    assert.equal((await request("POST", "/api/auth/google", { body: { platform: "ios" } })).status, 400);
    assert.equal((await request("POST", "/api/auth/apple", { body: { intent: "other" } })).status, 400);
  });

  it("builds the callback URL from X-Frontend-Origin only for internal requests", async () => {
    // 部署平台的 proxy 可能把 X-Forwarded-Host 改成本服務的網域，不影響結果
    const forwarded = await startNative("google", {
      "X-Frontend-Origin": "https://tsm.example", "X-Forwarded-Host": "iscim.example", "X-Internal-Api-Key": INTERNAL_KEY,
    });
    assert.equal(new URL(forwarded.redirectUrl).searchParams.get("redirect_uri"), "https://tsm.example/api/auth/callback");

    const spoofed = await startNative("google", { "X-Frontend-Origin": "https://evil.example" });
    assert.notEqual(new URL(spoofed.redirectUrl).searchParams.get("redirect_uri"), "https://evil.example/api/auth/callback");

    const invalid = await startNative("google", { "X-Frontend-Origin": "javascript:alert(1)", "X-Internal-Api-Key": INTERNAL_KEY });
    assert.match(new URL(invalid.redirectUrl).searchParams.get("redirect_uri") ?? "", /^http:\/\/127\.0\.0\.1:\d+\/api\/auth\/callback$/);
  });

  it("signs in a new Google user on the app and reuses the account afterwards", async () => {
    const email = `google-${randomUUID()}@example.com`;
    const identity = { sub: `g-${randomUUID()}`, email, name: "Google User" };

    const first = await startNative("google");
    const signedIn = await request("POST", "/api/auth/token/google", {
      body: { code: registerGoogleCode(identity), oauthState: first.oauthState },
    });
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
    assert.equal(signedIn.body.user.name, "Google User");
    assert.equal(signedIn.body.user.hasPassword, false);
    assert.deepEqual(signedIn.body.user.linkedAccounts, { google: email, apple: null });
    assert.ok(signedIn.body.session.accessToken);

    const second = await startNative("google");
    const again = await request("POST", "/api/auth/token/google", {
      body: { code: registerGoogleCode(identity), oauthState: second.oauthState },
    });
    assert.equal(again.body.user.id, signedIn.body.user.id);
  });

  it("rejects missing fields, invalid state and invalid codes", async () => {
    assert.equal((await request("POST", "/api/auth/token/google", { body: { code: "x" } })).status, 400);
    assert.equal((await request("POST", "/api/auth/token/apple", { body: { code: "x", oauthState: "invalid" } })).status, 401);

    const { oauthState } = await startNative("google");
    assert.equal((await request("POST", "/api/auth/token/google", { body: { code: "unknown", oauthState } })).status, 401);
  });

  it("times out when the provider does not respond", async () => {
    await withStalledProvider(async () => {
      for (const provider of ["google", "apple"] as const) {
        const { oauthState } = await startNative(provider);
        const native = await request("POST", `/api/auth/token/${provider}`, { body: { code: "x", oauthState } });
        assert.equal(native.status, 504, provider);
      }

      // 網頁版回到登入頁
      const started = await request("POST", "/api/auth/google", { body: {} });
      const state = new URL(started.body.redirectUrl).searchParams.get("state") ?? "";
      const callback = await request("GET", `/api/auth/callback?code=x&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: readSetCookie(started.headers, "google-oauth")! },
      });
      assert.equal(callback.status, 302);
      assert.equal(callback.headers.get("location"), "/#/auth/signin");
    });
  });

  it("refuses Google emails that are not verified", async () => {
    const { oauthState } = await startNative("google");
    const code = registerGoogleCode({ sub: `g-${randomUUID()}`, email: `unverified-${randomUUID()}@example.com`, emailVerified: false });
    assert.equal((await request("POST", "/api/auth/token/google", { body: { code, oauthState } })).status, 403);
  });

  it("links a Google sign-in to the existing account with the same verified email", async () => {
    const email = `existing-${randomUUID()}@example.com`;
    await signUpVerified(email);

    const { oauthState } = await startNative("google");
    const signedIn = await request("POST", "/api/auth/token/google", {
      body: { code: registerGoogleCode({ sub: `g-${randomUUID()}`, email }), oauthState },
    });
    assert.equal(signedIn.status, 200);
    // 帳號已驗證，密碼保留
    assert.equal(signedIn.body.user.hasPassword, true);
    assert.equal((await signInWithPassword(email)).status, 200);
  });

  it("clears the password of an unverified account taken over by a verified Google sign-in", async () => {
    const email = `squatted-${randomUUID()}@example.com`;
    const signup = await request("POST", "/api/auth/signup", {
      body: { email, name: "Squatter", password: PASSWORD, confirmPassword: PASSWORD }, headers: token(),
    });
    assert.equal(signup.status, 200);

    const { oauthState } = await startNative("google");
    const signedIn = await request("POST", "/api/auth/token/google", {
      body: { code: registerGoogleCode({ sub: `g-${randomUUID()}`, email }), oauthState },
    });
    assert.equal(signedIn.status, 200);
    assert.equal(signedIn.body.user.id, signup.body.user.id);
    assert.equal(signedIn.body.user.hasPassword, false);
    assert.equal((await signInWithPassword(email)).status, 401);
  });

  it("completes the web Google flow with the verifier cookie", async () => {
    const started = await request("POST", "/api/auth/google", { body: {} });
    const verifierCookie = readSetCookie(started.headers, "google-oauth");
    assert.ok(verifierCookie);
    const state = new URL(started.body.redirectUrl).searchParams.get("state") ?? "";
    const code = registerGoogleCode({ sub: `g-${randomUUID()}`, email: `web-${randomUUID()}@example.com` });

    const withoutCookie = await request("GET", `/api/auth/callback?code=${code}&state=${encodeURIComponent(state)}`);
    assert.equal(withoutCookie.status, 302);
    assert.equal(withoutCookie.headers.get("location"), "/#/auth/signin");

    const callback = await request("GET", `/api/auth/callback?code=${code}&state=${encodeURIComponent(state)}`, {
      headers: { Cookie: verifierCookie },
    });
    assert.equal(callback.status, 302);
    assert.equal(callback.headers.get("location"), "/#/dashboard");
    const sessionCookie = readSetCookie(callback.headers, "auth-session");
    assert.ok(sessionCookie);

    const me = await request("GET", "/api/auth/me", { headers: { Cookie: sessionCookie } });
    assert.notEqual(me.body.level, "guest");
  });

  it("redirects native callbacks to the app deep link", async () => {
    const { redirectUrl } = await startNative("apple");
    const state = new URL(redirectUrl).searchParams.get("state") ?? "";
    const callback = await request("POST", "/api/auth/apple/callback", {
      form: { code: "apple-code", state, user: JSON.stringify({ name: { firstName: "小明", lastName: "王" } }) },
    });
    assert.equal(callback.status, 303);
    const location = new URL(callback.headers.get("location") ?? "");
    assert.equal(`${location.protocol}//${location.host}${location.pathname}`, "cc.iscim.app://auth/callback");
    assert.equal(location.searchParams.get("provider"), "apple");
    assert.equal(location.searchParams.get("code"), "apple-code");
    assert.equal(location.searchParams.get("name"), "王小明");
  });

  it("signs in with Apple, stores the refresh token and revokes it on account deletion", async () => {
    const email = `apple-${randomUUID()}@privaterelay.appleid.com`;
    const sub = `a-${randomUUID()}`;
    const { redirectUrl, oauthState } = await startNative("apple");
    const signedIn = await request("POST", "/api/auth/token/apple", {
      body: { code: registerAppleCode(redirectUrl, { sub, email }), oauthState, name: "Apple User" },
    });
    assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
    assert.equal(signedIn.body.user.name, "Apple User");

    const deleted = await request("DELETE", "/api/user", {
      body: { email }, headers: token({ Authorization: `Bearer ${signedIn.body.session.accessToken}` }),
    });
    assert.equal(deleted.status, 204);
    assert.ok(appleRevocations.includes(`apple-refresh-${sub}`));
  });
});

describe("social account linking", () => {
  it("requires sign-in and a supported provider", async () => {
    assert.equal((await request("POST", "/api/user/social-links/google", { body: { platform: "native" } })).status, 401);

    const email = `linker-${randomUUID()}@example.com`;
    await signUpVerified(email);
    const { body } = await signInWithPassword(email);
    const auth = token({ Authorization: `Bearer ${body.session.accessToken}` });
    assert.equal((await request("POST", "/api/user/social-links/facebook", { body: {}, headers: auth })).status, 404);
  });

  it("links Google to the signed-in account and does not accept sign-in state", async () => {
    const email = `linker-${randomUUID()}@example.com`;
    await signUpVerified(email);
    const { body } = await signInWithPassword(email);
    const auth = token({ Authorization: `Bearer ${body.session.accessToken}` });
    const googleEmail = `linked-${randomUUID()}@gmail.com`;
    const identity = { sub: `g-${randomUUID()}`, email: googleEmail };

    // 登入用的 oauthState 不能拿來綁定
    const signInState = await startNative("google");
    const rejected = await request("POST", "/api/user/social-links/google/complete", {
      body: { code: registerGoogleCode(identity), oauthState: signInState.oauthState }, headers: auth,
    });
    assert.equal(rejected.status, 401);

    const { oauthState } = await startNative("google", auth, "/api/user/social-links/google");
    const linked = await request("POST", "/api/user/social-links/google/complete", {
      body: { code: registerGoogleCode(identity), oauthState }, headers: auth,
    });
    assert.equal(linked.status, 200);

    const me = await request("GET", "/api/auth/me", { headers: auth });
    assert.deepEqual(me.body.linkedAccounts, { google: googleEmail, apple: null });
  });
});

describe("accountModel OAuth links", () => {
  it("does not link a provider account that already belongs to someone else", async () => {
    const sub = `g-${randomUUID()}`;
    const owner = await accountModel.createOAuth({ id: randomUUID(), email: `owner-${randomUUID()}@example.com`, provider: "google", sub });
    assert.ok(owner);
    const other = await accountModel.createOAuth({ id: randomUUID(), email: `other-${randomUUID()}@example.com`, provider: "apple", sub: `a-${randomUUID()}` });
    assert.ok(other);

    assert.equal(await accountModel.linkOAuthSub(other.id, "google", sub, "x@example.com"), false);
    assert.equal(await accountModel.linkOAuthSub(owner.id, "google", `g-${randomUUID()}`, "x@example.com"), false);
    assert.equal(await accountModel.linkOAuthSub(owner.id, "google", sub, "updated@example.com"), true);
    assert.equal((await accountModel.findById(owner.id))?.googleEmail, "updated@example.com");
    assert.equal(await accountModel.linkOAuthSubByVerifiedEmail(other.id, "google", sub, other.email), null);
  });
});
