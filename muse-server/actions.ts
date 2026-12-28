import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, eq, lt } from "drizzle-orm";
import * as schema from "./schema";

const SKIN_PRICES: Record<string, number> = {
  teal: 0,
  sunset: 60,
  neon: 150,
  mint: 250,
  royal: 400,
  gold: 700,
};
const RACE_LENGTH = 900;
const WIN_BONUS = 50;
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

const guestId = z.string().min(8).max(64);
const playerName = z.string().trim().min(1).max(16);
const skinId = z.string().min(1).max(24);
const roomCode = z.string().trim().min(4).max(8);
const token = z.string().min(16).max(80);

const profileShape = z.object({
  name: z.string(),
  coins: z.number(),
  ownedSkins: z.array(z.string()),
  selectedSkin: z.string(),
  bestDistance: z.number(),
  racesPlayed: z.number(),
  racesWon: z.number(),
});

const powerId = z.enum(["rope", "boost", "shield", "magnet", "freeze", "jump"]);
const POWER_DURATIONS: Record<string, number> = {
  rope: 2800, boost: 3200, shield: 9000, magnet: 6000, freeze: 2200, jump: 8000,
};

const roomShape = z.object({
  code: z.string(),
  status: z.enum(["waiting", "countdown", "racing", "finished"]),
  seed: z.number(),
  raceLength: z.number(),
  startAt: z.number().nullable(),
  winnerPlayerId: z.number().nullable(),
  powerEffect: z
    .object({
      seq: z.number(),
      type: powerId,
      fromPlayerId: z.number(),
      expiresAt: z.number(),
    })
    .nullable(),
  serverNow: z.number(),
  players: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      skin: z.string(),
      isHost: z.boolean(),
      distance: z.number(),
      lane: z.number(),
      coins: z.number(),
      finished: z.boolean(),
      finishMs: z.number().nullable(),
      lastSeen: z.number(),
    }),
  ),
});

type RoomState = z.infer<typeof roomShape>;
type ProfileState = z.infer<typeof profileShape>;

function identityOf(ctx: Ctx, gid: string): string {
  const v = ctx.viewer;
  if (v?.source === "peer") return `peer:${v.museId}`;
  if (v?.source === "local") {
    if (v.onBehalfOf) return `peer:${v.onBehalfOf.museId}`;
    return `owner:${v.ownerUserId}`;
  }
  return `guest:${gid}`;
}

function defaultProfile(ctx: Ctx): ProfileState {
  const v = ctx.viewer;
  const name =
    v?.source === "peer" ? (v.name ?? "Runner") : v?.source === "local" ? (v.onBehalfOf?.name ?? "Runner") : "Runner";
  return {
    name: name.slice(0, 16) || "Runner",
    coins: 75,
    ownedSkins: ["teal"],
    selectedSkin: "teal",
    bestDistance: 0,
    racesPlayed: 0,
    racesWon: 0,
  };
}

async function loadProfile(ctx: Ctx, id: string): Promise<ProfileState> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.profiles).where(eq(schema.profiles.id, id)).limit(1);
  const row = rows[0];
  if (!row) return defaultProfile(ctx);
  let owned: string[] = ["teal"];
  try {
    const parsed: unknown = JSON.parse(row.ownedSkins);
    if (Array.isArray(parsed)) owned = parsed.filter((s): s is string => typeof s === "string");
  } catch {
    owned = ["teal"];
  }
  if (!owned.includes("teal")) owned.unshift("teal");
  return {
    name: row.name,
    coins: row.coins,
    ownedSkins: owned,
    selectedSkin: owned.includes(row.selectedSkin) ? row.selectedSkin : "teal",
    bestDistance: row.bestDistance,
    racesPlayed: row.racesPlayed,
    racesWon: row.racesWon,
  };
}

async function saveProfile(ctx: Ctx, id: string, p: ProfileState): Promise<void> {
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  const values = {
    id,
    name: p.name,
    coins: Math.max(0, Math.floor(p.coins)),
    ownedSkins: JSON.stringify(p.ownedSkins),
    selectedSkin: p.selectedSkin,
    bestDistance: Math.floor(p.bestDistance),
    racesPlayed: p.racesPlayed,
    racesWon: p.racesWon,
    createdAt: now,
    updatedAt: now,
  };
  await db
    .insert(schema.profiles)
    .values(values)
    .onConflictDoUpdate({
      target: schema.profiles.id,
      set: { ...values, createdAt: undefined },
    });
}

async function awardCoins(ctx: Ctx, profileId: string, coins: number, won: boolean): Promise<void> {
  if (!profileId) return;
  const p = await loadProfile(ctx, profileId);
  p.coins += Math.max(0, Math.floor(coins));
  if (won) p.racesWon += 1;
  await saveProfile(ctx, profileId, p);
}

function randomCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length] ?? "X").join("");
}

function randomToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashToken(t: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function roomState(ctx: Ctx, roomId: number): Promise<RoomState> {
  const db = ctx.db<typeof schema>();
  const rooms = await db.select().from(schema.rooms).where(eq(schema.rooms.id, roomId)).limit(1);
  const room = rooms[0];
  if (!room) throw new Error("That room no longer exists.");
  const players = await db
    .select()
    .from(schema.roomPlayers)
    .where(eq(schema.roomPlayers.roomId, roomId))
    .orderBy(asc(schema.roomPlayers.id));
  let powerEffect: RoomState["powerEffect"] = null;
  if (room.powerEffect) {
    try {
      const parsed = JSON.parse(room.powerEffect) as RoomState["powerEffect"];
      if (parsed && typeof parsed.seq === "number") powerEffect = parsed;
    } catch {
      powerEffect = null;
    }
  }
  return {
    code: room.code,
    status: room.status,
    seed: room.seed,
    raceLength: room.raceLength,
    startAt: room.startAt,
    winnerPlayerId: room.winnerPlayerId,
    powerEffect,
    serverNow: Date.now(),
    players: players.map((p) => ({
      id: p.id,
      name: p.name,
      skin: p.skin,
      isHost: p.isHost === 1,
      distance: p.distance,
      lane: p.lane,
      coins: p.coins,
      finished: p.finished === 1,
      finishMs: p.finishMs,
      lastSeen: p.lastSeen,
    })),
  };
}

async function findRoomByCode(ctx: Ctx, code: string) {
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.rooms)
    .where(eq(schema.rooms.code, code.trim().toUpperCase()))
    .limit(1);
  return rows[0] ?? null;
}

async function verifiedPlayer(ctx: Ctx, code: string, playerId: number, tok: string) {
  const room = await findRoomByCode(ctx, code);
  if (!room) throw new Error("That room no longer exists. Create or join a new one.");
  const db = ctx.db<typeof schema>();
  const rows = await db
    .select()
    .from(schema.roomPlayers)
    .where(and(eq(schema.roomPlayers.id, playerId), eq(schema.roomPlayers.roomId, room.id)))
    .limit(1);
  const player = rows[0];
  if (!player || player.tokenHash !== (await hashToken(tok))) {
    throw new Error("You are not in this room anymore. Join again with the code.");
  }
  return { room, player };
}

async function cleanupOldRooms(ctx: Ctx): Promise<void> {
  try {
    const db = ctx.db<typeof schema>();
    const cutoff = Date.now() - 6 * 60 * 60 * 1000;
    const old = await db.select().from(schema.rooms).where(lt(schema.rooms.updatedAt, cutoff));
    for (const r of old) {
      await db.delete(schema.roomPlayers).where(eq(schema.roomPlayers.roomId, r.id));
      await db.delete(schema.rooms).where(eq(schema.rooms.id, r.id));
    }
  } catch {
    // Cleanup is best-effort; never block creating a room.
  }
}

export const Actions = {
  getProfile: defineAction({
    description: "Returns the player's profile: name, coins, owned skins, best distance and race record.",
    request: z.object({ guestId }),
    response: z.object({ profile: profileShape }),
    async handler(ctx, args) {
      return { profile: await loadProfile(ctx, identityOf(ctx, args.guestId)) };
    },
  }),

  updateProfile: defineAction({
    description: "Saves the player's display name and selected skin.",
    request: z.object({ guestId, name: playerName.optional(), selectedSkin: skinId.optional() }),
    response: z.object({ profile: profileShape }),
    async handler(ctx, args) {
      const id = identityOf(ctx, args.guestId);
      const p = await loadProfile(ctx, id);
      if (args.name) p.name = args.name;
      if (args.selectedSkin) {
        if (!p.ownedSkins.includes(args.selectedSkin)) throw new Error("You don't own that skin yet.");
        p.selectedSkin = args.selectedSkin;
      }
      await saveProfile(ctx, id, p);
      ctx.invalidateQueries();
      return { profile: p };
    },
  }),

  buySkin: defineAction({
    description: "Buys a runner skin with in-game coins and equips it.",
    request: z.object({ guestId, skinId }),
    response: z.object({ profile: profileShape }),
    async handler(ctx, args) {
      const price = SKIN_PRICES[args.skinId];
      if (price === undefined) throw new Error("That skin doesn't exist.");
      const id = identityOf(ctx, args.guestId);
      const p = await loadProfile(ctx, id);
      if (p.ownedSkins.includes(args.skinId)) {
        p.selectedSkin = args.skinId;
      } else {
        if (p.coins < price) throw new Error(`You need ${price} coins for that skin. Keep running!`);
        p.coins -= price;
        p.ownedSkins.push(args.skinId);
        p.selectedSkin = args.skinId;
      }
      await saveProfile(ctx, id, p);
      ctx.invalidateQueries();
      return { profile: p };
    },
  }),

  recordSingleRun: defineAction({
    description: "Records a finished single-player run, banking its coins and updating the best distance.",
    request: z.object({
      guestId,
      distance: z.number().min(0).max(100000),
      coins: z.number().int().min(0).max(2000),
    }),
    response: z.object({ profile: profileShape, newBest: z.boolean() }),
    async handler(ctx, args) {
      const id = identityOf(ctx, args.guestId);
      const p = await loadProfile(ctx, id);
      const banked = Math.min(args.coins, Math.floor(args.distance / 4) + 60);
      p.coins += banked;
      const newBest = Math.floor(args.distance) > p.bestDistance;
      if (newBest) p.bestDistance = Math.floor(args.distance);
      await saveProfile(ctx, id, p);
      ctx.invalidateQueries();
      return { profile: p, newBest };
    },
  }),

  createRoom: defineAction({
    description: "Creates a multiplayer race room and returns its random 6-character join code.",
    request: z.object({ guestId, name: playerName, skin: skinId }),
    response: z.object({ room: roomShape, playerId: z.number(), token: z.string() }),
    async handler(ctx, args) {
      await cleanupOldRooms(ctx);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const tok = randomToken();
      let roomId = 0;
      let code = "";
      for (let attempt = 0; attempt < 8 && !roomId; attempt++) {
        code = randomCode();
        try {
          const inserted = await db
            .insert(schema.rooms)
            .values({
              code,
              status: "waiting",
              seed: Math.floor(Math.random() * 2_000_000_000),
              raceLength: RACE_LENGTH,
              winnerPlayerId: null,
              startAt: null,
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          roomId = inserted[0]?.id ?? 0;
        } catch {
          roomId = 0; // code collision — try another
        }
      }
      if (!roomId) throw new Error("Couldn't create a room right now. Try again.");
      const insertedPlayer = await db
        .insert(schema.roomPlayers)
        .values({
          roomId,
          tokenHash: await hashToken(tok),
          profileId: identityOf(ctx, args.guestId),
          name: args.name,
          skin: SKIN_PRICES[args.skin] !== undefined ? args.skin : "teal",
          isHost: 1,
          distance: 0,
          lane: -1,
          coins: 0,
          finished: 0,
          finishMs: null,
          lastSeen: now,
          createdAt: now,
        })
        .returning();
      const playerId = insertedPlayer[0]?.id;
      if (!playerId) throw new Error("Couldn't create a room right now. Try again.");
      ctx.invalidateQueries();
      return { room: await roomState(ctx, roomId), playerId, token: tok };
    },
  }),

  joinRoom: defineAction({
    description: "Joins an existing race room by its code as the second racer.",
    request: z.object({ guestId, code: roomCode, name: playerName, skin: skinId }),
    response: z.object({ room: roomShape, playerId: z.number(), token: z.string() }),
    async handler(ctx, args) {
      const room = await findRoomByCode(ctx, args.code);
      if (!room) throw new Error(`No room found with code ${args.code.trim().toUpperCase()}. Check the code and try again.`);
      if (room.status !== "waiting") throw new Error("That race has already started. Ask for a new room code.");
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.roomPlayers)
        .where(eq(schema.roomPlayers.roomId, room.id));
      if (existing.length >= 2) throw new Error("That room is already full — two racers are in.");
      const now = Date.now();
      const tok = randomToken();
      const insertedPlayer = await db
        .insert(schema.roomPlayers)
        .values({
          roomId: room.id,
          tokenHash: await hashToken(tok),
          profileId: identityOf(ctx, args.guestId),
          name: args.name,
          skin: SKIN_PRICES[args.skin] !== undefined ? args.skin : "teal",
          isHost: existing.length === 0 ? 1 : 0,
          distance: 0,
          lane: existing.length === 0 ? -1 : 1,
          coins: 0,
          finished: 0,
          finishMs: null,
          lastSeen: now,
          createdAt: now,
        })
        .returning();
      const playerId = insertedPlayer[0]?.id;
      if (!playerId) throw new Error("Couldn't join that room. Try again.");
      await db.update(schema.rooms).set({ updatedAt: now }).where(eq(schema.rooms.id, room.id));
      ctx.invalidateQueries();
      return { room: await roomState(ctx, room.id), playerId, token: tok };
    },
  }),

  getRoom: defineAction({
    description: "Returns the live state of a race room: players, positions, countdown and winner.",
    request: z.object({ code: roomCode, playerId: z.number().int(), token }),
    response: z.object({ room: roomShape }),
    async handler(ctx, args) {
      const { room, player } = await verifiedPlayer(ctx, args.code, args.playerId, args.token);
      const now = Date.now();
      if (now - player.lastSeen > 4000) {
        try {
          await ctx
            .db<typeof schema>()
            .update(schema.roomPlayers)
            .set({ lastSeen: now })
            .where(eq(schema.roomPlayers.id, player.id));
        } catch {
          // Presence heartbeat is best-effort (e.g. view-only guests).
        }
      }
      return { room: await roomState(ctx, room.id) };
    },
  }),

  startRace: defineAction({
    description: "Host starts the race: a synced countdown begins for both racers on the same obstacle track.",
    request: z.object({ code: roomCode, playerId: z.number().int(), token }),
    response: z.object({ room: roomShape }),
    async handler(ctx, args) {
      const { room, player } = await verifiedPlayer(ctx, args.code, args.playerId, args.token);
      if (player.isHost !== 1) throw new Error("Only the room host can start the race.");
      if (room.status !== "waiting") throw new Error("The race is already underway.");
      const db = ctx.db<typeof schema>();
      const players = await db
        .select()
        .from(schema.roomPlayers)
        .where(eq(schema.roomPlayers.roomId, room.id));
      if (players.length < 2) throw new Error("Wait for the second racer to join with your code first.");
      const now = Date.now();
      for (const p of players) {
        await db
          .update(schema.roomPlayers)
          .set({ distance: 0, lane: p.isHost === 1 ? -1 : 1, coins: 0, finished: 0, finishMs: null, lastSeen: now })
          .where(eq(schema.roomPlayers.id, p.id));
      }
      await db
        .update(schema.rooms)
        .set({ status: "countdown", startAt: now + 3600, winnerPlayerId: null, powerEffect: null, updatedAt: now })
        .where(eq(schema.rooms.id, room.id));
      for (const p of players) {
        if (!p.profileId) continue;
        const profile = await loadProfile(ctx, p.profileId);
        profile.racesPlayed += 1;
        await saveProfile(ctx, p.profileId, profile);
      }
      ctx.invalidateQueries();
      return { room: await roomState(ctx, room.id) };
    },
  }),

  reportProgress: defineAction({
    description: "Reports a racer's live distance during a race; reaching the finish first wins the race.",
    request: z.object({
      code: roomCode,
      playerId: z.number().int(),
      token,
      distance: z.number().min(0).max(5000),
      lane: z.number().int().min(-1).max(1),
      coins: z.number().int().min(0).max(500),
    }),
    response: z.object({ room: roomShape }),
    async handler(ctx, args) {
      const { room, player } = await verifiedPlayer(ctx, args.code, args.playerId, args.token);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      if (room.status === "finished") return { room: await roomState(ctx, room.id) };
      if (room.status === "waiting") return { room: await roomState(ctx, room.id) };

      let status = room.status;
      if (status === "countdown" && room.startAt !== null && now >= room.startAt) {
        status = "racing";
        await db.update(schema.rooms).set({ status, updatedAt: now }).where(eq(schema.rooms.id, room.id));
      }

      const distance = Math.min(Math.max(player.distance, args.distance), room.raceLength);
      const reachedFinish = distance >= room.raceLength && status === "racing";
      await db
        .update(schema.roomPlayers)
        .set({
          distance,
          lane: args.lane,
          coins: Math.max(player.coins, args.coins),
          finished: reachedFinish ? 1 : player.finished,
          finishMs: reachedFinish && room.startAt ? now - room.startAt : player.finishMs,
          lastSeen: now,
        })
        .where(eq(schema.roomPlayers.id, player.id));

      if (reachedFinish && room.winnerPlayerId === null) {
        await db
          .update(schema.rooms)
          .set({ status: "finished", winnerPlayerId: player.id, updatedAt: now })
          .where(eq(schema.rooms.id, room.id));
        const players = await db
          .select()
          .from(schema.roomPlayers)
          .where(eq(schema.roomPlayers.roomId, room.id));
        for (const p of players) {
          const isWinner = p.id === player.id;
          const collected = isWinner ? Math.max(p.coins, args.coins) : p.coins;
          await awardCoins(ctx, p.profileId, collected + (isWinner ? WIN_BONUS : 0), isWinner);
        }
      } else {
        await db.update(schema.rooms).set({ updatedAt: now }).where(eq(schema.rooms.id, room.id));
      }
      ctx.invalidateQueries();
      return { room: await roomState(ctx, room.id) };
    },
  }),

  usePower: defineAction({
    description:
      "Fires a picked-up power during a race (rope pull, boost, shield, magnet, freeze, jump boots) and syncs the effect to both racers.",
    request: z.object({ code: roomCode, playerId: z.number().int(), token, power: powerId }),
    response: z.object({ room: roomShape }),
    async handler(ctx, args) {
      const { room, player } = await verifiedPlayer(ctx, args.code, args.playerId, args.token);
      if (room.status !== "racing" && room.status !== "countdown") {
        throw new Error("Powers only work during the race.");
      }
      const db = ctx.db<typeof schema>();
      const players = await db
        .select()
        .from(schema.roomPlayers)
        .where(eq(schema.roomPlayers.roomId, room.id));
      const rival = players.find((p) => p.id !== player.id);
      if ((args.power === "rope" || args.power === "freeze") && !rival) {
        throw new Error("That power needs a rival in the room.");
      }
      if (args.power === "rope" && rival && player.distance >= rival.distance - 2) {
        throw new Error("Rope Pull only works when you're behind your rival!");
      }
      const now = Date.now();
      const seq = room.powerSeq + 1;
      const effect = {
        seq,
        type: args.power,
        fromPlayerId: player.id,
        expiresAt: now + (POWER_DURATIONS[args.power] ?? 3000),
      };
      await db
        .update(schema.rooms)
        .set({ powerEffect: JSON.stringify(effect), powerSeq: seq, updatedAt: now })
        .where(eq(schema.rooms.id, room.id));
      ctx.invalidateQueries();
      return { room: await roomState(ctx, room.id) };
    },
  }),

  rematch: defineAction({
    description: "Host resets a finished room back to the lobby with a fresh obstacle track for a rematch.",
    request: z.object({ code: roomCode, playerId: z.number().int(), token }),
    response: z.object({ room: roomShape }),
    async handler(ctx, args) {
      const { room, player } = await verifiedPlayer(ctx, args.code, args.playerId, args.token);
      if (player.isHost !== 1) throw new Error("Only the host can set up a rematch.");
      if (room.status !== "finished") throw new Error("Finish this race before a rematch.");
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      await db
        .update(schema.roomPlayers)
        .set({ distance: 0, lane: 0, coins: 0, finished: 0, finishMs: null, lastSeen: now })
        .where(eq(schema.roomPlayers.roomId, room.id));
      await db
        .update(schema.rooms)
        .set({
          status: "waiting",
          seed: Math.floor(Math.random() * 2_000_000_000),
          startAt: null,
          winnerPlayerId: null,
          powerEffect: null,
          updatedAt: now,
        })
        .where(eq(schema.rooms.id, room.id));
      ctx.invalidateQueries();
      return { room: await roomState(ctx, room.id) };
    },
  }),

  leaveRoom: defineAction({
    description: "Leaves a race room; if a race was running, the remaining racer wins.",
    request: z.object({ code: roomCode, playerId: z.number().int(), token }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const { room, player } = await verifiedPlayer(ctx, args.code, args.playerId, args.token);
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      await db.delete(schema.roomPlayers).where(eq(schema.roomPlayers.id, player.id));
      const remaining = await db
        .select()
        .from(schema.roomPlayers)
        .where(eq(schema.roomPlayers.roomId, room.id));
      if (remaining.length === 0) {
        await db.delete(schema.rooms).where(eq(schema.rooms.id, room.id));
      } else {
        const other = remaining[0];
        if (other && player.isHost === 1) {
          await db
            .update(schema.roomPlayers)
            .set({ isHost: 1 })
            .where(eq(schema.roomPlayers.id, other.id));
        }
        if (other && (room.status === "racing" || room.status === "countdown") && room.winnerPlayerId === null) {
          await db
            .update(schema.rooms)
            .set({ status: "finished", winnerPlayerId: other.id, updatedAt: now })
            .where(eq(schema.rooms.id, room.id));
          await awardCoins(ctx, other.profileId, other.coins + WIN_BONUS, true);
        } else {
          await db.update(schema.rooms).set({ updatedAt: now }).where(eq(schema.rooms.id, room.id));
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
