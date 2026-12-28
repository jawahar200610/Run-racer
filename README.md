# Track Dash Multiplayer — Cloudflare Edition

A 3D endless runner (Subway Surfers style) with two modes:

- **Single Player** — endless run under black storm clouds with purple
  lightning: switch tracks, jump bobbing barriers, slide under spinning
  signs and dropping laser gates, dodge trains, swinging hammers and
  lane-crossing carts, collect coins, beat your best distance.
- **Multiplayer Race** — Create Room generates a random 6-character code.
  A second player joins with that code, the host starts a synced countdown,
  and both race the same obstacle track to the finish arch at 900 m.
  First to finish wins +50 coins. Hitting an obstacle makes you stumble
  (you lose speed instead of dying), so races stay close.

**Powers** — glowing orbs on the track (one held at a time, 4s recharge
after use). Fire with the POWER button or the **E** key:

- **Rope Pull** — trailing player only: a rope shoots to the leader,
  drags them back (slowed) while you surge forward.
- **Speed Boost** — +45% speed for ~3s.
- **Shield** — ignore the next obstacle hit.
- **Coin Magnet** — pull in nearby coins from every lane for 6s.
- **Freeze** — ice your rival, slowing them hard for ~2s.
- **Jump Boots** — leap much higher for 8s.

In multiplayer the effect is synced through the room state, so both
racers see the rope, freeze, shield bubble and speed trails.

Players have a profile (name, coins, best distance, race record) and a shop
with 6 skins bought with in-game coins.

## Deploy on Cloudflare (about 5 minutes)

You need a free Cloudflare account and Node.js 18+ on your computer.
**Nothing is deployed until you run these steps with your own account.**

```bash
# 1. Unzip this package and enter the folder
cd track-dash-multiplayer

# 2. Install dependencies
npm install

# 3. Log in to YOUR Cloudflare account (opens a browser)
npx wrangler login

# 4. Build the game and deploy it
npm run deploy
```

Wrangler prints your live URL, something like:

```
https://track-dash-multiplayer.<your-subdomain>.workers.dev
```

Open it, tap **Multiplayer Race → Create Room**, and send the room code to
a friend — they open the same URL, tap **Join Room**, type the code, and
you race. To use your own domain, add it in the Cloudflare dashboard under
Workers & Pages → track-dash-multiplayer → Settings → Domains & Routes.

Prefer deploying from GitHub? Push this folder to a repo, then in the
Cloudflare dashboard go to Workers & Pages → Create → Workers → connect the
repo, with build command `npm run build` and deploy command
`npx wrangler deploy`. The included `wrangler.jsonc` carries the rest of
the configuration.

## What runs where (important)

| Part | Where it runs | Notes |
| --- | --- | --- |
| Game screens + 3D engine | Static files (`dist/`) served by the Worker | React + Three.js, built by Vite |
| Single Player | Entirely in the browser | Works even with no backend |
| Profile, coins, skins, best distance | Browser `localStorage` | Per browser/device; clearing site data resets them |
| Multiplayer rooms + race sync | Cloudflare Worker + **Durable Objects** (`worker/index.mjs`) | One Durable Object per room code |

Plain static hosting (just uploading the built files somewhere) can only do
Single Player — two browsers cannot sync a race by themselves. That is why
this package includes the Worker: each room code maps to one Durable
Object, which is single-threaded, so both racers always see the same room
state and the first finisher wins cleanly. Rooms delete themselves after
6 idle hours. SQLite-backed Durable Objects run on the Workers **Free**
plan, so a friends-and-family game costs nothing; heavy traffic would be
billed per request under Cloudflare's normal Workers pricing.

Race coin awards are banked by each player's own browser when it sees the
finished room (see `syncLocalRace` in `src/api.ts`), because profiles live
in localStorage rather than a central database. If you later want accounts
that follow a player across devices, move the profile into the Worker
(e.g. a Durable Object or D1 table keyed by a login) — the room code in
`worker/index.mjs` shows the pattern.

## Run it locally

```bash
npm install
npm run dev             # frontend only (Single Player; rooms need the Worker)
npm run dev:cloudflare  # builds, then wrangler dev: game + /api/game + Durable Objects locally
```

## File map

- `src/App.tsx` — every screen (menu, shop, create/join room, lobby, HUD,
  results, source-code viewer) and all game flow logic.
- `src/game.ts` — the Three.js engine: track, trains, runner + rival
  animation, seeded obstacle/coin spawning, collisions, camera, sound.
  Both racers get the same random `seed`, so the track is identical.
- `src/skins.ts` — the 6 runner skins and their coin prices.
- `src/api.ts` — the API layer: profile in localStorage, room calls to
  `/api/game`. Same interface as the original Muse version; `App.tsx`
  differs only by dropping one Muse-only input-limits macro.
- `src/zip.ts` — tiny ZIP writer behind the in-game source download.
- `src/sourceBundle.ts` — stub in this package (in the Muse version it
  embeds the downloadable source snapshot).
- `worker/index.mjs` — the Cloudflare Worker: serves the game, handles
  `POST /api/game` (create/join/start/report/rematch/leave) and
  `GET /api/health`, and defines `RoomDurableObject`.
- `wrangler.jsonc` — Worker name, static-assets config, Durable Object
  binding + migration.
- `muse-server/` — the original Muse backend (server actions + database
  schema + migrations), included for reference. Not used on Cloudflare;
  the Worker replaces it.

## Changing the game

- Race length: `RACE_LENGTH` in `worker/index.mjs` (and it is sent to the
  client, so the HUD follows automatically).
- Skin prices: `src/skins.ts` (display) and `SKIN_PRICES` in `src/api.ts`
  (charging) — keep them in sync.
- Speed, obstacles, coins: `src/game.ts`.
- After any change: `npm run deploy` again.

(Netlify note: the static build in `dist/` can be hosted anywhere, but
multiplayer needs this Worker's Durable Objects, so Cloudflare is the
supported target for the full game.)
