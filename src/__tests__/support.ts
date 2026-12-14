import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach } from "node:test";

/**
 * 功能測試共用：以記憶體資料庫與暫存寄件匣啟動 app，並提供已完成 Email 驗證、以 token 登入的會員。
 * 檔名不是 `*.test.js`，不會被當成測試執行。
 */

export const INTERNAL_KEY = "feature-test-key";
const PASSWORD = "Contract1234";

const outboxDirectory = await mkdtemp(join(tmpdir(), "iscim-feature-outbox-"));
process.env.DATABASE_URL = "pglite:memory";
process.env.MAIL_OUTBOX = "file";
process.env.MAIL_OUTBOX_DIR = outboxDirectory;
process.env.INTERNAL_API_KEY = INTERNAL_KEY;
delete process.env.SITE_URL;
delete process.env.SMTP_HOST;

const { default: app } = await import("../app.js");
const { resetRateLimits } = await import("../middlewares/rateLimit.js");

let baseUrl = "";
let server: ReturnType<typeof app.listen>;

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

/** 需要自行組 request（例如 multipart）的測試使用 */
export const baseUrlForTests = () => baseUrl;

export interface TestResponse {
  status: number;
  headers: Headers;
  body: any;
}

export const request = async (
  method: string,
  path: string,
  options: { body?: unknown; token?: string; headers?: Record<string, string> } = {},
): Promise<TestResponse> => {
  const headers: Record<string, string> = { "X-Auth-Mode": "token", ...options.headers };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
};

export const internal = (method: string, path: string, body?: unknown) => (
  request(method, `/api/internal${path}`, { ...(body !== undefined ? { body } : {}), headers: { "X-Internal-Api-Key": INTERNAL_KEY } })
);

const readConfirmationToken = async (email: string) => {
  const fileNames = (await readdir(outboxDirectory)).filter(name => name.endsWith(".json")).sort().reverse();
  for (const name of fileNames) {
    const mail = JSON.parse(await readFile(join(outboxDirectory, name), "utf8"));
    const token = mail.to === email ? mail.text.match(/\/#\/auth\/confirm\?token=(\S+)/)?.[1] : null;
    if (token) return decodeURIComponent(token);
  }
  assert.fail(`No confirmation mail was sent to ${email}`);
};

export interface TestMember {
  id: string;
  email: string;
  token: string;
  inviteCode: string;
}

/** 註冊、驗證 Email 並以 token 登入；`level` 有值時以內部 API 設定會員等級 */
export const createMember = async (options: { level?: string; points?: number; referrerCode?: string } = {}): Promise<TestMember> => {
  const email = `member-${randomUUID()}@example.com`;
  const signup = await request("POST", "/api/auth/signup", {
    body: {
      email,
      name: "Test Member",
      password: PASSWORD,
      confirmPassword: PASSWORD,
      ...(options.referrerCode ? { referrerCode: options.referrerCode } : {}),
    },
  });
  assert.equal(signup.status, 200, JSON.stringify(signup.body));
  const verified = await request("POST", "/api/auth/confirmation/verify", { body: { token: await readConfirmationToken(email) } });
  assert.equal(verified.status, 200);

  const id = signup.body.user.id as string;
  if (options.level) {
    const updated = await internal("PUT", `/profiles/${id}/membership`, { level: options.level, levelExpiresAt: null, levelFallback: null });
    assert.equal(updated.status, 200);
  }
  if (options.points) {
    const updated = await internal("POST", `/profiles/${id}/points`, { expectedPoints: 0, nextPoints: options.points });
    assert.equal(updated.body.updated, true);
  }

  const signin = await request("POST", "/api/auth/token", { body: { account: email, password: PASSWORD } });
  assert.equal(signin.status, 200);
  return { id, email, token: signin.body.session.accessToken as string, inviteCode: signup.body.user.inviteCode as string };
};

/** 已解鎖音樂療法（付費版）的 advanced 會員 */
export const createMusicTherapyMember = async (): Promise<TestMember> => {
  const member = await createMember({ level: "advanced", points: 100 });
  const unlocked = await request("POST", "/api/store/services/unlock", { token: member.token, body: { featureIds: ["music_therapy"] } });
  assert.equal(unlocked.status, 200, JSON.stringify(unlocked.body));
  return member;
};

/** 模擬新增到期時間前、於 `days` 天前購買的解鎖紀錄，並重新執行啟動時的資料表更新 */
export const restoreLegacyServiceUnlocks = async (accountId: string, days: number) => {
  const { getDb, query } = await import("../database/db.js");
  const { SCHEMA_SQL } = await import("../database/schema.js");
  await query(
    "UPDATE service_unlocks SET expires_at = NULL, unlocked_at = now() - make_interval(days => $2) WHERE account_id = $1",
    [accountId, days],
  );
  await (await getDb()).exec(SCHEMA_SQL);
};

/** 讓會員的限期服務立即到期 */
export const expireServiceUnlocks = async (accountId: string) => {
  const { query } = await import("../database/db.js");
  await query("UPDATE service_unlocks SET expires_at = now() - interval '1 second' WHERE account_id = $1 AND expires_at IS NOT NULL", [accountId]);
};
