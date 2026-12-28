import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const profiles = sqliteTable("profiles", {
  id: text("id").primaryKey(),
  name: text("name").notNull().default("Runner"),
  coins: integer("coins").notNull().default(75),
  ownedSkins: text("owned_skins").notNull().default('["teal"]'),
  selectedSkin: text("selected_skin").notNull().default("teal"),
  bestDistance: integer("best_distance").notNull().default(0),
  racesPlayed: integer("races_played").notNull().default(0),
  racesWon: integer("races_won").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const rooms = sqliteTable("rooms", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull().unique(),
  status: text("status", { enum: ["waiting", "countdown", "racing", "finished"] })
    .notNull()
    .default("waiting"),
  seed: integer("seed").notNull(),
  raceLength: integer("race_length").notNull().default(900),
  winnerPlayerId: integer("winner_player_id"),
  startAt: integer("start_at"),
  powerEffect: text("power_effect"),
  powerSeq: integer("power_seq").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const roomPlayers = sqliteTable("room_players", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  roomId: integer("room_id").notNull(),
  tokenHash: text("token_hash").notNull(),
  profileId: text("profile_id").notNull().default(""),
  name: text("name").notNull(),
  skin: text("skin").notNull().default("teal"),
  isHost: integer("is_host").notNull().default(0),
  distance: real("distance").notNull().default(0),
  lane: integer("lane").notNull().default(0),
  coins: integer("coins").notNull().default(0),
  finished: integer("finished").notNull().default(0),
  finishMs: integer("finish_ms"),
  lastSeen: integer("last_seen").notNull(),
  createdAt: integer("created_at").notNull(),
});
