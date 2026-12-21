-- Cloudflare D1 schema for smu-timetable (optional cloud sync & anonymous stats)

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  plat TEXT NOT NULL DEFAULT 'desktop',
  imported INTEGER NOT NULL DEFAULT 0,
  ver TEXT NOT NULL DEFAULT '',
  pings INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS daily_active (
  day TEXT NOT NULL,
  device_id TEXT NOT NULL,
  plat TEXT NOT NULL DEFAULT 'desktop',
  PRIMARY KEY (day, device_id)
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  username_norm TEXT NOT NULL UNIQUE,
  pw_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sync (
  user_id TEXT PRIMARY KEY,
  data_json TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_photo (
  user_id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_rl (
  k TEXT PRIMARY KEY,
  cnt INTEGER NOT NULL DEFAULT 0,
  reset_at INTEGER NOT NULL
);
