// Standalone API layer for the Cloudflare deployment.
//
// - Profile, coins, skins, best distance and race record live in the
//   browser's localStorage, so Single Player works on plain static hosting.
// - Multiplayer rooms are handled by the Cloudflare Worker in
//   worker/index.mjs (one Durable Object per room), called at /api/game.
//   Static hosting alone cannot sync two players — that Worker is the
//   realtime backend.
//
// The exported `api` object has exactly the same interface as the Muse
// version, so App.tsx needs no changes beyond dropping one Muse-only
// input-limits macro (already done in this package).

export interface Profile {
  name: string;
  coins: number;
  ownedSkins: string[];
  selectedSkin: string;
  bestDistance: number;
  racesPlayed: number;
  racesWon: number;
}

export interface RoomPlayer {
  id: number;
  name: string;
  skin: string;
  isHost: boolean;
  distance: number;
  lane: number;
  coins: number;
  finished: boolean;
  finishMs: number | null;
  lastSeen: number;
}

export type PowerId = "rope" | "boost" | "shield" | "magnet" | "freeze" | "jump";

export interface Room {
  code: string;
  status: "waiting" | "countdown" | "racing" | "finished";
  seed: number;
  raceLength: number;
  startAt: number | null;
  winnerPlayerId: number | null;
  powerEffect: { seq: number; type: PowerId; fromPlayerId: number; expiresAt: number } | null;
  serverNow: number;
  players: RoomPlayer[];
}

const SKIN_PRICES: Record<string, number> = {
  teal: 0,
  sunset: 60,
  neon: 150,
  mint: 250,
  royal: 400,
  gold: 700,
};
const WIN_BONUS = 50;
const PROFILE_KEY = "td-profile-v1";

function defaultProfile(): Profile {
  return {
    name: "Runner",
    coins: 75,
    ownedSkins: ["teal"],
    selectedSkin: "teal",
    bestDistance: 0,
    racesPlayed: 0,
    racesWon: 0,
  };
}

function loadProfile(): Profile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return defaultProfile();
    const parsed = JSON.parse(raw) as Partial<Profile>;
    const p = { ...defaultProfile(), ...parsed };
    if (!p.ownedSkins.includes("teal")) p.ownedSkins.unshift("teal");
    if (!p.ownedSkins.includes(p.selectedSkin)) p.selectedSkin = "teal";
    return p;
  } catch {
    return defaultProfile();
  }
}

function saveProfile(p: Profile): Profile {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {
    /* storage optional */
  }
  return p;
}

/**
 * Race coin awards are applied locally (the profile is in this browser):
 * the first time we see a finished race we were part of, bank our coins
 * (+ win bonus) exactly once. Same for the races-played counter.
 */
function syncLocalRace(room: Room): void {
  try {
    const raw = localStorage.getItem("td-room-session");
    if (!raw || !room.startAt) return;
    const session = JSON.parse(raw) as { code: string; playerId: number };
    if (session.code !== room.code) return;
    const me = room.players.find((p) => p.id === session.playerId);
    if (!me) return;

    const playedKey = `td-played-${room.code}-${room.startAt}`;
    if ((room.status === "countdown" || room.status === "racing" || room.status === "finished") && !localStorage.getItem(playedKey)) {
      localStorage.setItem(playedKey, "1");
      const p = loadProfile();
      p.racesPlayed += 1;
      saveProfile(p);
    }

    const awardKey = `td-award-${room.code}-${room.startAt}`;
    if (room.status === "finished" && room.winnerPlayerId !== null && !localStorage.getItem(awardKey)) {
      localStorage.setItem(awardKey, "1");
      const won = room.winnerPlayerId === me.id;
      const p = loadProfile();
      p.coins += Math.max(0, me.coins) + (won ? WIN_BONUS : 0);
      if (won) p.racesWon += 1;
      saveProfile(p);
    }
  } catch {
    /* best effort */
  }
}

async function callFunction<T>(action: string, args: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api/game", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, args }),
    });
  } catch {
    throw new Error("Couldn't reach the multiplayer server. Check your connection and try again.");
  }
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) {
    throw new Error(data?.error ?? "The multiplayer server had a problem. Try again.");
  }
  return data as T;
}

async function roomCall<T extends { room: Room }>(action: string, args: Record<string, unknown>): Promise<T> {
  const result = await callFunction<T>(action, args);
  syncLocalRace(result.room);
  return result;
}

export const api = {
  async getProfile(_args: { guestId: string }): Promise<{ profile: Profile }> {
    return { profile: loadProfile() };
  },

  async updateProfile(args: { guestId: string; name?: string; selectedSkin?: string }): Promise<{ profile: Profile }> {
    const p = loadProfile();
    if (args.name) p.name = args.name.slice(0, 16);
    if (args.selectedSkin) {
      if (!p.ownedSkins.includes(args.selectedSkin)) throw new Error("You don't own that skin yet.");
      p.selectedSkin = args.selectedSkin;
    }
    return { profile: saveProfile(p) };
  },

  async buySkin(args: { guestId: string; skinId: string }): Promise<{ profile: Profile }> {
    const price = SKIN_PRICES[args.skinId];
    if (price === undefined) throw new Error("That skin doesn't exist.");
    const p = loadProfile();
    if (p.ownedSkins.includes(args.skinId)) {
      p.selectedSkin = args.skinId;
    } else {
      if (p.coins < price) throw new Error(`You need ${price} coins for that skin. Keep running!`);
      p.coins -= price;
      p.ownedSkins.push(args.skinId);
      p.selectedSkin = args.skinId;
    }
    return { profile: saveProfile(p) };
  },

  async recordSingleRun(args: {
    guestId: string;
    distance: number;
    coins: number;
  }): Promise<{ profile: Profile; newBest: boolean }> {
    const p = loadProfile();
    const banked = Math.min(args.coins, Math.floor(args.distance / 4) + 60);
    p.coins += banked;
    const newBest = Math.floor(args.distance) > p.bestDistance;
    if (newBest) p.bestDistance = Math.floor(args.distance);
    return { profile: saveProfile(p), newBest };
  },

  createRoom: (args: { guestId: string; name: string; skin: string }) =>
    roomCall<{ room: Room; playerId: number; token: string }>("createRoom", args),

  joinRoom: (args: { guestId: string; code: string; name: string; skin: string }) =>
    roomCall<{ room: Room; playerId: number; token: string }>("joinRoom", args),

  getRoom: (args: { code: string; playerId: number; token: string }) =>
    roomCall<{ room: Room }>("getRoom", args),

  startRace: (args: { code: string; playerId: number; token: string }) =>
    roomCall<{ room: Room }>("startRace", args),

  reportProgress: (args: { code: string; playerId: number; token: string; distance: number; lane: number; coins: number }) =>
    roomCall<{ room: Room }>("reportProgress", args),

  usePower: (args: { code: string; playerId: number; token: string; power: PowerId }) =>
    roomCall<{ room: Room }>("usePower", args),

  rematch: (args: { code: string; playerId: number; token: string }) =>
    roomCall<{ room: Room }>("rematch", args),

  leaveRoom: (args: { code: string; playerId: number; token: string }) =>
    callFunction<{ ok: true }>("leaveRoom", args),
};
