import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { createMember, request } from "./support.js";

const { query } = await import("../database/db.js");
const { cleanupExpiredAuthData } = await import("../services/authCleanup.js");

const countRows = async (table: "auth_sessions" | "email_tokens", accountId: string) => {
  const { rows: [row] } = await query<{ count: string | number }>(
    `SELECT COUNT(*) AS count FROM ${table} WHERE account_id = $1`,
    [accountId],
  );
  return Number(row?.count ?? 0);
};

const insertEmailToken = (accountId: string, purpose: string, expiresAt: string) => query(
  `INSERT INTO email_tokens (id, account_id, purpose, email, token_hash, expires_at)
   VALUES ($1, $2, $3, 'cleanup@example.com', $4, $5)`,
  [randomUUID(), accountId, purpose, randomUUID(), expiresAt],
);

describe("auth cleanup", () => {
  it("removes expired sessions and email tokens across accounts and keeps active ones", async () => {
    const expired = await createMember();
    const active = await createMember();

    // 過期 session 的帳號之後不再登入，建立 session 時的同帳號清理不會處理到它
    await query("UPDATE auth_sessions SET expires_at = now() - interval '1 second' WHERE account_id = $1", [expired.id]);
    await insertEmailToken(expired.id, "reset-password", new Date(Date.now() - 1000).toISOString());
    await insertEmailToken(active.id, "reset-password", new Date(Date.now() + 60 * 60 * 1000).toISOString());

    const removed = await cleanupExpiredAuthData();

    assert.ok(removed.sessions >= 1);
    assert.ok(removed.emailTokens >= 1);
    assert.equal(await countRows("auth_sessions", expired.id), 0);
    assert.equal(await countRows("email_tokens", expired.id), 0);
    assert.equal(await countRows("auth_sessions", active.id), 1);
    assert.equal(await countRows("email_tokens", active.id), 1);
    assert.equal((await request("GET", "/api/user", { token: expired.token })).status, 401);
    assert.equal((await request("GET", "/api/user", { token: active.token })).status, 200);
  });
});
