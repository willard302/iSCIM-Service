/**
 * 會員帳號資料表。server 啟動時執行，只建立尚不存在的資料表、索引與欄位（`ADD COLUMN IF NOT EXISTS`）；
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

-- 點數轉讓以 Email 查詢收款人；不設唯一限制，登入帳號的唯一性由 accounts.email 保證
CREATE INDEX IF NOT EXISTS profiles_email_idx ON profiles (email);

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

-- 點數流水帳；reference_id 前綴決定類型（transfer:in:、transfer:out:、store:unlock:、store:）
CREATE TABLE IF NOT EXISTS point_transactions (
  id uuid PRIMARY KEY,
  -- 寫入順序（同一毫秒寫入多筆時排序用）
  seq bigint GENERATED ALWAYS AS IDENTITY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  amount integer NOT NULL,
  balance_after integer NOT NULL,
  description text NOT NULL,
  reference_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS point_transactions_account_id_idx ON point_transactions (account_id, created_at);

CREATE TABLE IF NOT EXISTS point_transfer_favorites (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, recipient_id)
);

-- 以點數解鎖的服務；member_id 為 NULL 時是會員為自己解鎖，否則為黃金名單成員解鎖
CREATE TABLE IF NOT EXISTS service_unlocks (
  id uuid PRIMARY KEY,
  -- 寫入順序（同一毫秒寫入多筆時排序用）
  seq bigint GENERATED ALWAYS AS IDENTITY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  feature_id text NOT NULL,
  member_id text,
  -- 成員解鎖時的出生資料快照，之後該成員的出生資料不可修改
  member_birth jsonb,
  points integer NOT NULL,
  unlocked_at timestamptz NOT NULL DEFAULT now()
);
-- 限期服務（音樂療法）的到期時間；NULL 為永久解鎖。到期後重新解鎖會更新同一筆紀錄
ALTER TABLE service_unlocks ADD COLUMN IF NOT EXISTS expires_at timestamptz;
-- 新增到期時間前的音樂療法解鎖紀錄：自原購買日起 30 日有效（可重複執行，新紀錄一律已有到期時間）
UPDATE service_unlocks SET expires_at = unlocked_at + interval '30 days'
  WHERE feature_id = 'music_therapy' AND expires_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS service_unlocks_unique_idx ON service_unlocks (account_id, feature_id, COALESCE(member_id, ''));

CREATE TABLE IF NOT EXISTS gold_lists (
  account_id uuid PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  members jsonb NOT NULL,
  -- 第一次讀取時以預設名單建立、會員尚未儲存過；匯入前端專案的舊資料時可覆蓋
  from_template boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lottery_draws (
  id uuid PRIMARY KEY,
  -- 寫入順序（同一毫秒寫入多筆時排序用）
  seq bigint GENERATED ALWAYS AS IDENTITY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- 已遮罩的會員名稱，公開於抽獎動態
  name text NOT NULL,
  orb_id text NOT NULL,
  points integer NOT NULL,
  -- 自前端專案匯入的紀錄（只保留最近 50 筆）；使用次數改以 lottery_imported_usage 計算
  imported boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS lottery_draws_account_id_idx ON lottery_draws (account_id);
CREATE INDEX IF NOT EXISTS lottery_draws_created_at_idx ON lottery_draws (created_at DESC);

-- 自前端專案匯入的已使用抽獎次數
CREATE TABLE IF NOT EXISTS lottery_imported_usage (
  account_id uuid PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  used integer NOT NULL
);

-- 已入帳的 App 內購買；purchase_key 為 apple:<transaction ID>／google:<order ID>，確保只入帳一次
CREATE TABLE IF NOT EXISTS iap_transactions (
  purchase_key text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  product_id text NOT NULL,
  store text NOT NULL,
  -- 入帳當下商城目錄的新台幣售價
  price integer,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS iap_transactions_account_id_idx ON iap_transactions (account_id);

-- 脈輪檢測；subject_id 為 self（本人）或黃金名單成員 ID，result 為 ChakraDetectionResult（不含 id、subjectId、completedAt）
CREATE TABLE IF NOT EXISTS chakra_detections (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject_id text NOT NULL,
  result jsonb NOT NULL,
  completed_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS chakra_detections_account_idx ON chakra_detections (account_id, subject_id, completed_at DESC);

CREATE TABLE IF NOT EXISTS chakra_energy_detections (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject_id text NOT NULL,
  chart_id text NOT NULL,
  analysis jsonb,
  completed_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS chakra_energy_detections_account_idx ON chakra_energy_detections (account_id, subject_id, completed_at DESC);

-- 會員上傳的頭像；profiles.avatar 存放指向此圖的網址（/api/assets/avatar/:id）
CREATE TABLE IF NOT EXISTS avatars (
  account_id uuid PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE,
  content_type text NOT NULL,
  data bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;
