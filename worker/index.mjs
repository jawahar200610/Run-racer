// Track Dash Multiplayer — Cloudflare Worker backend + static hosting.
//
// One Worker does everything:
//   - serves the built game (static assets in ./dist, see wrangler.jsonc)
//   - POST /api/game  -> multiplayer room actions
//
// Multiplayer sync: each room code maps to one Durable Object
// (RoomDurableObject). A Durable Object is single-threaded, so the two
// racers' progress reports can never overwrite each other, and both
// players always read the same room state — exactly what a race needs.
// Static hosting alone cannot do this; this Worker is the realtime part.
//
// Profiles/coins/skins are NOT here — they live in each player's browser
// (localStorage, see src/api.ts), including race coin awards, which the
// client banks locally when it sees the finished room. Single Player
// therefore works even if this API is unreachable.

const RACE_LENGTH = 900;
const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const SKINS = new Set(["teal", "sunset", "neon", "mint", "royal", "gold"]);
const POWERS = new Set(["rope", "boost", "shield", "magnet", "freeze", "jump"]);
const POWER_DURATIONS = { rope: 2800, boost: 3200, shield: 9000, magnet: 6000, freeze: 2200, jump: 8000 };
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fail(message, status = 400) {
  return json({ error: message }, status);
}

function randomCode() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

function randomToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashToken(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function cleanName(name) {
  return String(name ?? "Runner").trim().slice(0, 16) || "Runner";
}

function cleanSkin(skin) {
  return SKINS.has(skin) ? skin : "teal";
}

function publicRoom(state) {
  const { room, players } = state;
  return {
    code: room.code,
    status: room.status,
    seed: room.seed,
    raceLength: room.raceLength,
    startAt: room.startAt,
    winnerPlayerId: room.winnerPlayerId,
    powerEffect: room.powerEffect ?? null,
    serverNow: Date.now(),
    players: players.map((p) => ({
      id: p.id,
      name: p.name,
      skin: p.skin,
      isHost: p.isHost,
      distance: p.distance,
      lane: p.lane,
      coins: p.coins,
      finished: p.finished,
      finishMs: p.finishMs,
      lastSeen: p.lastSeen,
    })),
  };
}

export class RoomDurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async load() {
    return (await this.ctx.storage.get("state")) ?? null;
  }

  async save(state) {
    state.room.updatedAt = Date.now();
    await this.ctx.storage.put("state", state);
    // Recycle the room code after 6 idle hours.
    await this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS);
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }

  async verified(state, playerId, token) {
    const player = state.players.find((p) => p.id === playerId);
    if (!player || player.tokenHash !== (await hashToken(String(token ?? "")))) {
      throw new Error("You are not in this room anymore. Join again with the code.");
    }
    return player;
  }

  async fetch(request) {
    const { action, args, code } = await request.json();
    try {
      const result = await this.handle(action, args ?? {}, code);
      return json(result);
    } catch (err) {
      if (err && err.conflict) return json({ error: err.message, conflict: true }, 409);
      return fail(err instanceof Error ? err.message : "Something went wrong. Try again.");
    }
  }

  async handle(action, args, code) {
    const now = Date.now();
    let state = await this.load();

    if (action === "createRoom") {
      if (state) {
        const err = new Error("Code already in use.");
        err.conflict = true;
        throw err;
      }
      const token = randomToken();
      const player = {
        id: Math.floor(Math.random() * 900_000_000) + 100_000_000,
        tokenHash: await hashToken(token),
        name: cleanName(args.name),
        skin: cleanSkin(args.skin),
        isHost: true,
        distance: 0,
        lane: -1,
        coins: 0,
        finished: false,
        finishMs: null,
        lastSeen: now,
        createdAt: now,
      };
      state = {
        room: {
          code,
          status: "waiting",
          seed: Math.floor(Math.random() * 2_000_000_000),
          raceLength: RACE_LENGTH,
          winnerPlayerId: null,
          startAt: null,
          powerEffect: null,
          powerSeq: 0,
          createdAt: now,
          updatedAt: now,
        },
        players: [player],
      };
      await this.save(state);
      return { room: publicRoom(state), playerId: player.id, token };
    }

    if (!state) {
      throw new Error(
        action === "joinRoom"
          ? `No room found with code ${code}. Check the code and try again.`
          : "That room no longer exists. Create or join a new one.",
      );
    }
    const { room, players } = state;

    switch (action) {
      case "joinRoom": {
        if (room.status !== "waiting") throw new Error("That race has already started. Ask for a new room code.");
        if (players.length >= 2) throw new Error("That room is already full — two racers are in.");
        const token = randomToken();
        const player = {
          id: Math.floor(Math.random() * 900_000_000) + 100_000_000,
          tokenHash: await hashToken(token),
          name: cleanName(args.name),
          skin: cleanSkin(args.skin),
          isHost: players.length === 0,
          distance: 0,
          lane: players.length === 0 ? -1 : 1,
          coins: 0,
          finished: false,
          finishMs: null,
          lastSeen: now,
          createdAt: now,
        };
        players.push(player);
        await this.save(state);
        return { room: publicRoom(state), playerId: player.id, token };
      }

      case "getRoom": {
        const player = await this.verified(state, args.playerId, args.token);
        if (now - player.lastSeen > 4000) {
          player.lastSeen = now;
          await this.save(state);
        }
        return { room: publicRoom(state) };
      }

      case "startRace": {
        const player = await this.verified(state, args.playerId, args.token);
        if (!player.isHost) throw new Error("Only the room host can start the race.");
        if (room.status !== "waiting") throw new Error("The race is already underway.");
        if (players.length < 2) throw new Error("Wait for the second racer to join with your code first.");
        for (const p of players) {
          p.distance = 0;
          p.lane = p.isHost ? -1 : 1;
          p.coins = 0;
          p.finished = false;
          p.finishMs = null;
          p.lastSeen = now;
        }
        room.status = "countdown";
        room.startAt = now + 3600;
        room.winnerPlayerId = null;
        room.powerEffect = null;
        await this.save(state);
        return { room: publicRoom(state) };
      }

      case "reportProgress": {
        const player = await this.verified(state, args.playerId, args.token);
        if (room.status === "finished" || room.status === "waiting") {
          return { room: publicRoom(state) };
        }
        if (room.status === "countdown" && room.startAt !== null && now >= room.startAt) {
          room.status = "racing";
        }
        const reported = Math.min(Math.max(Number(args.distance) || 0, 0), room.raceLength);
        player.distance = Math.min(Math.max(player.distance, reported), room.raceLength);
        if ([-1, 0, 1].includes(args.lane)) player.lane = args.lane;
        player.coins = Math.max(player.coins, Math.min(Math.max(Number(args.coins) || 0, 0), 500));
        player.lastSeen = now;
        const reachedFinish = player.distance >= room.raceLength && room.status === "racing";
        if (reachedFinish && !player.finished) {
          player.finished = true;
          player.finishMs = room.startAt ? now - room.startAt : null;
        }
        // Single-threaded Durable Object: first finisher wins, no races.
        if (reachedFinish && room.winnerPlayerId === null) {
          room.status = "finished";
          room.winnerPlayerId = player.id;
        }
        await this.save(state);
        return { room: publicRoom(state) };
      }

      case "usePower": {
        const player = await this.verified(state, args.playerId, args.token);
        if (room.status !== "racing" && room.status !== "countdown") {
          throw new Error("Powers only work during the race.");
        }
        if (!POWERS.has(args.power)) throw new Error("Unknown power.");
        const rival = players.find((p) => p.id !== player.id);
        if ((args.power === "rope" || args.power === "freeze") && !rival) {
          throw new Error("That power needs a rival in the room.");
        }
        if (args.power === "rope" && rival && player.distance >= rival.distance - 2) {
          throw new Error("Rope Pull only works when you're behind your rival!");
        }
        room.powerSeq = (room.powerSeq ?? 0) + 1;
        room.powerEffect = {
          seq: room.powerSeq,
          type: args.power,
          fromPlayerId: player.id,
          expiresAt: now + (POWER_DURATIONS[args.power] ?? 3000),
        };
        await this.save(state);
        return { room: publicRoom(state) };
      }

      case "rematch": {
        const player = await this.verified(state, args.playerId, args.token);
        if (!player.isHost) throw new Error("Only the host can set up a rematch.");
        if (room.status !== "finished") throw new Error("Finish this race before a rematch.");
        for (const p of players) {
          p.distance = 0;
          p.lane = p.isHost ? -1 : 1;
          p.coins = 0;
          p.finished = false;
          p.finishMs = null;
          p.lastSeen = now;
        }
        room.status = "waiting";
        room.seed = Math.floor(Math.random() * 2_000_000_000);
        room.startAt = null;
        room.winnerPlayerId = null;
        room.powerEffect = null;
        await this.save(state);
        return { room: publicRoom(state) };
      }

      case "leaveRoom": {
        const player = await this.verified(state, args.playerId, args.token);
        state.players = players.filter((p) => p.id !== player.id);
        if (state.players.length === 0) {
          await this.ctx.storage.deleteAll();
          return { ok: true };
        }
        const other = state.players[0];
        if (player.isHost) other.isHost = true;
        if ((room.status === "racing" || room.status === "countdown") && room.winnerPlayerId === null) {
          room.status = "finished";
          room.winnerPlayerId = other.id;
        }
        await this.save(state);
        return { ok: true };
      }

      default:
        throw new Error("Unknown action.");
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({ ok: true, game: "track-dash-multiplayer" });
    }

    if (url.pathname === "/api/game") {
      if (request.method !== "POST") return fail("Use POST.", 405);
      let body;
      try {
        body = await request.json();
      } catch {
        return fail("Invalid request body.");
      }
      const { action, args } = body ?? {};

      if (action === "createRoom") {
        // Generate a code, let that room's Durable Object claim it;
        // retry with a fresh code on the rare collision.
        for (let attempt = 0; attempt < 8; attempt++) {
          const code = randomCode();
          const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
          const res = await stub.fetch("https://room.internal/", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action, args: args ?? {}, code }),
          });
          if (res.status !== 409) return res;
        }
        return fail("Couldn't create a room right now. Try again.");
      }

      const code = String(args?.code ?? "").trim().toUpperCase();
      if (!/^[A-Z0-9]{4,8}$/.test(code)) {
        return fail("Type the 6-character code your friend shared.");
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      return stub.fetch("https://room.internal/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, args: args ?? {}, code }),
      });
    }

    // Everything else: the game itself (static assets from ./dist).
    return env.ASSETS.fetch(request);
  },
};
