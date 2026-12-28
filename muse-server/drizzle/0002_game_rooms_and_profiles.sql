DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT 'Runner',
  coins INTEGER NOT NULL DEFAULT 75,
  owned_skins TEXT NOT NULL DEFAULT '["teal"]',
  selected_skin TEXT NOT NULL DEFAULT 'teal',
  best_distance INTEGER NOT NULL DEFAULT 0,
  races_played INTEGER NOT NULL DEFAULT 0,
  races_won INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'waiting',
  seed INTEGER NOT NULL,
  race_length INTEGER NOT NULL DEFAULT 900,
  winner_player_id INTEGER,
  start_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE room_players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL,
  profile_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  skin TEXT NOT NULL DEFAULT 'teal',
  is_host INTEGER NOT NULL DEFAULT 0,
  distance REAL NOT NULL DEFAULT 0,
  lane INTEGER NOT NULL DEFAULT 0,
  coins INTEGER NOT NULL DEFAULT 0,
  finished INTEGER NOT NULL DEFAULT 0,
  finish_ms INTEGER,
  last_seen INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_room_players_room ON room_players(room_id);
