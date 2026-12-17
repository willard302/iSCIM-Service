import { SCHEMA_SQL } from "./schema.js";

export interface QueryResult<T> {
  rows: T[];
}

export interface Queryable {
  query<T>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

export interface Database extends Queryable {
  /** 在同一個資料庫交易中執行；`fn` 拋出錯誤時回滾 */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  /** 執行多個不帶參數的 SQL 敘述（建立資料表） */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

const createPgDatabase = async (connectionString: string): Promise<Database> => {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString, max: 5 });
  // 閒置連線被 Neon 關閉時不讓整個行程崩潰，下次查詢會自動建立新連線
  pool.on("error", (error) => console.error("[database] Idle client error:", error.message));

  return {
    query: async <T>(sql: string, params: unknown[] = []) => {
      const result = await pool.query(sql, params);
      return { rows: result.rows as T[] };
    },
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          query: async <T>(sql: string, params: unknown[] = []) => ({ rows: (await client.query(sql, params)).rows as T[] }),
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    exec: async (sql) => {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
};

/** 本機開發與測試用：在行程內執行的 Postgres，不需安裝資料庫 */
const createPgliteDatabase = async (dataDir: string | null): Promise<Database> => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = dataDir ? new PGlite(dataDir) : new PGlite();

  return {
    query: async <T>(sql: string, params: unknown[] = []) => {
      const result = await db.query<T>(sql, params);
      return { rows: result.rows };
    },
    transaction: (fn) => db.transaction(tx => fn({
      query: async <T>(sql: string, params: unknown[] = []) => ({ rows: (await tx.query<T>(sql, params)).rows }),
    })),
    exec: async (sql) => {
      await db.exec(sql);
    },
    close: () => db.close(),
  };
};

/**
 * `DATABASE_URL`：`postgres://…`（Neon 等）使用 pg；`pglite:memory` 為記憶體資料庫，`pglite:<資料夾>` 存於本機資料夾。
 * 正式環境必須設定；本機未設定時使用記憶體資料庫，重啟後資料清空。
 */
const openDatabase = async (): Promise<Database> => {
  const url = process.env.DATABASE_URL?.trim() ?? "";

  if (!url) {
    if (process.env.NODE_ENV === "production") throw new Error("DATABASE_URL is not configured");
    console.warn("[database] DATABASE_URL is not set; using an in-memory database.");
    return createPgliteDatabase(null);
  }

  if (url.startsWith("pglite:")) {
    const target = url.slice("pglite:".length);
    return createPgliteDatabase(target === "memory" ? null : target);
  }

  return createPgDatabase(url);
};

let databasePromise: Promise<Database> | undefined;

/** 第一次使用時連線並建立資料表；server 啟動時先呼叫一次，連不上時直接啟動失敗 */
export const getDb = () => {
  databasePromise ??= openDatabase().then(async (database) => {
    await database.exec(SCHEMA_SQL);
    return database;
  });
  databasePromise.catch(() => {
    databasePromise = undefined;
  });
  return databasePromise;
};

/** 關閉連線池（行程結束前呼叫）；尚未連線時不做事 */
export const closeDb = async () => {
  const pending = databasePromise;
  databasePromise = undefined;
  if (!pending) return;
  const database = await pending.catch(() => null);
  await database?.close();
};

export const query = async <T>(sql: string, params: unknown[] = []) => (await getDb()).query<T>(sql, params);

/** 點數餘額與流水帳等需要一起成功或一起失敗的寫入 */
export const transaction = async <T>(fn: (tx: Queryable) => Promise<T>) => (await getDb()).transaction(fn);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 主鍵為 uuid 型別，非 UUID 的字串直接查詢會讓資料庫回錯誤，查詢前先排除 */
export const isUuid = (value: string) => UUID_PATTERN.test(value);

export const toIsoString = (value: Date | string) => new Date(value).toISOString();

export const toNullableIsoString = (value: Date | string | null) => (value === null ? null : toIsoString(value));

/** 違反唯一限制（例如 Email 已被使用） */
export const isUniqueViolation = (error: unknown) => (
  typeof error === "object" && error !== null && "code" in error && error.code === "23505"
);
