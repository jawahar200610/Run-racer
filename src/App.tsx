import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Code,
  Coins,
  Copy,
  Crown,
  Download,
  Flag,
  Home,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Shirt,
  Trophy,
  User,
  Users,
  LogOut,
  Zap,
  Lasso,
  Rocket,
  Shield,
  Magnet,
  Snowflake,
  ChevronsUp,
} from "lucide-react";
import { api, type Profile, type Room } from "./api";
import { TrackDashEngine, sfx, unlockAudio, POWER_DEFS, type MoveDir, type PowerId } from "./game";
import { SKINS, skinById } from "./skins";
import { SOURCE_FILES } from "./sourceBundle";
import { downloadBlob, makeZip } from "./zip";


const POWER_ICONS: Record<PowerId, typeof Zap> = {
  rope: Lasso,
  boost: Rocket,
  shield: Shield,
  magnet: Magnet,
  freeze: Snowflake,
  jump: ChevronsUp,
};
type Screen = "menu" | "shop" | "multi" | "lobby" | "game" | "source";

interface Session {
  code: string;
  playerId: number;
  token: string;
}

function loadGuestId(): string {
  try {
    let id = localStorage.getItem("td-guest-id");
    if (!id) {
      id = `g-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
      localStorage.setItem("td-guest-id", id);
    }
    return id;
  } catch {
    return "g-anonymous-runner";
  }
}

function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem("td-room-session");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    if (parsed.code && parsed.playerId && parsed.token) return parsed;
    return null;
  } catch {
    return null;
  }
}

export function App() {
  const queryClient = useQueryClient();
  const guestId = useMemo(loadGuestId, []);
  const stageRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<TrackDashEngine | null>(null);

  const [screen, setScreen] = useState<Screen>("menu");
  const [session, setSession] = useState<Session | null>(loadSession);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [banner, setBanner] = useState("");
  const [copied, setCopied] = useState(false);
  const [countdown, setCountdown] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [hud, setHud] = useState<{ dist: number; coins: number; held: PowerId | null; cooldown: number; active: string[] }>({ dist: 0, coins: 0, held: null, cooldown: 0, active: [] });
  const [powerMsg, setPowerMsg] = useState("");
  const [stumbleFlash, setStumbleFlash] = useState(false);
  const [singleResult, setSingleResult] = useState<{ dist: number; coins: number; newBest: boolean } | null>(null);
  const [raceMode, setRaceMode] = useState(false);
  const [sourcePath, setSourcePath] = useState<string | null>(null);
  const [sourceCopied, setSourceCopied] = useState(false);
  const [sourceMsg, setSourceMsg] = useState("");

  const raceStartedForRef = useRef<number | null>(null);
  const resultSoundForRef = useRef<string | null>(null);
  const singleRecordedRef = useRef(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const powerMsgTimerRef = useRef<number | null>(null);
  const appliedPowerSeqRef = useRef(0);

  const profileQuery = useQuery({
    queryKey: ["profile", guestId],
    queryFn: () => api.getProfile({ guestId }),
  });
  const profile: Profile | undefined = profileQuery.data?.profile;

  useEffect(() => {
    if (profile && !name) setName(profile.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile?.name]);

  const roomQuery = useQuery({
    queryKey: ["room", session?.code],
    queryFn: () => api.getRoom({ code: session!.code, playerId: session!.playerId, token: session!.token }),
    enabled: !!session,
    refetchInterval: (query) => {
      const status = query.state.data?.room.status;
      if (status === "racing" || status === "countdown") return 550;
      if (status === "waiting") return 1100;
      return false;
    },
    retry: 1,
  });
  const room: Room | undefined = roomQuery.data?.room;
  const me = room?.players.find((p) => p.id === session?.playerId);
  const rival = room?.players.find((p) => p.id !== session?.playerId);

  /* ---------- engine lifecycle ---------- */
  useEffect(() => {
    if (!stageRef.current || engineRef.current) return;
    const engine = new TrackDashEngine(stageRef.current, skinById("teal"), {
      onCoin: (total) => setHud((h) => ({ ...h, coins: total })),
      onCrash: () => {
        window.setTimeout(() => {
          const e = engineRef.current;
          if (!e || singleRecordedRef.current) return;
          singleRecordedRef.current = true;
          const dist = Math.floor(e.distance);
          const coins = e.coins;
          void api
            .recordSingleRun({ guestId, distance: dist, coins })
            .then((res) => {
              queryClient.setQueryData(["profile", guestId], { profile: res.profile });
              setSingleResult({ dist, coins, newBest: res.newBest });
            })
            .catch(() => setSingleResult({ dist, coins, newBest: false }));
        }, 950);
      },
      onPowerPickup: (power) => {
        showPowerMsg(`Picked up ${POWER_DEFS[power].label}! Tap POWER or press E — ${POWER_DEFS[power].description}`);
      },
      onShieldBreak: () => showPowerMsg("Shield saved you!"),
      onStumble: () => {
        setStumbleFlash(true);
        window.setTimeout(() => setStumbleFlash(false), 700);
      },
      onFinish: () => {
        const s = loadSession();
        const e = engineRef.current;
        if (s && e) {
          void api
            .reportProgress({ code: s.code, playerId: s.playerId, token: s.token, distance: e.raceLength, lane: e.lane, coins: e.coins })
            .then((res) => queryClient.setQueryData(["room", s.code], res))
            .catch(() => undefined);
        }
      },
    });
    engine.toMenu();
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (profile) engineRef.current?.setSkin(skinById(profile.selectedSkin));
  }, [profile?.selectedSkin]); // eslint-disable-line react-hooks/exhaustive-deps

  /* HUD ticker */
  useEffect(() => {
    if (screen !== "game") return;
    const id = window.setInterval(() => {
      const e = engineRef.current;
      if (e) {
        const ph = e.getPowerHud();
        setHud({ dist: Math.floor(e.distance), coins: e.coins, held: ph.held, cooldown: ph.cooldown, active: ph.active });
      }
    }, 110);
    return () => window.clearInterval(id);
  }, [screen]);

  /* ---------- helpers ---------- */
  const saveSession = useCallback((s: Session | null) => {
    setSession(s);
    try {
      if (s) localStorage.setItem("td-room-session", JSON.stringify(s));
      else localStorage.removeItem("td-room-session");
    } catch {
      /* storage optional */
    }
  }, []);

  const showPowerMsg = useCallback((msg: string) => {
    setPowerMsg(msg);
    if (powerMsgTimerRef.current) window.clearTimeout(powerMsgTimerRef.current);
    powerMsgTimerRef.current = window.setTimeout(() => setPowerMsg(""), 2600);
  }, []);

  const goMenu = useCallback(() => {
    engineRef.current?.toMenu();
    setScreen("menu");
    setSingleResult(null);
    setPaused(false);
    setCountdown(null);
    setRaceMode(false);
    setErrorMsg("");
    setBanner("");
  }, []);

  const runCountdown = useCallback((msUntilGo: number, onGo: () => void) => {
    const steps: { at: number; label: string }[] = [
      { at: msUntilGo - 3000, label: "3" },
      { at: msUntilGo - 2000, label: "2" },
      { at: msUntilGo - 1000, label: "1" },
      { at: msUntilGo, label: "GO!" },
    ];
    const timers: number[] = [];
    for (const step of steps) {
      timers.push(
        window.setTimeout(
          () => {
            setCountdown(step.label);
            if (step.label === "GO!") {
              sfx.go();
              onGo();
              timers.push(window.setTimeout(() => setCountdown(null), 650));
            } else {
              sfx.beep();
            }
          },
          Math.max(0, step.at),
        ),
      );
    }
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);

  /* ---------- single player ---------- */
  const startSingle = useCallback(() => {
    unlockAudio();
    sfx.click();
    const e = engineRef.current;
    if (!e) return;
    setRaceMode(false);
    setSingleResult(null);
    singleRecordedRef.current = false;
    setHud({ dist: 0, coins: 0, held: null, cooldown: 0, active: [] });
    e.setRivalVisible(false);
    e.prepare("endless", Math.floor(Math.random() * 2_000_000_000), 0, 0);
    setScreen("game");
    runCountdown(1500, () => e.go());
  }, [runCountdown]);

  /* ---------- multiplayer mutations ---------- */
  const displayName = (name.trim() || profile?.name || "Runner").slice(0, 16);

  const createRoom = useMutation({
    mutationFn: () => api.createRoom({ guestId, name: displayName, skin: profile?.selectedSkin ?? "teal" }),
    onSuccess: (res) => {
      saveSession({ code: res.room.code, playerId: res.playerId, token: res.token });
      queryClient.setQueryData(["room", res.room.code], { room: res.room });
      setBanner(`Room created! Share code ${res.room.code} with your friend.`);
      setErrorMsg("");
      setScreen("lobby");
      sfx.win();
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : "Couldn't create the room."),
  });

  const joinRoom = useMutation({
    mutationFn: () =>
      api.joinRoom({ guestId, code: joinCode.trim().toUpperCase(), name: displayName, skin: profile?.selectedSkin ?? "teal" }),
    onSuccess: (res) => {
      saveSession({ code: res.room.code, playerId: res.playerId, token: res.token });
      queryClient.setQueryData(["room", res.room.code], { room: res.room });
      setBanner(`Joined room ${res.room.code} successfully! You're in.`);
      setErrorMsg("");
      setScreen("lobby");
      sfx.win();
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : "Couldn't join that room."),
  });

  const startRaceMut = useMutation({
    mutationFn: () => api.startRace({ code: session!.code, playerId: session!.playerId, token: session!.token }),
    onSuccess: (res) => queryClient.setQueryData(["room", session!.code], res),
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : "Couldn't start the race."),
  });

  const rematchMut = useMutation({
    mutationFn: () => api.rematch({ code: session!.code, playerId: session!.playerId, token: session!.token }),
    onSuccess: (res) => {
      queryClient.setQueryData(["room", session!.code], res);
      raceStartedForRef.current = null;
      resultSoundForRef.current = null;
      setBanner("Rematch set up! Same room, fresh track.");
      setScreen("lobby");
      engineRef.current?.toMenu();
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : "Couldn't set up a rematch."),
  });

  const leaveMut = useMutation({
    mutationFn: () => api.leaveRoom({ code: session!.code, playerId: session!.playerId, token: session!.token }),
    onSettled: () => {
      saveSession(null);
      raceStartedForRef.current = null;
      resultSoundForRef.current = null;
      goMenu();
    },
  });

  const buySkinMut = useMutation({
    mutationFn: (skinId: string) => api.buySkin({ guestId, skinId }),
    onSuccess: (res) => {
      queryClient.setQueryData(["profile", guestId], { profile: res.profile });
      setErrorMsg("");
      sfx.coin();
    },
    onError: (err) => setErrorMsg(err instanceof Error ? err.message : "Couldn't buy that skin."),
  });

  const saveNameMut = useMutation({
    mutationFn: (n: string) => api.updateProfile({ guestId, name: n }),
    onSuccess: (res) => queryClient.setQueryData(["profile", guestId], { profile: res.profile }),
    onError: () => undefined,
  });

  /* ---------- race sync effects ---------- */
  useEffect(() => {
    if (!room || !session || !me) return;
    if ((room.status === "countdown" || room.status === "racing") && room.startAt) {
      if (raceStartedForRef.current === room.startAt) return;
      raceStartedForRef.current = room.startAt;
      const e = engineRef.current;
      if (!e) return;
      setRaceMode(true);
      appliedPowerSeqRef.current = room.powerEffect?.seq ?? 0;
      setSingleResult(null);
      setHud({ dist: 0, coins: 0, held: null, cooldown: 0, active: [] });
      setBanner("");
      e.setRivalSkin(skinById(rival?.skin ?? "sunset"));
      e.prepare("race", room.seed, room.raceLength, me.isHost ? -1 : 1);
      e.setRivalVisible(true);
      e.setRivalState(0, rival?.lane ?? 1);
      setScreen("game");
      const msUntilGo = Math.max(0, room.startAt - room.serverNow);
      runCountdown(msUntilGo, () => e.go());
    }
    if (room.status === "waiting" && screen === "game" && raceStartedForRef.current !== null) {
      // host set up a rematch
      raceStartedForRef.current = null;
      resultSoundForRef.current = null;
      engineRef.current?.toMenu();
      setBanner("Rematch set up! Same room, fresh track.");
      setScreen("lobby");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.status, room?.startAt]);

  /* synced power effects: whoever fired it, both clients apply it once */
  useEffect(() => {
    const effect = room?.powerEffect;
    if (!effect || !session) return;
    if (effect.seq <= appliedPowerSeqRef.current) return;
    appliedPowerSeqRef.current = effect.seq;
    const e = engineRef.current;
    if (!e) return;
    const def = POWER_DEFS[effect.type];
    if (effect.fromPlayerId === session.playerId) {
      e.applySelfPower(effect.type);
      showPowerMsg(
        effect.type === "rope"
          ? "Rope away! Dragging your rival back!"
          : effect.type === "freeze"
            ? "Freeze! Your rival is iced!"
            : `${def.label} active!`,
      );
    } else {
      e.applyRivalPower(effect.type);
      showPowerMsg(
        effect.type === "rope"
          ? "Your rival roped you! You're being dragged back!"
          : effect.type === "freeze"
            ? "Your rival froze you!"
            : `Your rival used ${def.label}!`,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.powerEffect?.seq]);

  /* rival position feed */
  useEffect(() => {
    if (rival && raceMode) engineRef.current?.setRivalState(rival.distance, rival.lane);
  }, [rival?.distance, rival?.lane, raceMode]); // eslint-disable-line react-hooks/exhaustive-deps

  /* progress reporter */
  useEffect(() => {
    if (screen !== "game" || !raceMode || !session) return;
    const id = window.setInterval(() => {
      const e = engineRef.current;
      if (!e || e.state !== "running") return;
      void api
        .reportProgress({ code: session.code, playerId: session.playerId, token: session.token, distance: e.distance, lane: e.lane, coins: e.coins })
        .then((res) => queryClient.setQueryData(["room", session.code], res))
        .catch(() => undefined);
    }, 420);
    return () => window.clearInterval(id);
  }, [screen, raceMode, session, queryClient]);

  /* race finished */
  useEffect(() => {
    if (!room || room.status !== "finished" || !session) return;
    const key = `${room.code}-${room.startAt}-${room.winnerPlayerId}`;
    if (resultSoundForRef.current === key) return;
    resultSoundForRef.current = key;
    engineRef.current?.finishSlowDown();
    if (room.winnerPlayerId === session.playerId) sfx.win();
    else sfx.lose();
    void queryClient.invalidateQueries({ queryKey: ["profile", guestId] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.status, room?.winnerPlayerId]);

  /* stale session cleanup */
  useEffect(() => {
    if (session && roomQuery.isError && screen !== "game") {
      saveSession(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomQuery.isError]);

  /* ---------- controls ---------- */
  const move = useCallback((dir: MoveDir) => {
    unlockAudio();
    engineRef.current?.move(dir);
  }, []);

  const activatePower = useCallback(() => {
    unlockAudio();
    const e = engineRef.current;
    if (!e) return;
    const blocked = e.powerBlockReason();
    if (blocked) {
      showPowerMsg(blocked);
      return;
    }
    const power = e.heldPower;
    if (!power) return;
    if (raceMode && session) {
      // Server validates (e.g. rope only from behind) and syncs to both
      // racers; the effect applies locally when the room state returns.
      void api
        .usePower({ code: session.code, playerId: session.playerId, token: session.token, power })
        .then((res) => queryClient.setQueryData(["room", session.code], res))
        .catch((err) => showPowerMsg(err instanceof Error ? err.message : "Power failed — try again."));
    } else {
      e.applySelfPower(power);
      showPowerMsg(`${POWER_DEFS[power].label} active!`);
    }
  }, [raceMode, session, queryClient, showPowerMsg]);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const map: Record<string, MoveDir> = {
        ArrowLeft: "left",
        ArrowRight: "right",
        ArrowUp: "jump",
        ArrowDown: "slide",
        a: "left",
        d: "right",
        w: "jump",
        s: "slide",
        " ": "jump",
      };
      if ((ev.key === "e" || ev.key === "E" || ev.key === "f" || ev.key === "F") && screen === "game") {
        ev.preventDefault();
        activatePower();
        return;
      }
      const dir = map[ev.key] ?? map[ev.key.toLowerCase()];
      if (dir && screen === "game") {
        ev.preventDefault();
        move(dir);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, screen, activatePower]);

  const onTouchStart = (ev: React.TouchEvent) => {
    const t = ev.touches[0];
    if (t) touchStartRef.current = { x: t.clientX, y: t.clientY };
  };
  const onTouchEnd = (ev: React.TouchEvent) => {
    const start = touchStartRef.current;
    const t = ev.changedTouches[0];
    touchStartRef.current = null;
    if (!start || !t || screen !== "game") return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
    if (Math.abs(dx) > Math.abs(dy)) move(dx > 0 ? "right" : "left");
    else move(dy > 0 ? "slide" : "jump");
  };

  const copyCode = async () => {
    if (!session) return;
    try {
      await navigator.clipboard.writeText(session.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setBanner(`Your room code is ${session.code}`);
    }
  };

  /* ---------- source code ---------- */
  const selectedSource = SOURCE_FILES.find((f) => f.path === sourcePath) ?? null;
  const totalSourceKb = Math.round(SOURCE_FILES.reduce((sum, f) => sum + f.content.length, 0) / 1024);

  const downloadAllSource = () => {
    downloadBlob(
      makeZip(SOURCE_FILES.map((f) => ({ path: f.path, content: f.content }))),
      "track-dash-multiplayer-cloudflare.zip",
    );
    setSourceMsg("Downloading track-dash-multiplayer-cloudflare.zip — unzip it and follow README.md to deploy on Cloudflare.");
  };

  const downloadOneSource = (path: string, content: string) => {
    downloadBlob(new Blob([content], { type: "text/plain;charset=utf-8" }), path.split("/").pop() ?? path);
    setSourceMsg(`Downloading ${path}.`);
  };

  const copySource = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setSourceCopied(true);
      window.setTimeout(() => setSourceCopied(false), 1600);
    } catch {
      setSourceMsg("Copy didn't work here — use the Download button instead.");
    }
  };

  const togglePause = () => {
    const e = engineRef.current;
    if (!e) return;
    if (paused) {
      e.resume();
      setPaused(false);
    } else {
      e.pause();
      setPaused(true);
    }
  };

  /* ---------- derived race display ---------- */
  const raceFinished = raceMode && room?.status === "finished";
  const iWon = raceFinished && room?.winnerPlayerId === session?.playerId;
  const winnerName = room?.players.find((p) => p.id === room.winnerPlayerId)?.name ?? "Racer";
  const myCoinsEarned = me ? me.coins + (iWon ? 50 : 0) : 0;
  const gap = rival ? Math.round(hud.dist - rival.distance) : 0;
  const raceLen = room?.raceLength ?? 900;

  return (
    <div className="flex flex-col overflow-hidden bg-[#0b0618] text-white select-none" style={{ height: "100dvh" }}>
      <div className="relative flex-1 overflow-hidden">
        <div
          ref={stageRef}
          className="absolute inset-0"
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
          onPointerDown={unlockAudio}
          role="application"
          aria-label="Track Dash 3D running track"
        />

        {/* ------- HUD (in game) ------- */}
        {screen === "game" && (
          <>
            <div className="absolute top-0 left-0 right-0 pt-safe px-3 pointer-events-none">
              <div className="flex items-start justify-between gap-2 pt-2">
                <div className="bg-[#0b0618]/80 backdrop-blur rounded-2xl px-3.5 py-2 shadow-[0_4px_0_rgba(0,0,0,0.35)]">
                  <div className="text-[11px] font-bold tracking-widest text-violet-300">{raceMode ? "RACE" : "DISTANCE"}</div>
                  <div className="text-2xl font-black leading-none tabular-nums">
                    {hud.dist}
                    <span className="text-sm font-bold text-white/70"> m</span>
                    {raceMode && <span className="text-sm font-bold text-white/50"> / {raceLen} m</span>}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2 pointer-events-auto">
                  <div className="bg-[#0b0618]/80 backdrop-blur rounded-2xl px-3.5 py-2 flex items-center gap-1.5 shadow-[0_4px_0_rgba(0,0,0,0.35)]">
                    <Coins className="w-5 h-5 text-[#ffc531]" aria-hidden />
                    <span className="text-xl font-black tabular-nums">{hud.coins}</span>
                  </div>
                  {!raceMode && !singleResult && (
                    <button
                      type="button"
                      aria-label={paused ? "Resume game" : "Pause game"}
                      onClick={togglePause}
                      className="bg-[#0b0618]/80 backdrop-blur rounded-full w-11 h-11 grid place-items-center shadow-[0_4px_0_rgba(0,0,0,0.35)] active:translate-y-0.5"
                    >
                      {paused ? <Play className="w-5 h-5" /> : <Pause className="w-5 h-5" />}
                    </button>
                  )}
                </div>
              </div>

              {raceMode && me && rival && (
                <div className="mt-2 bg-[#0b0618]/80 backdrop-blur rounded-2xl px-3.5 py-2.5 shadow-[0_4px_0_rgba(0,0,0,0.35)]">
                  <RaceBar name={`${me.name} (you)`} dist={hud.dist} total={raceLen} color={skinById(me.skin).hoodie} />
                  <RaceBar name={rival.name} dist={Math.floor(rival.distance)} total={raceLen} color={skinById(rival.skin).hoodie} />
                  <div className="text-center text-[13px] font-extrabold mt-1">
                    {raceFinished ? (
                      <span className={iWon ? "text-[#3ddc97]" : "text-[#ff8a70]"}>
                        {iWon ? "You reached the finish first!" : `${winnerName} reached the finish first`}
                      </span>
                    ) : gap > 0 ? (
                      <span className="text-[#3ddc97]">Ahead by {gap} m — keep going!</span>
                    ) : gap < 0 ? (
                      <span className="text-[#ffc531]">Behind by {-gap} m — catch up!</span>
                    ) : (
                      <span className="text-white/85">Neck and neck!</span>
                    )}
                  </div>
                </div>
              )}
            </div>

            {stumbleFlash && (
              <div className="absolute inset-x-0 top-[38%] text-center pointer-events-none">
                <span className="inline-block bg-[#ff5a3c] text-white font-black text-xl px-4 py-1.5 rounded-full rotate-[-3deg] shadow-lg">
                  Ouch! Stumbled!
                </span>
              </div>
            )}

            {powerMsg && (
              <div className="absolute inset-x-0 top-[30%] px-6 text-center pointer-events-none">
                <span className="inline-block bg-[#7b2ff7] text-white font-black text-base sm:text-lg px-4 py-2 rounded-2xl shadow-[0_5px_0_rgba(0,0,0,0.45)] border-2 border-[#c99aff]">
                  {powerMsg}
                </span>
              </div>
            )}

            {hud.active.length > 0 && (
              <div className="absolute inset-x-0 top-[22%] flex flex-wrap justify-center gap-1.5 px-4 pointer-events-none">
                {hud.active.map((label) => (
                  <span key={label} className="bg-[#1b1035]/85 border border-[#7b2ff7] text-[#e6ccff] text-[12px] font-black px-2.5 py-1 rounded-full">
                    {label}
                  </span>
                ))}
              </div>
            )}

            {countdown && (
              <div className="absolute inset-0 grid place-items-center pointer-events-none">
                <span
                  key={countdown}
                  className={`font-black italic drop-shadow-[0_6px_0_rgba(10,22,40,0.55)] ${countdown === "GO!" ? "text-[#3ddc97] text-7xl" : "text-white text-8xl"}`}
                >
                  {countdown}
                </span>
              </div>
            )}

            {paused && !singleResult && (
              <div className="absolute inset-0 bg-[#0b0618]/60 backdrop-blur-[2px] grid place-items-center px-6">
                <div className="bg-[#1b1035] rounded-3xl p-6 w-full max-w-xs text-center shadow-[0_8px_0_rgba(0,0,0,0.4)]">
                  <h2 className="text-3xl font-black italic mb-4">Paused</h2>
                  <button type="button" onClick={togglePause} className="btn-primary w-full mb-2.5">
                    <Play className="w-5 h-5" /> Resume
                  </button>
                  <button type="button" onClick={goMenu} className="btn-ghost w-full">
                    <Home className="w-5 h-5" /> Back to menu
                  </button>
                </div>
              </div>
            )}

            {/* touch controls */}
            {!singleResult && !raceFinished && (
              <div className="absolute bottom-0 inset-x-0 pb-safe px-4 pointer-events-none">
                <div className="flex items-end justify-between pb-4">
                  <div className="flex gap-2.5 pointer-events-auto">
                    <ControlButton label="Move left" onPress={() => move("left")}>
                      <ArrowLeft className="w-7 h-7" />
                    </ControlButton>
                    <ControlButton label="Move right" onPress={() => move("right")}>
                      <ArrowRight className="w-7 h-7" />
                    </ControlButton>
                  </div>
                  <div className="flex flex-col items-center gap-1.5 pointer-events-auto">
                    {(() => {
                      const held = hud.held;
                      const Icon = held ? POWER_ICONS[held] : Zap;
                      const ready = !!held && hud.cooldown <= 0;
                      return (
                        <button
                          type="button"
                          aria-label={held ? `Use power: ${POWER_DEFS[held].label}` : "Power slot empty — grab a glowing power orb"}
                          onPointerDown={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            activatePower();
                          }}
                          className={`w-[74px] h-[74px] rounded-full grid place-items-center text-white border-4 shadow-[0_6px_0_rgba(0,0,0,0.45)] active:translate-y-1 active:shadow-none backdrop-blur ${
                            ready
                              ? "animate-pulse"
                              : "bg-[#1b1035]/70 border-white/20 opacity-80"
                          }`}
                          style={ready && held ? { background: POWER_DEFS[held].color, borderColor: "#ffffff" } : undefined}
                        >
                          <span className="flex flex-col items-center leading-none">
                            <Icon className="w-7 h-7" aria-hidden />
                            <span className="text-[10px] font-black tracking-wide mt-0.5">
                              {held ? POWER_DEFS[held].short : "POWER"}
                            </span>
                          </span>
                        </button>
                      );
                    })()}
                    <span className="text-[11px] font-bold text-white/85 bg-[#0b0618]/55 rounded-full px-2.5 py-0.5">
                      {hud.held
                        ? hud.cooldown > 0
                          ? `Recharging ${Math.ceil(hud.cooldown)}s`
                          : "Tap or press E"
                        : "Grab a power orb!"}
                    </span>
                  </div>
                  <div className="flex gap-2.5 pointer-events-auto">
                    <ControlButton label="Slide under" onPress={() => move("slide")}>
                      <ArrowDown className="w-7 h-7" />
                    </ControlButton>
                    <ControlButton label="Jump" onPress={() => move("jump")} accent>
                      <ArrowUp className="w-7 h-7" />
                    </ControlButton>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {/* ------- single player result ------- */}
        {screen === "game" && singleResult && (
          <Overlay>
            <div className="text-center">
              <div className="text-5xl mb-1" aria-hidden>💥</div>
              <h2 className="text-3xl font-black italic">Crash!</h2>
              {singleResult.newBest && (
                <div className="inline-block mt-2 bg-[#ffc531] text-[#1b1035] font-black text-sm px-3 py-1 rounded-full rotate-[-2deg]">
                  NEW BEST!
                </div>
              )}
              <div className="grid grid-cols-3 gap-2 my-5">
                <Stat label="Distance" value={`${singleResult.dist} m`} />
                <Stat label="Coins" value={`+${singleResult.coins}`} />
                <Stat label="Best" value={`${profile?.bestDistance ?? singleResult.dist} m`} />
              </div>
              <button type="button" onClick={startSingle} className="btn-primary w-full mb-2.5">
                <RotateCcw className="w-5 h-5" /> Run again
              </button>
              <button
                type="button"
                onClick={() => {
                  goMenu();
                  setScreen("multi");
                }}
                className="btn-coral w-full mb-2.5"
              >
                <Users className="w-5 h-5" /> Race a friend
              </button>
              <button type="button" onClick={goMenu} className="btn-ghost w-full">
                <Home className="w-5 h-5" /> Menu
              </button>
            </div>
          </Overlay>
        )}

        {/* ------- race result ------- */}
        {screen === "game" && raceFinished && room && me && (
          <Overlay>
            {iWon && <Confetti />}
            <div className="text-center relative">
              {iWon ? (
                <Trophy className="w-16 h-16 mx-auto text-[#ffc531] drop-shadow-[0_4px_0_rgba(0,0,0,0.35)]" aria-hidden />
              ) : (
                <Flag className="w-16 h-16 mx-auto text-[#ff8a70]" aria-hidden />
              )}
              <h2 className="text-4xl font-black italic mt-2">{iWon ? "YOU WIN!" : `${winnerName} wins`}</h2>
              <p className="text-white/75 font-semibold mt-1">
                {iWon
                  ? "First to the finish arch. Champion run!"
                  : `You covered ${Math.min(100, Math.round((hud.dist / raceLen) * 100))}% of the track. Rematch?`}
              </p>
              <div className="grid grid-cols-3 gap-2 my-5">
                <Stat label="Your distance" value={`${hud.dist} m`} />
                <Stat label="Coins earned" value={`+${myCoinsEarned}`} />
                <Stat label="Race wins" value={`${profile?.racesWon ?? (iWon ? 1 : 0)}`} />
              </div>
              {me.isHost ? (
                <button
                  type="button"
                  onClick={() => rematchMut.mutate()}
                  disabled={rematchMut.isPending}
                  className="btn-primary w-full mb-2.5 disabled:opacity-60"
                >
                  <RotateCcw className="w-5 h-5" /> Rematch — same room
                </button>
              ) : (
                <p className="flex items-center justify-center gap-2 font-bold text-white/85 mb-3">
                  <Loader2 className="w-5 h-5 animate-spin" aria-hidden /> Waiting for the host to set up a rematch…
                </p>
              )}
              <button type="button" onClick={() => leaveMut.mutate()} className="btn-ghost w-full">
                <LogOut className="w-5 h-5" /> Leave room
              </button>
              {errorMsg && <p className="text-[#ff8a70] font-bold text-sm mt-3">{errorMsg}</p>}
            </div>
          </Overlay>
        )}

        {/* ------- menu ------- */}
        {screen === "menu" && (
          <div className="absolute inset-0 flex flex-col justify-end sm:justify-center items-center px-4 pb-safe">
            <div className="w-full max-w-md pb-4 sm:pb-0">
              <div className="text-center mb-3 pointer-events-none">
                <h1 className="text-[52px] leading-[0.95] font-black italic tracking-tight drop-shadow-[0_5px_0_rgba(10,22,40,0.6)]">
                  TRACK <span className="text-[#ffc531]">DASH</span>
                </h1>
                <p className="font-extrabold text-white drop-shadow-[0_2px_0_rgba(10,22,40,0.6)]">
                  Storm track: dodge hammers & carts, grab powers, rope your rival!
                </p>
              </div>

              <div className="bg-[#0b0618]/85 backdrop-blur rounded-3xl p-4 shadow-[0_8px_0_rgba(0,0,0,0.4)]">
                <div className="flex items-center gap-2.5 mb-3">
                  <div
                    className="w-11 h-11 rounded-2xl grid place-items-center shrink-0 shadow-inner"
                    style={{ background: skinById(profile?.selectedSkin ?? "teal").hoodie }}
                    aria-hidden
                  >
                    <User className="w-6 h-6 text-white" />
                  </div>
                  <label className="sr-only" htmlFor="player-name">Your runner name</label>
                  <input
                    id="player-name"
                    maxLength={16} required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onBlur={() => {
                      if (!name.trim()) {
                        setNameError("Name can't be blank — type your runner name.");
                        setName(profile?.name ?? "Runner");
                        return;
                      }
                      setNameError("");
                      saveNameMut.mutate(name.trim());
                    }}
                    placeholder="Your runner name"
                    className="flex-1 min-w-0 bg-white/10 border-2 border-white/15 focus:border-violet-300 outline-none rounded-xl px-3 py-2.5 font-extrabold text-white placeholder:text-white/45"
                  />
                  <div className="flex items-center gap-1 bg-[#ffc531] text-[#1b1035] font-black rounded-xl px-2.5 py-2.5 shrink-0">
                    <Coins className="w-5 h-5" aria-hidden />
                    <span className="tabular-nums">{profile?.coins ?? "…"}</span>
                  </div>
                </div>

                {nameError && <p role="alert" className="text-[#ff8a70] font-bold text-[13px] px-1 mb-2">{nameError}</p>}
                <div className="flex justify-between text-[13px] font-bold text-white/75 px-1 mb-3">
                  <span>Best: {profile?.bestDistance ?? 0} m</span>
                  <span>
                    Race wins: {profile?.racesWon ?? 0} / {profile?.racesPlayed ?? 0}
                  </span>
                  <span>Skin: {skinById(profile?.selectedSkin ?? "teal").name}</span>
                </div>

                <button type="button" onClick={startSingle} className="btn-primary w-full text-xl py-4 mb-2.5">
                  <Play className="w-6 h-6" /> Single Player
                </button>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudio();
                    sfx.click();
                    setErrorMsg("");
                    if (session && room && room.status === "waiting") setScreen("lobby");
                    else setScreen("multi");
                  }}
                  className="btn-coral w-full text-xl py-4 mb-2.5"
                >
                  <Users className="w-6 h-6" /> Multiplayer Race
                </button>
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudio();
                      setErrorMsg("");
                      setScreen("shop");
                    }}
                    className="btn-ghost flex-1"
                  >
                    <Shirt className="w-5 h-5" /> Skins shop
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudio();
                      sfx.click();
                      setErrorMsg("");
                      setSourceMsg("");
                      setScreen("source");
                    }}
                    className="btn-ghost flex-1"
                  >
                    <Code className="w-5 h-5" /> Source code
                  </button>
                </div>

                <p className="text-center text-[13px] font-semibold text-white/65 mt-3">
                  Swipe / arrows: switch, jump, slide. Grab glowing power orbs, fire with the POWER button or E key!
                </p>
              </div>
            </div>
          </div>
        )}

        {/* ------- shop ------- */}
        {screen === "shop" && (
          <Overlay wide>
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-3xl font-black italic">Skins</h2>
              <div className="flex items-center gap-1 bg-[#ffc531] text-[#1b1035] font-black rounded-xl px-2.5 py-1.5">
                <Coins className="w-5 h-5" aria-hidden /> {profile?.coins ?? 0}
              </div>
            </div>
            <p className="text-white/70 font-semibold text-sm mb-4">Earn coins by running and winning races.</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-[52vh] overflow-y-auto pr-0.5">
              {SKINS.map((skin) => {
                const owned = profile?.ownedSkins.includes(skin.id) ?? skin.price === 0;
                const equipped = profile?.selectedSkin === skin.id;
                return (
                  <button
                    key={skin.id}
                    type="button"
                    aria-label={equipped ? `${skin.name} equipped` : owned ? `Equip ${skin.name}` : `Buy ${skin.name} for ${skin.price} coins`}
                    onClick={() => buySkinMut.mutate(skin.id)}
                    className={`rounded-2xl p-3 text-left border-[3px] transition active:translate-y-0.5 ${
                      equipped ? "border-[#ffc531] bg-white/15" : "border-white/10 bg-white/5"
                    }`}
                  >
                    <div className="flex gap-1.5 mb-2" aria-hidden>
                      <span className="w-8 h-8 rounded-full border-2 border-white/40" style={{ background: skin.hoodie }} />
                      <span className="w-8 h-8 rounded-full border-2 border-white/40 -ml-3" style={{ background: skin.cap }} />
                      <span className="w-8 h-8 rounded-full border-2 border-white/40 -ml-3" style={{ background: skin.pack }} />
                    </div>
                    <div className="font-extrabold leading-tight">{skin.name}</div>
                    <div className="text-sm font-bold mt-0.5">
                      {equipped ? (
                        <span className="text-[#3ddc97] inline-flex items-center gap-1">
                          <Check className="w-4 h-4" /> Equipped
                        </span>
                      ) : owned ? (
                        <span className="text-violet-300">Tap to equip</span>
                      ) : (
                        <span className="text-[#ffc531] inline-flex items-center gap-1">
                          <Coins className="w-4 h-4" /> {skin.price}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
            {errorMsg && <p className="text-[#ff8a70] font-bold text-sm mt-3">{errorMsg}</p>}
            <button type="button" onClick={goMenu} className="btn-ghost w-full mt-4">
              <Home className="w-5 h-5" /> Back
            </button>
          </Overlay>
        )}

        {/* ------- source code ------- */}
        {screen === "source" && (
          <Overlay wide>
            <div className="flex items-center gap-2.5 mb-1">
              <Code className="w-8 h-8 text-violet-300" aria-hidden />
              <h2 className="text-3xl font-black italic">Source Code</h2>
            </div>
            <p className="text-white/70 font-semibold text-sm mb-4">
              {SOURCE_FILES.length > 5 ? (
                <>
                  A complete, Cloudflare-ready project — {SOURCE_FILES.length} files, {totalSourceKb} KB. Unzip it,
                  run the deploy steps in README.md with your Cloudflare account, and the game is live on your own
                  URL. Single player, profile and skins run in the browser; multiplayer room codes sync through
                  the included Cloudflare Worker + Durable Objects.
                </>
              ) : (
                <>This copy of the game was deployed from the downloadable source package. See README.md below.</>
              )}
            </p>
            <button type="button" onClick={downloadAllSource} className="btn-primary w-full text-lg py-3.5 mb-3">
              <Download className="w-6 h-6" /> Download Cloudflare project (.zip)
            </button>
            {sourceMsg && (
              <p role="status" className="bg-[#3ddc97]/20 border border-[#3ddc97]/50 text-[#a7f3cd] font-bold text-sm rounded-xl px-3 py-2.5 mb-3 text-center">
                {sourceMsg}
              </p>
            )}

            {selectedSource ? (
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="font-mono font-bold text-violet-300 text-sm break-all">{selectedSource.path}</span>
                  <div className="flex gap-2 shrink-0">
                    <button
                      type="button"
                      aria-label={`Copy ${selectedSource.path}`}
                      onClick={() => void copySource(selectedSource.content)}
                      className="bg-white/10 hover:bg-white/20 rounded-full w-10 h-10 grid place-items-center active:translate-y-0.5"
                    >
                      {sourceCopied ? <Check className="w-5 h-5 text-[#3ddc97]" /> : <Copy className="w-5 h-5" />}
                    </button>
                    <button
                      type="button"
                      aria-label={`Download ${selectedSource.path}`}
                      onClick={() => downloadOneSource(selectedSource.path, selectedSource.content)}
                      className="bg-white/10 hover:bg-white/20 rounded-full w-10 h-10 grid place-items-center active:translate-y-0.5"
                    >
                      <Download className="w-5 h-5" />
                    </button>
                  </div>
                </div>
                {sourceCopied && <p className="text-[#3ddc97] font-bold text-sm mb-2">Copied to clipboard.</p>}
                <pre className="bg-[#0b0618] border border-white/10 rounded-2xl p-3.5 text-[12px] leading-relaxed font-mono text-white/90 overflow-auto max-h-[46vh] whitespace-pre select-text">
                  {selectedSource.content}
                </pre>
                <button type="button" onClick={() => setSourcePath(null)} className="btn-ghost w-full mt-3">
                  ← All files
                </button>
              </div>
            ) : (
              <div className="space-y-2 max-h-[46vh] overflow-y-auto pr-0.5">
                {SOURCE_FILES.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    aria-label={`View source file ${f.path}`}
                    onClick={() => {
                      setSourcePath(f.path);
                      setSourceCopied(false);
                    }}
                    className="w-full text-left bg-white/5 hover:bg-white/10 border border-white/10 rounded-2xl px-3.5 py-2.5 active:translate-y-0.5"
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="font-mono font-bold text-sm text-violet-200 break-all">{f.path}</span>
                      <span className="text-[12px] font-bold text-white/50 shrink-0 tabular-nums">
                        {f.content.split("\n").length} lines
                      </span>
                    </span>
                    <span className="block text-[13px] font-semibold text-white/65 mt-0.5">{f.description}</span>
                  </button>
                ))}
              </div>
            )}
            <button type="button" onClick={goMenu} className="btn-ghost w-full mt-4">
              <Home className="w-5 h-5" /> Back to menu
            </button>
          </Overlay>
        )}

        {/* ------- multiplayer choice ------- */}
        {screen === "multi" && (
          <Overlay>
            <h2 className="text-3xl font-black italic text-center">Multiplayer Race</h2>
            <p className="text-white/75 font-semibold text-center text-sm mt-1 mb-5">
              Two racers, same stormy track. First to the finish arch at {raceLen} m wins
              {" "}+50 coins. Grab power orbs — Rope Pull drags the leader back, plus Boost,
              Shield, Magnet, Freeze and Jump Boots. Fire with POWER / E!
            </p>

            <button
              type="button"
              onClick={() => {
                unlockAudio();
                createRoom.mutate();
              }}
              disabled={createRoom.isPending}
              className="btn-primary w-full text-lg py-4 mb-4 disabled:opacity-60"
            >
              {createRoom.isPending ? <Loader2 className="w-6 h-6 animate-spin" /> : <Zap className="w-6 h-6" />}
              Create Room
            </button>
            <p className="text-center text-white/60 text-[13px] font-semibold -mt-2.5 mb-4">
              You'll get a random code to share with your friend.
            </p>

            <div className="flex items-center gap-3 my-1" aria-hidden>
              <span className="flex-1 h-0.5 bg-white/15 rounded" />
              <span className="font-black text-white/50 text-sm">OR JOIN</span>
              <span className="flex-1 h-0.5 bg-white/15 rounded" />
            </div>

            <label className="block font-extrabold text-sm mt-3 mb-1.5" htmlFor="join-code">
              Enter your friend's room code
            </label>
            <input
              id="join-code"
              maxLength={8} required
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6))}
              placeholder="e.g. K7QX2M"
              autoCapitalize="characters"
              autoCorrect="off"
              className="w-full bg-white/10 border-2 border-white/20 focus:border-violet-300 outline-none rounded-2xl px-4 py-3.5 text-center text-3xl font-black tracking-[0.3em] uppercase placeholder:text-white/30 placeholder:text-xl placeholder:tracking-normal"
            />
            <button
              type="button"
              onClick={() => {
                unlockAudio();
                if (joinCode.trim().length < 4) {
                  setErrorMsg("Type the 6-character code your friend shared.");
                  return;
                }
                joinRoom.mutate();
              }}
              disabled={joinRoom.isPending}
              className="btn-coral w-full text-lg py-4 mt-3 disabled:opacity-60"
            >
              {joinRoom.isPending ? <Loader2 className="w-6 h-6 animate-spin" /> : <Users className="w-6 h-6" />}
              Join Room
            </button>

            {errorMsg && (
              <p role="alert" className="bg-[#ff5a3c]/20 border border-[#ff5a3c]/50 text-[#ffb4a2] font-bold text-sm rounded-xl px-3 py-2.5 mt-4 text-center">
                {errorMsg}
              </p>
            )}
            <button type="button" onClick={goMenu} className="btn-ghost w-full mt-4">
              <Home className="w-5 h-5" /> Back to menu
            </button>
          </Overlay>
        )}

        {/* ------- lobby ------- */}
        {screen === "lobby" && session && (
          <Overlay>
            {banner && (
              <p role="status" className="bg-[#3ddc97]/20 border border-[#3ddc97]/50 text-[#a7f3cd] font-bold text-sm rounded-xl px-3 py-2.5 mb-4 text-center">
                {banner}
              </p>
            )}
            <h2 className="text-center font-black tracking-widest text-violet-300 text-sm">ROOM CODE</h2>
            <div className="flex items-center justify-center gap-2.5 mt-1 mb-1">
              <span className="text-6xl font-black tracking-[0.14em] tabular-nums drop-shadow-[0_4px_0_rgba(0,0,0,0.4)]">
                {session.code}
              </span>
              <button
                type="button"
                aria-label="Copy room code"
                onClick={copyCode}
                className="bg-white/10 hover:bg-white/20 rounded-full w-11 h-11 grid place-items-center shrink-0 active:translate-y-0.5"
              >
                {copied ? <Check className="w-5 h-5 text-[#3ddc97]" /> : <Copy className="w-5 h-5" />}
              </button>
            </div>
            <p className="text-center text-white/70 font-semibold text-sm mb-5">
              {copied ? "Copied! Send it to your friend." : "Your friend taps Multiplayer Race → Join Room and types this code."}
            </p>

            <div className="space-y-2.5 mb-5">
              {(room?.players ?? []).map((p) => (
                <div key={p.id} className="flex items-center gap-3 bg-white/8 border border-white/10 rounded-2xl px-3.5 py-3">
                  <span
                    className="w-10 h-10 rounded-full border-[3px] border-white/40 shrink-0"
                    style={{ background: skinById(p.skin).hoodie }}
                    aria-hidden
                  />
                  <div className="flex-1 min-w-0">
                    <div className="font-extrabold truncate">
                      {p.name}
                      {p.id === session.playerId && <span className="text-violet-300"> (you)</span>}
                    </div>
                    <div className="text-[13px] font-semibold text-white/60">{skinById(p.skin).name}</div>
                  </div>
                  {p.isHost && (
                    <span className="inline-flex items-center gap-1 bg-[#ffc531] text-[#1b1035] text-xs font-black px-2 py-1 rounded-full">
                      <Crown className="w-3.5 h-3.5" aria-hidden /> HOST
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 text-[#3ddc97] text-xs font-black">
                    <span className="w-2.5 h-2.5 rounded-full bg-[#3ddc97] animate-pulse" aria-hidden /> READY
                  </span>
                </div>
              ))}
              {(room?.players.length ?? 0) < 2 && (
                <div className="flex items-center gap-3 border-2 border-dashed border-white/20 rounded-2xl px-3.5 py-3 text-white/60">
                  <Loader2 className="w-6 h-6 animate-spin shrink-0" aria-hidden />
                  <span className="font-bold">Waiting for your friend to join with the code…</span>
                </div>
              )}
            </div>

            {me?.isHost ? (
              <button
                type="button"
                onClick={() => startRaceMut.mutate()}
                disabled={(room?.players.length ?? 0) < 2 || startRaceMut.isPending}
                className="btn-primary w-full text-xl py-4 disabled:opacity-50"
              >
                <Flag className="w-6 h-6" />
                {(room?.players.length ?? 0) < 2 ? "Waiting for racer 2…" : "Start Race!"}
              </button>
            ) : (
              <p className="flex items-center justify-center gap-2 font-extrabold text-white/90 py-3">
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden /> You're in! Waiting for the host to start…
              </p>
            )}
            {errorMsg && <p className="text-[#ff8a70] font-bold text-sm mt-3 text-center">{errorMsg}</p>}
            <button type="button" onClick={() => leaveMut.mutate()} className="btn-ghost w-full mt-3">
              <LogOut className="w-5 h-5" /> Leave room
            </button>
          </Overlay>
        )}
      </div>
    </div>
  );
}

function RaceBar({ name, dist, total, color }: { name: string; dist: number; total: number; color: string }) {
  const pct = Math.min(100, (dist / total) * 100);
  return (
    <div className="flex items-center gap-2 py-0.5">
      <span className="w-24 sm:w-32 truncate text-[13px] font-extrabold">{name}</span>
      <div className="flex-1 h-3.5 bg-white/15 rounded-full overflow-hidden relative">
        <div
          className="h-full rounded-full transition-[width] duration-300"
          style={{ width: `${pct}%`, background: color }}
        />
      </div>
      <span className="w-14 text-right text-[13px] font-black tabular-nums">{dist} m</span>
      <Flag className="w-4 h-4 text-white/70 shrink-0" aria-hidden />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-white/8 border border-white/10 rounded-2xl py-3 px-1">
      <div className="text-xl font-black tabular-nums">{value}</div>
      <div className="text-[11px] font-bold tracking-wide text-white/60 uppercase">{label}</div>
    </div>
  );
}

function Overlay({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="absolute inset-0 bg-[#0b0618]/45 backdrop-blur-[2px] flex items-end sm:items-center justify-center px-4 pb-safe overflow-y-auto">
      <div
        className={`bg-[#1b1035]/95 rounded-3xl p-5 sm:p-6 w-full ${wide ? "max-w-lg" : "max-w-md"} shadow-[0_8px_0_rgba(0,0,0,0.45)] my-4`}
      >
        {children}
      </div>
    </div>
  );
}

function ControlButton({
  label,
  onPress,
  accent,
  children,
}: {
  label: string;
  onPress: () => void;
  accent?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onPress();
      }}
      className={`w-16 h-16 rounded-full grid place-items-center text-white shadow-[0_5px_0_rgba(0,0,0,0.4)] active:translate-y-1 active:shadow-none backdrop-blur ${
        accent ? "bg-[#0fb5ba]/85" : "bg-[#0b0618]/65"
      }`}
    >
      {children}
    </button>
  );
}

function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 42 }, (_, i) => ({
        left: (i * 37) % 100,
        delay: (i % 12) * 0.09,
        color: ["#ffc531", "#0fb5ba", "#ff5a3c", "#3ddc97", "#7b5cff"][i % 5],
        rotate: (i * 53) % 360,
      })),
    [],
  );
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
      {pieces.map((p, i) => (
        <span
          key={i}
          className="confetti-piece"
          style={{
            left: `${p.left}%`,
            background: p.color,
            animationDelay: `${p.delay}s`,
            transform: `rotate(${p.rotate}deg)`,
          }}
        />
      ))}
    </div>
  );
}
