CREATE TABLE IF NOT EXISTS users (
  steam_id VARCHAR(32) PRIMARY KEY,
  persona_name TEXT NOT NULL,
  avatar TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS groups (
  id SERIAL PRIMARY KEY,
  owner_steam_id VARCHAR(32) NOT NULL REFERENCES users(steam_id) ON DELETE CASCADE,
  name VARCHAR(80) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  friend_steam_id VARCHAR(32) NOT NULL,
  PRIMARY KEY (group_id, friend_steam_id)
);

CREATE INDEX IF NOT EXISTS groups_owner_idx ON groups(owner_steam_id);
