/**
 * 會員帳號資料表。server 啟動時執行，只建立尚不存在的資料表與索引；
 * 之後若要變更既有欄位，需另外撰寫遷移，不能只改這裡。
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY,
  -- 一律以小寫保存，比對時不分大小寫
  email text NOT NULL UNIQUE,
  -- 只以第三方登入建立的帳號沒有密碼
  password_hash text,
  google_sub text UNIQUE,
  google_email text,
  apple_sub text UNIQUE,
  apple_email text,
  -- 刪除帳號時用來撤銷 Apple 授權
  apple_refresh_token text,
  -- 未驗證為 NULL；變更 Email 時改回 NULL
  email_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS profiles (
  id uuid PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  email text,
  name text,
  avatar text,
  level text NOT NULL DEFAULT 'free',
  -- 限期方案到期時間；到期後改用 level_fallback
  level_expires_at timestamptz,
  level_fallback text,
  points integer NOT NULL DEFAULT 0,
  referrer_code text,
  invite_code text NOT NULL UNIQUE,
  music_therapy boolean NOT NULL DEFAULT false,
  birth_city_id text,
  birth_city_name text,
  birth_country_code text,
  birth_latitude text,
  birth_longitude text,
  -- YYYY-MM-DD；以文字保存，避免日期型別經時區轉換後偏移一天
  birthday text,
  -- 1 male、2 female、3 other
  gender smallint,
  phone text,
  tags jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- session token 秘密部分的 SHA-256，不保存原文
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_sessions_account_id_idx ON auth_sessions (account_id);

CREATE TABLE IF NOT EXISTS email_tokens (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('verify-email', 'reset-password')),
  -- 寄送時的收件地址；帳號 Email 之後變更時，此信件即失效
  email text NOT NULL,
  -- 連結內 token 的 SHA-256，不保存原文
  token_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  -- 同帳號、同用途只保留最新一封信的 token
  UNIQUE (account_id, purpose)
);
CREATE INDEX IF NOT EXISTS email_tokens_token_hash_idx ON email_tokens (purpose, token_hash);

CREATE TABLE IF NOT EXISTS music_playlists (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  title text NOT NULL,
  intro text,
  -- 建立時從音樂目錄複製的曲目（含使用者指定的脈輪參數）
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS music_playlists_account_id_idx ON music_playlists (account_id);

CREATE TABLE IF NOT EXISTS music_schedules (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- HH:mm
  time text NOT NULL,
  -- 0（週日）～6，由小到大
  weekdays smallint[] NOT NULL,
  -- 推薦清單、預設個人清單的 ID，或 music_playlists.id
  playlist_id text NOT NULL,
  fade_in_seconds integer NOT NULL,
  enabled boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS music_schedules_account_id_idx ON music_schedules (account_id);
`;
