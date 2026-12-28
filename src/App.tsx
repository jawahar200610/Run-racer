import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Coins,
  Copy,
  Crown,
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

const POWER_ICONS: Record<PowerId, typeof Zap> = {
  rope: Lasso,
  boost: Rocket,
  shield: Shield,
  magnet: Magnet,
  freeze: Snowflake,
  jump: ChevronsUp,
};
type Screen = "menu" | "shop" | "multi" | "lobby" | "game";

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
  // A room saved in localStorage is NEVER resumed automatically: opening the
  // game always lands on the main menu. The saved room is only offered as an
  // explicit "Rejoin room" button; `session` stays null until the player
  // creates, joins, or deliberately rejoins a room in this page load.
  const [savedSession, setSavedSession] = useState<Session | null>(loadSession);
  const [session, setSession] = useState<Session | null>(null);
  const [rejoining, setRejoining] = useState(false);
  const [menuNotice, setMenuNotice] = useState("");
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
    // Keep polling in EVERY room state while the player is in a room —
    // including "finished". Stopping at "finished" was the rematch bug: the
    // guest never saw the host reset the room to "waiting" (or start the
    // next countdown), so the rematch only happened for the host.
    refetchInterval: (query) => {
      const status = query.state.data?.room.status;
      if (status === "racing" || status === "countdown") return 550;
      return 900;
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
        showPowerMsg(`${POWER_DEFS[power].label} ready`, 1400);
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
    setSavedSession(s);
    try {
      if (s) localStorage.setItem("td-room-session", JSON.stringify(s));
      else localStorage.removeItem("td-room-session");
    } catch {
      /* storage optional */
    }
  }, []);

  const showPowerMsg = useCallback((msg: string, ms = 2200) => {
    setPowerMsg(msg);
    if (powerMsgTimerRef.current) window.clearTimeout(powerMsgTimerRef.current);
    powerMsgTimerRef.current = window.setTimeout(() => setPowerMsg(""), ms);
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

  /* Explicit rejoin of a room saved from an earlier visit. This is the only
     way a saved room can pull the player into a lobby or race — a fresh
     page load always stays on the menu. Expired/finished rooms are cleared
     with a clear message instead of auto-starting anything. */
  const rejoinSavedRoom = useCallback(async () => {
    const saved = savedSession;
    if (!saved || rejoining) return;
    unlockAudio();
    setRejoining(true);
    setMenuNotice("");
    try {
      const res = await api.getRoom({ code: saved.code, playerId: saved.playerId, token: saved.token });
      const roomState = res.room;
      if (roomState.status === "finished") {
        saveSession(null);
        setMenuNotice(`Room ${saved.code} already finished that race, so it was cleared. Create or join a new room to race again.`);
        return;
      }
      if (
        (roomState.status === "racing" || roomState.status === "countdown") &&
        roomState.startAt !== null &&
        roomState.serverNow - roomState.startAt > 180_000
      ) {
        saveSession(null);
        setMenuNotice(`Room ${saved.code} is an old race that already ran, so it was cleared. Create or join a new room to race again.`);
        return;
      }
      queryClient.setQueryData(["room", saved.code], res);
      raceStartedForRef.current = null;
      resultSoundForRef.current = null;
      setSession(saved);
      if (roomState.status === "waiting") {
        setBanner(`Welcome back to room ${saved.code}!`);
      }
      setScreen("lobby");
      // countdown/racing: the race-sync effect starts the synced countdown
      // now that the player explicitly chose to rejoin.
    } catch {
      saveSession(null);
      setMenuNotice(`Room ${saved.code} no longer exists (rooms expire after a while), so it was cleared. Create or join a new room to race.`);
    } finally {
      setRejoining(false);
    }
  }, [savedSession, rejoining, queryClient, saveSession]);

  const forgetSavedRoom = useCallback(() => {
    saveSession(null);
    setMenuNotice("Saved room forgotten. Create or join a room whenever you're ready.");
  }, [saveSession]);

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
    // Only pull the player into a race from the lobby (or straight from the
    // previous race's result screen when a rematch starts fast). Never yank
    // them out of the menu/shop/single-player: a room they are not actively
    // sitting in must not start by itself.
    if ((room.status === "countdown" || room.status === "racing") && room.startAt && (screen === "lobby" || screen === "game")) {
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
      // Host set up a rematch: BOTH players land back in the same lobby
      // (the guest learns about it because polling continues after
      // "finished"), then the host's Start Race countdown syncs both.
      raceStartedForRef.current = null;
      resultSoundForRef.current = null;
      setRaceMode(false);
      setCountdown(null);
      engineRef.current?.toMenu();
      setBanner("Rematch set up! Same room, fresh track — host taps Start Race when both are ready.");
      setScreen("lobby");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.status, room?.startAt, room?.seed, screen]);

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

  /* stale session cleanup: expired/removed room -> back to menu, clearly */
  useEffect(() => {
    if (session && roomQuery.isError && screen !== "game") {
      saveSession(null);
      raceStartedForRef.current = null;
      resultSoundForRef.current = null;
      setRaceMode(false);
      engineRef.current?.toMenu();
      setMenuNotice("That room no longer exists (rooms expire after a while). Create or join a new room to race.");
      setScreen("menu");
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
              <div className="absolute inset-x-0 bottom-36 px-6 text-center pointer-events-none">
                <span className="inline-block bg-[#1b1035]/85 text-white font-extrabold text-[13px] px-3 py-1.5 rounded-full border border-[#7b2ff7]/70">
                  {powerMsg}
                </span>
              </div>
            )}

            {hud.active.length > 0 && (
              <div className="absolute left-3 top-[30%] flex flex-col items-start gap-1.5 pointer-events-none">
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
                  <div className="flex flex-col items-end gap-2.5 pointer-events-auto">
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
                          className={`w-14 h-14 rounded-full grid place-items-center text-white border-[3px] shadow-[0_5px_0_rgba(0,0,0,0.45)] active:translate-y-1 active:shadow-none backdrop-blur ${
                            ready
                              ? "animate-pulse"
                              : "bg-[#1b1035]/60 border-white/20 opacity-75"
                          }`}
                          style={ready && held ? { background: POWER_DEFS[held].color, borderColor: "#ffffff" } : undefined}
                        >
                          <span className="flex flex-col items-center leading-none">
                            <Icon className="w-6 h-6" aria-hidden />
                            <span className="text-[9px] font-black tracking-wide mt-0.5">
                              {held ? (hud.cooldown > 0 ? `${Math.ceil(hud.cooldown)}s` : POWER_DEFS[held].short) : "POWER"}
                            </span>
                          </span>
                        </button>
                      );
                    })()}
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
                  <Loader2 className="w-5 h-5 animate-spin" aria-hidden /> Waiting for the host to set up a rematch — you'll move to the lobby automatically…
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

                {menuNotice && (
                  <p role="status" className="bg-[#ffc531]/15 border border-[#ffc531]/50 text-[#ffe1a1] font-bold text-[13px] rounded-xl px-3 py-2.5 mb-3 text-center">
                    {menuNotice}
                  </p>
                )}

                {savedSession && !session && (
                  <div className="bg-white/8 border border-white/15 rounded-2xl px-3.5 py-3 mb-3">
                    <p className="font-extrabold text-sm text-center">
                      Saved room <span className="tracking-[0.2em] text-[#ffc531]">{savedSession.code}</span> from your last visit
                    </p>
                    <p className="text-white/65 font-semibold text-[13px] text-center mt-0.5 mb-2.5">
                      Nothing starts by itself — rejoin only if you want to.
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void rejoinSavedRoom()}
                        disabled={rejoining}
                        className="btn-coral flex-1 disabled:opacity-60"
                      >
                        {rejoining ? <Loader2 className="w-5 h-5 animate-spin" /> : <Users className="w-5 h-5" />}
                        Rejoin room {savedSession.code}
                      </button>
                      <button type="button" onClick={forgetSavedRoom} className="btn-ghost shrink-0">
                        Forget it
                      </button>
                    </div>
                  </div>
                )}

                <button type="button" onClick={startSingle} className="btn-primary w-full text-xl py-4 mb-2.5">
                  <Play className="w-6 h-6" /> Single Player
                </button>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudio();
                    sfx.click();
                    setErrorMsg("");
                    if (session && room) setScreen("lobby");
                    else setScreen("multi");
                  }}
                  className="btn-coral w-full text-xl py-4 mb-2.5"
                >
                  <Users className="w-6 h-6" /> Multiplayer Race
                </button>
                <button
                  type="button"
                  onClick={() => {
                    unlockAudio();
                    setErrorMsg("");
                    setScreen("shop");
                  }}
                  className="btn-ghost w-full"
                >
                  <Shirt className="w-5 h-5" /> Skins shop
                </button>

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

            {room && room.status !== "waiting" && (
              <p role="status" className="flex items-center justify-center gap-2 font-extrabold text-[#ffc531] mb-3">
                <Loader2 className="w-5 h-5 animate-spin" aria-hidden />
                {room.status === "finished"
                  ? "Race finished — the host can set up a rematch."
                  : "Race starting — get ready…"}
              </p>
            )}
            {me?.isHost ? (
              <button
                type="button"
                onClick={() => startRaceMut.mutate()}
                disabled={(room?.players.length ?? 0) < 2 || startRaceMut.isPending || room?.status !== "waiting"}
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
