import * as THREE from "three";
import { skinById, type Skin } from "./skins";

export type MoveDir = "left" | "right" | "jump" | "slide";
export type RunMode = "endless" | "race";
export type PowerId = "rope" | "boost" | "shield" | "magnet" | "freeze" | "jump";

export interface PowerDef {
  id: PowerId;
  label: string;
  short: string;
  color: string;
  duration: number;
  description: string;
}

export const POWER_DEFS: Record<PowerId, PowerDef> = {
  rope: { id: "rope", label: "Rope Pull", short: "ROPE", color: "#ff4fa3", duration: 2.8, description: "Trailing only: rope the leader, drag them back and surge forward." },
  boost: { id: "boost", label: "Speed Boost", short: "BOOST", color: "#ffc531", duration: 3.2, description: "Run 45% faster for a few seconds." },
  shield: { id: "shield", label: "Shield", short: "SHIELD", color: "#3fe0d4", duration: 9, description: "Ignore the next obstacle hit." },
  magnet: { id: "magnet", label: "Coin Magnet", short: "MAGNET", color: "#ff5a3c", duration: 6, description: "Pull in nearby coins from every lane." },
  freeze: { id: "freeze", label: "Freeze", short: "FREEZE", color: "#7dd7ff", duration: 2.2, description: "Freeze your rival in ice and slow them hard." },
  jump: { id: "jump", label: "Jump Boots", short: "JUMP+", color: "#3ddc97", duration: 8, description: "Leap much higher, clearing trains' edges and hammers." },
};
export const POWER_IDS = Object.keys(POWER_DEFS) as PowerId[];

export interface EngineEvents {
  onCoin: (total: number) => void;
  onCrash: () => void;
  onStumble: () => void;
  onFinish: () => void;
  onPowerPickup: (power: PowerId) => void;
  onShieldBreak: () => void;
}

const LANE_X = [-2.3, 0, 2.3];
const VIEW_AHEAD = 170;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------- sound (synthesized, no assets) ---------------- */
let audioCtx: AudioContext | null = null;
export function unlockAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (audioCtx.state === "suspended") void audioCtx.resume();
  } catch {
    audioCtx = null;
  }
}
function tone(freq: number, dur: number, type: OscillatorType, vol: number, slideTo?: number, delay = 0) {
  if (!audioCtx) return;
  try {
    const t0 = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  } catch {
    /* sound is best-effort */
  }
}
export const sfx = {
  coin: () => { tone(1320, 0.09, "sine", 0.12); tone(1760, 0.14, "sine", 0.1, undefined, 0.05); },
  jump: () => tone(380, 0.18, "sine", 0.08, 720),
  slide: () => tone(300, 0.16, "triangle", 0.07, 140),
  swipe: () => tone(520, 0.08, "triangle", 0.05, 760),
  crash: () => { tone(140, 0.35, "sawtooth", 0.16, 50); tone(70, 0.4, "square", 0.12, 40); },
  stumble: () => tone(220, 0.2, "sawtooth", 0.1, 110),
  beep: () => tone(660, 0.14, "square", 0.07),
  go: () => tone(990, 0.35, "square", 0.09),
  win: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.28, "triangle", 0.12, undefined, i * 0.13)); },
  lose: () => { [392, 330, 262].forEach((f, i) => tone(f, 0.3, "triangle", 0.1, undefined, i * 0.16)); },
  click: () => tone(700, 0.06, "triangle", 0.06),
  powerPickup: () => { tone(880, 0.12, "triangle", 0.12); tone(1175, 0.16, "triangle", 0.12, undefined, 0.08); tone(1568, 0.22, "sine", 0.1, undefined, 0.16); },
  powerUse: () => tone(520, 0.28, "sawtooth", 0.07, 1240),
  rope: () => { tone(300, 0.3, "square", 0.06, 900); tone(180, 0.35, "triangle", 0.12, 90, 0.22); },
  freeze: () => { tone(1568, 0.3, "sine", 0.1, 2093); tone(1047, 0.4, "triangle", 0.08, 523, 0.1); },
  shieldBreak: () => { tone(1245, 0.18, "square", 0.08, 622); tone(830, 0.25, "triangle", 0.1, 415, 0.06); },
  thunder: () => { tone(58, 0.9, "sawtooth", 0.05, 34); tone(44, 1.1, "triangle", 0.07, 28, 0.12); },
};

/* ---------------- runner model ---------------- */
interface RunnerRig {
  group: THREE.Group;
  body: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  mats: Record<string, THREE.MeshStandardMaterial>;
}

function mat(color: string, rough = 0.65): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: rough, metalness: 0.05 });
}

function buildRunner(skin: Skin): RunnerRig {
  const mats: Record<string, THREE.MeshStandardMaterial> = {
    hoodie: mat(skin.hoodie),
    dark: mat(skin.dark),
    pants: mat(skin.pants),
    shoe: mat(skin.shoe, 0.4),
    cap: mat(skin.cap),
    pack: mat(skin.pack),
    skin: mat("#f2b183", 0.55),
    hair: mat("#2b2118", 0.8),
  };
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.42, 6, 14), mats.hoodie);
  torso.position.y = 1.18;
  torso.castShadow = true;
  body.add(torso);
  const stripe = new THREE.Mesh(new THREE.TorusGeometry(0.345, 0.045, 8, 24), mats.pack);
  stripe.position.y = 1.05;
  stripe.rotation.x = Math.PI / 2;
  body.add(stripe);

  const pack = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.56, 0.24), mats.pack);
  pack.position.set(0, 1.28, 0.36);
  pack.castShadow = true;
  body.add(pack);
  const packFlap = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.2, 0.26), mats.dark);
  packFlap.position.set(0, 1.5, 0.36);
  body.add(packFlap);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.27, 20, 16), mats.skin);
  head.position.y = 1.83;
  head.castShadow = true;
  body.add(head);
  const capTop = new THREE.Mesh(new THREE.SphereGeometry(0.29, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), mats.cap);
  capTop.position.y = 1.88;
  body.add(capTop);
  const brim = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.05, 0.3), mats.cap);
  brim.position.set(0, 1.95, -0.32);
  body.add(brim);
  const hairBack = new THREE.Mesh(new THREE.SphereGeometry(0.275, 16, 12, 0, Math.PI * 2, Math.PI * 0.45, Math.PI * 0.4), mats.hair);
  hairBack.position.y = 1.84;
  body.add(hairBack);

  function arm(side: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(0.42 * side, 1.48, 0);
    const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.115, 0.34, 4, 10), mats.hoodie);
    upper.position.y = -0.26;
    upper.castShadow = true;
    g.add(upper);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), mats.skin);
    hand.position.y = -0.56;
    g.add(hand);
    g.rotation.z = 0.16 * side;
    body.add(g);
    return g;
  }
  function leg(side: number): THREE.Group {
    const g = new THREE.Group();
    g.position.set(0.18 * side, 0.92, 0);
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.42, 4, 10), mats.pants);
    thigh.position.y = -0.34;
    thigh.castShadow = true;
    g.add(thigh);
    const shoe = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.13, 0.42), mats.shoe);
    shoe.position.set(0, -0.82, -0.07);
    shoe.castShadow = true;
    g.add(shoe);
    const sole = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 0.46), mat("#ffffff", 0.5));
    sole.position.set(0, -0.9, -0.07);
    g.add(sole);
    body.add(g);
    return g;
  }
  return { group, body, armL: arm(-1), armR: arm(1), legL: leg(-1), legR: leg(1), mats };
}

function applySkin(rig: RunnerRig, skin: Skin) {
  rig.mats.hoodie?.color.set(skin.hoodie);
  rig.mats.dark?.color.set(skin.dark);
  rig.mats.pants?.color.set(skin.pants);
  rig.mats.shoe?.color.set(skin.shoe);
  rig.mats.cap?.color.set(skin.cap);
  rig.mats.pack?.color.set(skin.pack);
}

function animateRunner(rig: RunnerRig, phase: number, opts: { airborne: boolean; sliding: boolean; idle: boolean }) {
  const swing = opts.idle ? Math.sin(phase) * 0.12 : Math.sin(phase) * 0.95;
  if (opts.sliding) {
    rig.body.rotation.x = -1.05;
    rig.body.position.y = -0.55;
    rig.legL.rotation.x = -1.2;
    rig.legR.rotation.x = -0.9;
    rig.armL.rotation.x = 0.9;
    rig.armR.rotation.x = 1.1;
  } else if (opts.airborne) {
    rig.body.rotation.x = 0.12;
    rig.body.position.y = 0;
    rig.legL.rotation.x = -0.9;
    rig.legR.rotation.x = 0.55;
    rig.armL.rotation.x = -2.4;
    rig.armR.rotation.x = -2.0;
  } else {
    rig.body.rotation.x = opts.idle ? 0.04 : 0.22;
    rig.body.position.y = opts.idle ? Math.abs(Math.sin(phase)) * 0.05 : Math.abs(Math.cos(phase)) * 0.09;
    rig.legL.rotation.x = swing;
    rig.legR.rotation.x = -swing;
    rig.armL.rotation.x = -swing * 0.85;
    rig.armR.rotation.x = swing * 0.85;
  }
}

/* ---------------- obstacles ---------------- */
export type ObstacleType = "barrier" | "sign" | "train" | "hammer" | "gate" | "cart";
interface Obstacle {
  dist: number;
  lane: number;
  type: ObstacleType;
  length: number;
  colorIdx: number;
  mesh: THREE.Group | null;
  resolved: boolean;
  parts: Record<string, THREE.Object3D>;
}
interface PowerItem {
  dist: number;
  lane: number;
  type: PowerId;
  taken: boolean;
  mesh: THREE.Group | null;
}
interface CoinItem {
  dist: number;
  lane: number;
  y: number;
  taken: boolean;
  mesh: THREE.Mesh | null;
}

/* ---------------- accurate collision ----------------
   Every obstacle is a set of axis-aligned boxes matching the visible
   model parts (board, posts, wheels, hammer head, gate panel, ...),
   evaluated at the animated position for that instant. The player is
   one box matching the runner's core body (a touch forgiving at the
   arms/cap so fair near-misses still pass). Collision is swept:
   the frame is sampled in small steps along the player's actual path
   and the obstacles' animation, so at boost speed the runner cannot
   tunnel through a thin sign or barrier between frames. */
export interface HitBox {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  /** along-track extent in distance metres (front of train = its dist) */
  minD: number;
  maxD: number;
}

function hitBox(cx: number, halfW: number, minY: number, maxY: number, minD: number, maxD: number): HitBox {
  return { minX: cx - halfW, maxX: cx + halfW, minY, maxY, minD, maxD };
}

export interface PlayerPose {
  x: number;
  /** jump height above the track (0 = feet on the ground) */
  y: number;
  dist: number;
  sliding: boolean;
}

export function playerHitBox(pose: PlayerPose): HitBox {
  const feet = pose.y + 0.09;
  if (pose.sliding) {
    // low, stretched-out slide pose: head forward, top ~0.75 m
    return hitBox(pose.x, 0.34, feet, pose.y + 0.75, pose.dist - 0.35, pose.dist + 0.95);
  }
  return hitBox(pose.x, 0.34, feet, pose.y + 2.12, pose.dist - 0.45, pose.dist + 0.4);
}

/* Animated-obstacle motion: one formula shared by rendering and
   collision, so what you see is exactly what can hit you. */
export function hammerSwingAt(dist: number, t: number): number {
  return Math.sin(t * 2.15 + dist * 0.37) * 0.92;
}
export function gatePanelYAt(dist: number, t: number): number {
  return 2.62 + Math.sin(t * 1.9 + dist * 0.41) * 0.58;
}
export function cartXAt(dist: number, t: number): number {
  return Math.sin(t * 0.95 + dist * 0.29) * 2.3;
}

export interface ObstacleShape {
  type: ObstacleType;
  lane: number;
  dist: number;
  length: number;
}

/** Boxes for the visible parts of an obstacle at time `t`. */
export function obstacleHitBoxes(o: ObstacleShape, t: number): HitBox[] {
  const lx = LANE_X[o.lane + 1]!;
  const d = o.dist;
  const phase = d * 0.37;
  switch (o.type) {
    case "barrier": {
      // bobbing striped board (2.0 x 0.85, tilts slightly), legs, lamp
      const bob = Math.abs(Math.sin(t * 3.4 + phase)) * 0.16;
      const tilt = Math.sin(t * 3.4 + phase) * 0.05;
      const halfW = Math.cos(tilt) + 0.425 * Math.abs(Math.sin(tilt));
      const halfH = Math.abs(Math.sin(tilt)) + 0.425 * Math.cos(tilt);
      const lampR = 0.11 * (Math.sin(t * 9 + phase) > 0 ? 1.45 : 0.75);
      return [
        hitBox(lx, halfW, 0.62 + bob - halfH, 0.62 + bob + halfH, d - 0.11, d + 0.11),
        hitBox(lx - 0.85, 0.06, 0, 0.65, d - 0.25, d + 0.25),
        hitBox(lx + 0.85, 0.06, 0, 0.65, d - 0.25, d + 0.25),
        hitBox(lx, lampR, 1.18 - lampR, 1.18 + lampR, d - lampR, d + lampR),
      ];
    }
    case "sign": {
      // spinning board (2.25 x 1.25 at y 1.425..2.675), posts, arrow
      const rot = Math.sin(t * 2.6 + phase) * 0.55;
      const halfW = 1.125 * Math.abs(Math.cos(rot)) + 0.08 * Math.abs(Math.sin(rot));
      const halfDepth = 1.125 * Math.abs(Math.sin(rot)) + 0.08 * Math.abs(Math.cos(rot));
      const arrowY = 1.28 + Math.abs(Math.sin(t * 4.2 + phase)) * 0.22;
      return [
        hitBox(lx, halfW, 1.425, 2.675, d - halfDepth, d + halfDepth),
        hitBox(lx - 1.05, 0.06, 0, 2.9, d - 0.06, d + 0.06),
        hitBox(lx + 1.05, 0.06, 0, 2.9, d - 0.06, d + 0.06),
        hitBox(lx, 0.3, arrowY - 0.275, arrowY + 0.275, d - 0.3, d + 0.3),
      ];
    }
    case "train": {
      // body front face is at `dist`, body extends to dist + length
      const bob = Math.sin(t * 26 + phase) * 0.015;
      const beaconR = 0.24 * (Math.sin(t * 10 + phase) > 0 ? 1.3 : 0.8);
      return [
        hitBox(lx, 1.025, 0.4 + bob, 3.3 + bob, d, d + o.length),
        hitBox(lx, 0.95, 0.1, 0.6, d + 0.5, d + o.length - 0.5),
        hitBox(lx, 0.9, 3.275, 3.625, d + 0.3, d + o.length - 0.3),
        hitBox(lx, beaconR, 3.7, 4.2, d + 0.8 - beaconR, d + 0.8 + beaconR),
      ];
    }
    case "hammer": {
      const swing = hammerSwingAt(d, t);
      const headX = lx + Math.sin(swing) * 3.05;
      const headY = 4.25 - Math.cos(swing) * 3.05;
      // head is a cylinder (r 0.62, length 1.15) tilted by the swing,
      // plus its glowing band (r 0.72 in the y/depth plane)
      const headHalfW = 0.575 * Math.abs(Math.cos(swing)) + 0.62 * Math.abs(Math.sin(swing));
      const headHalfH = 0.575 * Math.abs(Math.sin(swing)) + 0.62 * Math.abs(Math.cos(swing));
      return [
        hitBox(lx - 1.25, 0.1, 0, 4.3, d - 0.1, d + 0.1),
        hitBox(lx + 1.25, 0.1, 0, 4.3, d - 0.1, d + 0.1),
        hitBox(lx, 1.4, 4.18, 4.42, d - 0.15, d + 0.15),
        // (thin swing arm is not a hazard — the head is)
        hitBox(headX, headHalfW, headY - headHalfH, headY + headHalfH, d - 0.62, d + 0.62),
        hitBox(headX, 0.09, headY - 0.72, headY + 0.72, d - 0.72, d + 0.72),
      ];
    }
    case "gate": {
      const panelY = gatePanelYAt(d, t);
      return [
        hitBox(lx - 1.12, 0.11, 0, 3.6, d - 0.15, d + 0.15),
        hitBox(lx + 1.12, 0.11, 0, 3.6, d - 0.15, d + 0.15),
        hitBox(lx - 1.12, 0.16, 3.56, 3.88, d - 0.16, d + 0.16),
        hitBox(lx + 1.12, 0.16, 3.56, 3.88, d - 0.16, d + 0.16),
        hitBox(lx, 1.05, panelY - 0.675, panelY + 0.675, d - 0.09, d + 0.09),
      ];
    }
    case "cart": {
      const cx = cartXAt(d, t);
      const beaconR = 0.22 * (Math.sin(t * 11 + phase) > 0 ? 1.5 : 0.7);
      const boxes = [
        hitBox(cx, 1.0, 0.5, 2.2, d - 0.85, d + 0.85),
        hitBox(cx, beaconR, 2.5 - beaconR, 2.5 + beaconR, d - beaconR, d + beaconR),
      ];
      for (const wx of [-0.75, 0.75]) {
        for (const wz of [-0.6, 0.6]) {
          boxes.push(hitBox(cx + wx, 0.42, 0, 0.84, d + wz - 0.11, d + wz + 0.11));
        }
      }
      return boxes;
    }
  }
}

export function hitBoxesOverlap(a: HitBox, b: HitBox): boolean {
  // strict overlap: merely touching an edge is a fair near-miss
  return (
    a.minX < b.maxX && a.maxX > b.minX &&
    a.minY < b.maxY && a.maxY > b.minY &&
    a.minD < b.maxD && a.maxD > b.minD
  );
}

/** Swept check over one frame: sample the player's path (and the
    obstacle's animation) finely enough that nothing tunnels through. */
export function sweptObstacleHit(
  o: ObstacleShape,
  from: PlayerPose,
  to: PlayerPose,
  t0: number,
  t1: number,
): boolean {
  const travel = Math.max(
    Math.abs(to.dist - from.dist),
    Math.abs(to.x - from.x),
    Math.abs(to.y - from.y),
  );
  const steps = Math.min(80, Math.max(1, Math.ceil(Math.max(travel / 0.06, (t1 - t0) / 0.004))));
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const pose: PlayerPose = {
      x: from.x + (to.x - from.x) * f,
      y: from.y + (to.y - from.y) * f,
      dist: from.dist + (to.dist - from.dist) * f,
      sliding: f < 0.5 ? from.sliding : to.sliding,
    };
    const player = playerHitBox(pose);
    const t = t0 + (t1 - t0) * f;
    for (const box of obstacleHitBoxes(o, t)) {
      if (hitBoxesOverlap(player, box)) return true;
    }
  }
  return false;
}

const TRAIN_COLORS = ["#ff5a3c", "#0fb5ba", "#ffc531", "#7b5cff", "#3ddc97"];

function checkerTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 64;
  const g = c.getContext("2d")!;
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 16; x++) {
      g.fillStyle = (x + y) % 2 === 0 ? "#101828" : "#ffffff";
      g.fillRect(x * 16, y * 16, 16, 16);
    }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function stripesTexture(a: string, b: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = a;
  g.fillRect(0, 0, 128, 64);
  g.fillStyle = b;
  for (let x = -64; x < 128; x += 32) {
    g.beginPath();
    g.moveTo(x, 64);
    g.lineTo(x + 32, 0);
    g.lineTo(x + 48, 0);
    g.lineTo(x + 16, 64);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function trainTexture(color: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = color;
  g.fillRect(0, 0, 256, 256);
  g.fillStyle = "#14213d";
  g.fillRect(28, 34, 200, 74); // windshield
  g.fillStyle = "#bfe9ff";
  g.fillRect(38, 44, 84, 54);
  g.fillRect(134, 44, 84, 54);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 128, 256, 22);
  g.fillStyle = "#14213d";
  g.beginPath();
  g.arc(52, 196, 24, 0, Math.PI * 2);
  g.arc(204, 196, 24, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#fff3b0";
  g.beginPath();
  g.arc(52, 196, 15, 0, Math.PI * 2);
  g.arc(204, 196, 15, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#101828";
  g.fillRect(0, 238, 256, 18);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ---------------- engine ---------------- */
export class TrackDashEngine {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private events: EngineEvents;
  private raf = 0;
  private lastT = 0;
  private resizeObs: ResizeObserver;
  private disposed = false;

  state: "menu" | "ready" | "running" | "paused" | "crashed" | "finished" = "menu";
  mode: RunMode = "endless";
  distance = 0;
  coins = 0;
  lane = 0;
  speed = 0;
  raceLength = 900;

  private playerX = 0;
  private playerY = 0;
  private vy = 0;
  private slideT = 0;
  private runPhase = 0;
  private menuScroll = 0;
  private stumbleT = 0;
  private invulnT = 0;
  private shakeT = 0;
  private crashT = 0;
  private rng: () => number = mulberry32(1);
  private powerRng: () => number = mulberry32(7);
  private nextRowAt = 70;
  private nextPowerAt = 110;
  private obstacles: Obstacle[] = [];
  private coinItems: CoinItem[] = [];
  private powerItems: PowerItem[] = [];
  private worldGroup = new THREE.Group();
  private elapsed = 0;

  /* powers */
  heldPower: PowerId | null = null;
  powerCooldownT = 0;
  private boostT = 0;
  private shieldT = 0;
  private magnetT = 0;
  private jumpBootsT = 0;
  private freezeT = 0;
  private ropeSlowT = 0;
  private ropePullT = 0;
  private rivalEffectT = 0;
  private rivalEffectType: PowerId | null = null;
  private ropeVisualT = 0;
  private trailT = 0;

  private player: RunnerRig;
  private rival: RunnerRig;
  private rivalVisible = false;
  private rivalDist = 0;
  private rivalLane = 1;
  private rivalX = LANE_X[2]!;
  private rivalPhase = 0;
  private rivalMarker: THREE.Mesh;

  private sleepers: THREE.InstancedMesh;
  private buildings: { mesh: THREE.Mesh; side: number; offset: number; x: number }[] = [];
  private lamps: { group: THREE.Group; offset: number; side: number }[] = [];
  private finishArch: THREE.Group;
  private startArch: THREE.Group;
  private clouds: { group: THREE.Group; offset: number; speed: number }[] = [];
  private lightningBolt!: THREE.Line;
  private lightningFlashT = 0;
  private nextLightningAt = 2.5;
  private stormLight: THREE.DirectionalLight;
  private rain: THREE.Points;
  private ropeLine: THREE.Line;
  private ropeHook: THREE.Mesh;
  private shieldBubble: THREE.Mesh;
  private rivalShieldBubble: THREE.Mesh;
  private freezeBlock: THREE.Mesh;
  private rivalFreezeBlock: THREE.Mesh;
  private coinGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.09, 20);
  private coinMat = new THREE.MeshStandardMaterial({ color: 0xffc531, roughness: 0.25, metalness: 0.75, emissive: 0x664d00 });
  private dummy = new THREE.Object3D();
  private particles: { points: THREE.Points; vel: Float32Array; life: number }[] = [];

  constructor(container: HTMLElement, skin: Skin, events: EngineEvents) {
    this.container = container;
    this.events = events;
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.domElement.style.touchAction = "none";

    // Black storm clouds + purple lightning sky.
    this.scene.background = new THREE.Color(0x07040f);
    this.scene.fog = new THREE.Fog(0x140a2a, 42, 150);
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.1, 340);

    const moon = new THREE.DirectionalLight(0xc9a7ff, 2.1);
    moon.position.set(14, 26, 10);
    moon.castShadow = true;
    moon.shadow.mapSize.set(1024, 1024);
    moon.shadow.camera.left = -16;
    moon.shadow.camera.right = 16;
    moon.shadow.camera.top = 20;
    moon.shadow.camera.bottom = -30;
    moon.shadow.camera.far = 80;
    this.scene.add(moon);
    this.stormLight = new THREE.DirectionalLight(0xb26bff, 0);
    this.stormLight.position.set(-18, 34, -60);
    this.scene.add(this.stormLight);
    this.scene.add(new THREE.HemisphereLight(0x8a6bff, 0x12081f, 0.85));
    const rim = new THREE.DirectionalLight(0xff4fa3, 0.55);
    rim.position.set(-8, 10, -20);
    this.scene.add(rim);
    const trackGlow = new THREE.PointLight(0x7b2ff7, 55, 46, 1.7);
    trackGlow.position.set(0, 7, -14);
    this.scene.add(trackGlow);

    this.buildTrack();
    this.sleepers = this.buildSleepers();
    this.buildCity();
    this.buildStorm();
    this.scene.add(this.worldGroup);

    // Power-effect visuals (rope, shield bubbles, freeze blocks, rain).
    const ropeGeo = new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 17 }, () => new THREE.Vector3()),
    );
    this.ropeLine = new THREE.Line(
      ropeGeo,
      new THREE.LineBasicMaterial({ color: 0xff4fa3, transparent: true, opacity: 0.95 }),
    );
    this.ropeLine.visible = false;
    this.ropeLine.frustumCulled = false;
    this.scene.add(this.ropeLine);
    this.ropeHook = new THREE.Mesh(
      new THREE.TorusGeometry(0.24, 0.07, 8, 18),
      new THREE.MeshStandardMaterial({ color: 0xff4fa3, emissive: 0x8a1042, roughness: 0.35 }),
    );
    this.ropeHook.visible = false;
    this.scene.add(this.ropeHook);
    const bubbleMat = () =>
      new THREE.MeshStandardMaterial({
        color: 0x3fe0d4, transparent: true, opacity: 0.22, roughness: 0.15,
        emissive: 0x0a5a56, side: THREE.DoubleSide, depthWrite: false,
      });
    this.shieldBubble = new THREE.Mesh(new THREE.SphereGeometry(1.15, 20, 14), bubbleMat());
    this.shieldBubble.visible = false;
    this.scene.add(this.shieldBubble);
    this.rivalShieldBubble = new THREE.Mesh(new THREE.SphereGeometry(1.15, 20, 14), bubbleMat());
    this.rivalShieldBubble.visible = false;
    this.scene.add(this.rivalShieldBubble);
    const iceMat = () =>
      new THREE.MeshStandardMaterial({
        color: 0x9fe3ff, transparent: true, opacity: 0.42, roughness: 0.1,
        emissive: 0x1d5a7a, depthWrite: false,
      });
    this.freezeBlock = new THREE.Mesh(new THREE.BoxGeometry(1.25, 2.35, 1.25), iceMat());
    this.freezeBlock.visible = false;
    this.scene.add(this.freezeBlock);
    this.rivalFreezeBlock = new THREE.Mesh(new THREE.BoxGeometry(1.25, 2.35, 1.25), iceMat());
    this.rivalFreezeBlock.visible = false;
    this.scene.add(this.rivalFreezeBlock);
    this.rain = this.buildRain();
    this.scene.add(this.rain);

    this.player = buildRunner(skin);
    this.scene.add(this.player.group);
    this.rival = buildRunner(skinById("sunset"));
    this.rival.group.visible = false;
    this.scene.add(this.rival.group);
    this.rivalMarker = new THREE.Mesh(
      new THREE.ConeGeometry(0.32, 0.6, 4),
      new THREE.MeshStandardMaterial({ color: 0xff5a3c, emissive: 0x661a08, roughness: 0.4 }),
    );
    this.rivalMarker.rotation.x = Math.PI;
    this.rivalMarker.visible = false;
    this.scene.add(this.rivalMarker);

    this.finishArch = this.buildArch(true);
    this.finishArch.visible = false;
    this.scene.add(this.finishArch);
    this.startArch = this.buildArch(false);
    this.startArch.visible = false;
    this.scene.add(this.startArch);

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    this.lastT = performance.now();
    const loop = (t: number) => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, Math.max(0, (t - this.lastT) / 1000));
      this.lastT = t;
      try {
        this.update(dt);
        this.renderer.render(this.scene, this.camera);
      } catch (err) {
        console.error("TrackDash frame error", err);
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  private resize() {
    const w = this.container.clientWidth || 1;
    const h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 68 : 58;
    this.camera.updateProjectionMatrix();
  }

  private buildTrack() {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(240, 420),
      new THREE.MeshStandardMaterial({ color: 0x171126, roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, -0.06, -150);
    ground.receiveShadow = true;
    this.scene.add(ground);

    const ballast = new THREE.Mesh(
      new THREE.BoxGeometry(10.6, 0.14, 420),
      new THREE.MeshStandardMaterial({ color: 0x241a3d, roughness: 1 }),
    );
    ballast.position.set(0, 0, -150);
    ballast.receiveShadow = true;
    this.scene.add(ballast);

    const railMat = new THREE.MeshStandardMaterial({ color: 0xd9c8ff, roughness: 0.22, metalness: 0.95 });
    for (const lx of LANE_X) {
      for (const off of [-0.72, 0.72]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 420), railMat);
        rail.position.set(lx + off, 0.14, -150);
        this.scene.add(rail);
      }
      const bed = new THREE.Mesh(
        new THREE.BoxGeometry(2.05, 0.05, 420),
        new THREE.MeshStandardMaterial({ color: 0x1b1233, roughness: 1 }),
      );
      bed.position.set(lx, 0.08, -150);
      bed.receiveShadow = true;
      this.scene.add(bed);
    }
    // side platforms with safety line
    for (const side of [-1, 1]) {
      const platform = new THREE.Mesh(
        new THREE.BoxGeometry(3.4, 0.55, 420),
        new THREE.MeshStandardMaterial({ color: 0x352a52, roughness: 0.9 }),
      );
      platform.position.set(side * 7.1, 0.27, -150);
      platform.receiveShadow = true;
      this.scene.add(platform);
      const line = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.03, 420),
        new THREE.MeshStandardMaterial({ color: 0xff4fa3, roughness: 0.4, emissive: 0x6b0f3d }),
      );
      line.position.set(side * 5.75, 0.56, -150);
      this.scene.add(line);
      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(0.5, 2.2, 420),
        new THREE.MeshStandardMaterial({ color: 0x2a1650, roughness: 0.85 }),
      );
      wall.position.set(side * 9.1, 1.1, -150);
      this.scene.add(wall);
    }
  }

  private buildSleepers(): THREE.InstancedMesh {
    const geo = new THREE.BoxGeometry(1.95, 0.09, 0.42);
    const material = new THREE.MeshStandardMaterial({ color: 0x2e2145, roughness: 1 });
    const rows = 64;
    const mesh = new THREE.InstancedMesh(geo, material, rows * 3);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  private buildCity() {
    const rng = mulberry32(4242);
    const palette = [0x1c1433, 0x241640, 0x160f2b, 0x2b1a4d, 0x1a1230, 0x30194f];
    for (let i = 0; i < 34; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const w = 6 + rng() * 6;
      const h = 9 + rng() * 26;
      const d = 6 + rng() * 6;
      const color = palette[Math.floor(rng() * palette.length)]!;
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 128;
      const g = canvas.getContext("2d")!;
      g.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
      g.fillRect(0, 0, 64, 128);
      g.fillStyle = rng() > 0.45 ? "rgba(255,213,79,0.95)" : "rgba(196,141,255,0.95)";
      for (let y = 8; y < 120; y += 14)
        for (let x = 7; x < 56; x += 13) if (rng() > 0.3) g.fillRect(x, y, 8, 9);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(w, h, d),
        new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }),
      );
      mesh.position.y = h / 2;
      const x = side * (16 + rng() * 14);
      mesh.position.x = x;
      this.scene.add(mesh);
      this.buildings.push({ mesh, side, offset: i * 13 + rng() * 6, x });
    }
    // lamps + signal posts
    for (let i = 0; i < 16; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const group = new THREE.Group();
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.07, 0.09, 4.6, 8),
        new THREE.MeshStandardMaterial({ color: 0x3a2a5e, roughness: 0.5, metalness: 0.6 }),
      );
      pole.position.y = 2.3;
      group.add(pole);
      const lampBall = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 14, 12),
        new THREE.MeshStandardMaterial({ color: 0xe6ccff, emissive: 0x9b4dff, emissiveIntensity: 1.5 }),
      );
      lampBall.position.y = 4.7;
      group.add(lampBall);
      group.position.x = side * 5.9;
      group.position.y = 0.55;
      this.scene.add(group);
      this.lamps.push({ group, offset: i * 22, side });
    }
  }

  private buildStorm() {
    const rng = mulberry32(99173);
    const cloudMats = [0x0d0a18, 0x17102a, 0x1e1438, 0x090612].map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 1, flatShading: true, emissive: 0x1a0b33, emissiveIntensity: 0.35 }),
    );
    for (let i = 0; i < 30; i++) {
      const group = new THREE.Group();
      const puffs = 4 + Math.floor(rng() * 4);
      for (let p = 0; p < puffs; p++) {
        const r = 3.2 + rng() * 5.2;
        const puff = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), cloudMats[Math.floor(rng() * cloudMats.length)]!);
        puff.position.set((p - puffs / 2) * 3.4 + (rng() - 0.5) * 2, (rng() - 0.5) * 2.2, (rng() - 0.5) * 4);
        puff.scale.y = 0.42;
        group.add(puff);
      }
      // violet under-glow rim so the black clouds read against the sky
      const glow = new THREE.Mesh(
        new THREE.SphereGeometry(4.6, 12, 8),
        new THREE.MeshBasicMaterial({ color: 0x5a21c9, transparent: true, opacity: 0.16, depthWrite: false }),
      );
      glow.scale.set(2.4, 0.32, 1);
      glow.position.y = -1.7;
      group.add(glow);
      group.position.set((rng() - 0.5) * 95, 19 + rng() * 15, -40 - rng() * 130);
      this.scene.add(group);
      this.clouds.push({ group, offset: rng() * 190, speed: 0.55 + rng() * 0.8 });
    }
    const boltGeo = new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: 14 }, () => new THREE.Vector3()),
    );
    this.lightningBolt = new THREE.Line(
      boltGeo,
      new THREE.LineBasicMaterial({ color: 0xe6ccff, transparent: true, opacity: 0 }),
    );
    this.lightningBolt.frustumCulled = false;
    this.scene.add(this.lightningBolt);
  }

  private strikeLightning() {
    const pos = this.lightningBolt.geometry.getAttribute("position") as THREE.BufferAttribute;
    let x = (Math.random() - 0.5) * 80;
    const z = -95 - Math.random() * 45;
    for (let i = 0; i < pos.count; i++) {
      const y = 34 - (i / (pos.count - 1)) * 27;
      x += (Math.random() - 0.5) * 4.4;
      pos.setXYZ(i, x, y, z);
    }
    pos.needsUpdate = true;
    this.lightningFlashT = 0.42;
    sfx.thunder();
  }

  private buildRain(): THREE.Points {
    const count = 650;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 34;
      positions[i * 3 + 1] = Math.random() * 17;
      positions[i * 3 + 2] = 8 - Math.random() * 62;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    return new THREE.Points(
      geo,
      new THREE.PointsMaterial({ color: 0xcbb6ff, size: 0.075, transparent: true, opacity: 0.55, depthWrite: false }),
    );
  }

  private buildArch(finish: boolean): THREE.Group {
    const group = new THREE.Group();
    const postMat = new THREE.MeshStandardMaterial({ color: finish ? 0x1b1035 : 0x5a21c9, roughness: 0.5 });
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 5.6, 12), postMat);
      post.position.set(side * 5.1, 2.8, 0);
      post.castShadow = true;
      group.add(post);
      const ball = new THREE.Mesh(
        new THREE.SphereGeometry(0.42, 16, 12),
        new THREE.MeshStandardMaterial({ color: finish ? 0xffc531 : 0xff4fa3, roughness: 0.35 }),
      );
      ball.position.set(side * 5.1, 5.85, 0);
      group.add(ball);
    }
    const banner = new THREE.Mesh(
      new THREE.BoxGeometry(10.6, 1.15, 0.24),
      new THREE.MeshStandardMaterial({
        map: finish ? checkerTexture() : stripesTexture("#7b2ff7", "#ffffff"),
        roughness: 0.6,
      }),
    );
    banner.position.y = 5.15;
    group.add(banner);
    if (finish) {
      const line = new THREE.Mesh(
        new THREE.BoxGeometry(10.4, 0.06, 1.1),
        new THREE.MeshStandardMaterial({ map: checkerTexture(), roughness: 0.8 }),
      );
      line.position.y = 0.13;
      group.add(line);
    }
    return group;
  }

  /* -------- public control -------- */
  setSkin(skin: Skin) {
    applySkin(this.player, skin);
  }
  setRivalSkin(skin: Skin) {
    applySkin(this.rival, skin);
  }
  setRivalVisible(v: boolean) {
    this.rivalVisible = v;
    this.rival.group.visible = v;
    this.rivalMarker.visible = v;
  }
  setRivalState(distance: number, lane: number) {
    this.rivalDist = distance;
    this.rivalLane = lane;
  }

  private resetPowers() {
    this.heldPower = null;
    this.powerCooldownT = 0;
    this.boostT = 0;
    this.shieldT = 0;
    this.magnetT = 0;
    this.jumpBootsT = 0;
    this.freezeT = 0;
    this.ropeSlowT = 0;
    this.ropePullT = 0;
    this.rivalEffectT = 0;
    this.rivalEffectType = null;
    this.ropeVisualT = 0;
  }

  toMenu() {
    this.state = "menu";
    this.resetPowers();
    this.clearTrack();
    this.setRivalVisible(false);
    this.finishArch.visible = false;
    this.startArch.visible = false;
    this.lane = 0;
    this.playerX = 0;
    this.playerY = 0;
    this.slideT = 0;
    this.player.group.rotation.set(0, 0, 0);
  }

  prepare(mode: RunMode, seed: number, raceLength: number, startLane: number) {
    this.mode = mode;
    this.raceLength = raceLength;
    this.rng = mulberry32(seed);
    this.powerRng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
    this.resetPowers();
    this.clearTrack();
    this.distance = 0;
    this.coins = 0;
    this.lane = startLane;
    this.playerX = LANE_X[startLane + 1]!;
    this.playerY = 0;
    this.vy = 0;
    this.slideT = 0;
    this.stumbleT = 0;
    this.invulnT = 0;
    this.crashT = 0;
    this.speed = 0;
    this.nextRowAt = mode === "race" ? 55 : 65;
    this.nextPowerAt = mode === "race" ? 105 : 85;
    this.rivalDist = 0;
    this.generateAhead();
    this.state = "ready";
    this.player.group.rotation.set(0, 0, 0);
    this.finishArch.visible = mode === "race";
    this.startArch.visible = true;
  }

  go() {
    if (this.state === "ready" || this.state === "paused") this.state = "running";
  }
  pause() {
    if (this.state === "running") this.state = "paused";
  }
  resume() {
    if (this.state === "paused") this.state = "running";
  }
  finishSlowDown() {
    if (this.state === "running") this.state = "finished";
  }

  move(dir: MoveDir) {
    if (this.state !== "running") return;
    if (dir === "left" && this.lane > -1) {
      this.lane -= 1;
      sfx.swipe();
    } else if (dir === "right" && this.lane < 1) {
      this.lane += 1;
      sfx.swipe();
    } else if (dir === "jump") {
      if (this.playerY <= 0.01) {
        this.vy = this.jumpBootsT > 0 ? 16.2 : 11.5;
        this.slideT = 0;
        sfx.jump();
      }
    } else if (dir === "slide") {
      if (this.playerY > 0.05) this.vy = Math.min(this.vy, -16);
      this.slideT = 0.68;
      sfx.slide();
    }
  }

  /* -------- powers -------- */
  getPowerHud(): { held: PowerId | null; cooldown: number; active: string[] } {
    const active: string[] = [];
    if (this.boostT > 0) active.push(`Boost ${this.boostT.toFixed(0)}s`);
    if (this.shieldT > 0) active.push("Shield on");
    if (this.magnetT > 0) active.push(`Magnet ${this.magnetT.toFixed(0)}s`);
    if (this.jumpBootsT > 0) active.push(`Jump Boots ${this.jumpBootsT.toFixed(0)}s`);
    if (this.ropePullT > 0) active.push("Rope pulling!");
    if (this.ropeSlowT > 0) active.push("Roped! Slowed");
    if (this.freezeT > 0) active.push("Frozen!");
    return { held: this.heldPower, cooldown: Math.max(0, this.powerCooldownT), active };
  }

  /** Why the held power can't fire right now, or null if it can. */
  powerBlockReason(): string | null {
    if (this.state !== "running") return "Powers work while you're running.";
    if (!this.heldPower) return "No power yet — run through a glowing power orb first!";
    if (this.powerCooldownT > 0) return `Power recharging… ${this.powerCooldownT.toFixed(0)}s`;
    if (this.heldPower === "rope" && this.mode === "race" && this.distance >= this.rivalDist - 2) {
      return "Rope Pull only works when you're BEHIND your rival!";
    }
    if ((this.heldPower === "rope" || this.heldPower === "freeze") && this.mode !== "race") {
      return "That power needs a rival — race mode only.";
    }
    return null;
  }

  /** Apply a power I fired (single player, or confirmed by the race server). */
  applySelfPower(power: PowerId) {
    if (this.heldPower === power) this.heldPower = null;
    this.powerCooldownT = 4;
    const dur = POWER_DEFS[power].duration;
    if (power === "boost") this.boostT = dur;
    else if (power === "shield") this.shieldT = dur;
    else if (power === "magnet") this.magnetT = dur;
    else if (power === "jump") this.jumpBootsT = dur;
    else if (power === "rope") {
      this.ropePullT = dur;
      this.ropeVisualT = dur;
      sfx.rope();
    } else if (power === "freeze") {
      this.rivalEffectT = dur;
      this.rivalEffectType = "freeze";
      sfx.freeze();
    }
    if (power !== "rope" && power !== "freeze") sfx.powerUse();
    this.burst(this.playerX, 1.6, -0.3, new THREE.Color(POWER_DEFS[power].color).getHex());
  }

  /** Apply a power my rival fired at / around me (from synced room state). */
  applyRivalPower(power: PowerId) {
    const dur = POWER_DEFS[power].duration;
    if (power === "rope") {
      this.ropeSlowT = dur;
      this.ropeVisualT = dur;
      sfx.rope();
    } else if (power === "freeze") {
      this.freezeT = dur;
      sfx.freeze();
    } else {
      this.rivalEffectT = dur;
      this.rivalEffectType = power;
    }
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  /* -------- track generation (seeded: identical for both racers) -------- */
  private clearTrack() {
    for (const o of this.obstacles) if (o.mesh) this.worldGroup.remove(o.mesh);
    for (const c of this.coinItems) if (c.mesh) this.worldGroup.remove(c.mesh);
    for (const p of this.powerItems) if (p.mesh) this.worldGroup.remove(p.mesh);
    this.obstacles = [];
    this.coinItems = [];
    this.powerItems = [];
  }

  private generateAhead() {
    const limit = this.mode === "race" ? this.raceLength - 35 : this.distance + 260;
    while (this.nextRowAt < Math.min(limit, this.distance + 260)) {
      this.generateRow(this.nextRowAt);
      const difficulty = Math.min(1, this.nextRowAt / 1400);
      this.nextRowAt += 21 - difficulty * 5 + this.rng() * 7;
    }
    // Power orbs on their own seeded stream: identical for both racers.
    const powerLimit = this.mode === "race" ? this.raceLength - 60 : this.distance + 260;
    while (this.nextPowerAt < Math.min(powerLimit, this.distance + 260)) {
      const pool: PowerId[] =
        this.mode === "race"
          ? ["rope", "boost", "shield", "magnet", "freeze", "jump", "rope", "boost"]
          : ["boost", "shield", "magnet", "jump", "boost", "shield"];
      const type = pool[Math.floor(this.powerRng() * pool.length)]!;
      const lane = Math.floor(this.powerRng() * 3) - 1;
      this.powerItems.push({ dist: this.nextPowerAt, lane, type, taken: false, mesh: null });
      this.nextPowerAt += 115 + this.powerRng() * 75;
    }
  }

  private generateRow(at: number) {
    const rng = this.rng;
    const lanes = [-1, 0, 1];
    const shuffled = [...lanes].sort(() => rng() - 0.5);
    const roll = rng();
    const difficulty = Math.min(1, at / 1400);
    let freeLane = shuffled[0]!;

    if (roll < 0.22) {
      // train(s): fully block 1 lane (2 lanes later on), always leave a gap
      const count = difficulty > 0.35 && rng() < 0.45 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        const lane = shuffled[i]!;
        this.obstacles.push({
          dist: at,
          lane,
          type: "train",
          length: 20 + rng() * 14,
          colorIdx: Math.floor(rng() * TRAIN_COLORS.length),
          mesh: null,
          resolved: false,
          parts: {},
        });
      }
      freeLane = shuffled[count] ?? 0;
      this.nextRowAt = Math.max(this.nextRowAt, at + 16);
    } else if (roll < 0.42) {
      // barriers to jump (1-3 lanes)
      const count = rng() < 0.4 ? 3 : rng() < 0.6 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        this.obstacles.push({ dist: at, lane: shuffled[i]!, type: "barrier", length: 0.6, colorIdx: 0, mesh: null, resolved: false, parts: {} });
      }
      freeLane = shuffled[count] ?? shuffled[0]!;
      if (rng() < 0.55) this.coinArc(at, shuffled[0]!);
    } else if (roll < 0.58) {
      // overhead signs to slide under (1-3 lanes)
      const count = rng() < 0.4 ? 3 : rng() < 0.6 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        this.obstacles.push({ dist: at, lane: shuffled[i]!, type: "sign", length: 0.6, colorIdx: 0, mesh: null, resolved: false, parts: {} });
      }
      freeLane = shuffled[count] ?? shuffled[0]!;
    } else if (roll < 0.72 && at > 130) {
      // swinging hammer pendulum over one lane (+ barrier on another later)
      this.obstacles.push({ dist: at, lane: shuffled[0]!, type: "hammer", length: 0.8, colorIdx: Math.floor(rng() * TRAIN_COLORS.length), mesh: null, resolved: false, parts: {} });
      if (difficulty > 0.25 && rng() < 0.55) {
        this.obstacles.push({ dist: at, lane: shuffled[1]!, type: "barrier", length: 0.6, colorIdx: 0, mesh: null, resolved: false, parts: {} });
        freeLane = shuffled[2]!;
      } else {
        freeLane = shuffled[1]!;
      }
    } else if (roll < 0.84 && at > 180) {
      // laser gate that rises and drops — slide under when it drops
      const count = rng() < 0.45 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        this.obstacles.push({ dist: at, lane: shuffled[i]!, type: "gate", length: 0.6, colorIdx: 0, mesh: null, resolved: false, parts: {} });
      }
      freeLane = shuffled[count] ?? shuffled[0]!;
    } else if (roll < 0.93 && at > 230) {
      // runaway cart crossing all three lanes — time your lane
      this.obstacles.push({ dist: at, lane: 0, type: "cart", length: 1.6, colorIdx: Math.floor(rng() * TRAIN_COLORS.length), mesh: null, resolved: false, parts: {} });
      freeLane = shuffled[0]!;
    } else {
      // mixed: barrier + sign, one lane free
      this.obstacles.push({ dist: at, lane: shuffled[0]!, type: "barrier", length: 0.6, colorIdx: 0, mesh: null, resolved: false, parts: {} });
      this.obstacles.push({ dist: at, lane: shuffled[1]!, type: "sign", length: 0.6, colorIdx: 0, mesh: null, resolved: false, parts: {} });
      freeLane = shuffled[2]!;
    }

    if (rng() < 0.62) this.coinLine(at + 5, freeLane, 5);
  }

  private coinLine(at: number, lane: number, count: number) {
    for (let i = 0; i < count; i++) {
      this.coinItems.push({ dist: at + i * 2.2, lane, y: 1.0, taken: false, mesh: null });
    }
  }
  private coinArc(at: number, lane: number) {
    for (let i = -2; i <= 2; i++) {
      this.coinItems.push({ dist: at + i * 2.0, lane, y: 1.0 + (2 - Math.abs(i)) * 0.55, taken: false, mesh: null });
    }
  }

  private makeObstacleMesh(o: Obstacle): THREE.Group {
    const group = new THREE.Group();
    if (o.type === "barrier") {
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(2.0, 0.85, 0.22),
        new THREE.MeshStandardMaterial({ map: stripesTexture("#ff5a3c", "#ffffff"), roughness: 0.6 }),
      );
      board.position.y = 0.62;
      board.castShadow = true;
      group.add(board);
      const legMat = new THREE.MeshStandardMaterial({ color: 0x2c3e50, roughness: 0.5, metalness: 0.5 });
      for (const s of [-0.85, 0.85]) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.65, 0.5), legMat);
        leg.position.set(s, 0.32, 0);
        group.add(leg);
      }
      const lamp = new THREE.Mesh(
        new THREE.SphereGeometry(0.11, 10, 8),
        new THREE.MeshStandardMaterial({ color: 0xffd34d, emissive: 0xff9f1a, emissiveIntensity: 0.9 }),
      );
      lamp.position.y = 1.18;
      group.add(lamp);
      o.parts.board = board;
      o.parts.lamp = lamp;
    } else if (o.type === "sign") {
      const postMat = new THREE.MeshStandardMaterial({ color: 0x2c3e50, roughness: 0.5, metalness: 0.5 });
      for (const s of [-1.05, 1.05]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.9, 8), postMat);
        post.position.set(s, 1.45, 0);
        group.add(post);
      }
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(2.25, 1.25, 0.16),
        new THREE.MeshStandardMaterial({ map: stripesTexture("#ffc531", "#14213d"), roughness: 0.6 }),
      );
      board.position.y = 2.05;
      board.castShadow = true;
      group.add(board);
      const arrow = new THREE.Mesh(
        new THREE.ConeGeometry(0.3, 0.55, 4),
        new THREE.MeshStandardMaterial({ color: 0xff5a3c, emissive: 0x551505, roughness: 0.5 }),
      );
      arrow.rotation.x = Math.PI;
      arrow.position.y = 1.28;
      group.add(arrow);
      o.parts.board = board;
      o.parts.arrow = arrow;
    } else if (o.type === "train") {
      const color = TRAIN_COLORS[o.colorIdx] ?? "#ff5a3c";
      const bodyMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.35, metalness: 0.25 });
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.05, 2.9, o.length), bodyMat);
      body.position.y = 1.85;
      body.castShadow = true;
      group.add(body);
      const roof = new THREE.Mesh(
        new THREE.BoxGeometry(1.8, 0.35, o.length - 0.6),
        new THREE.MeshStandardMaterial({ color: 0xe8edf2, roughness: 0.4, metalness: 0.4 }),
      );
      roof.position.y = 3.45;
      group.add(roof);
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(2.05, 2.9),
        new THREE.MeshStandardMaterial({ map: trainTexture(color), roughness: 0.4 }),
      );
      face.position.set(0, 1.85, o.length / 2 + 0.02);
      group.add(face);
      const skirt = new THREE.Mesh(
        new THREE.BoxGeometry(1.9, 0.5, o.length - 1),
        new THREE.MeshStandardMaterial({ color: 0x1c2733, roughness: 0.8 }),
      );
      skirt.position.y = 0.35;
      group.add(skirt);
      // side windows stripe (lit violet in the storm)
      const winMat = new THREE.MeshStandardMaterial({ color: 0x2a1650, roughness: 0.2, metalness: 0.4, emissive: 0x7b2ff7, emissiveIntensity: 0.55 });
      for (const s of [-1, 1]) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.7, o.length - 2.4), winMat);
        win.position.set(s * 1.04, 2.45, 0);
        group.add(win);
      }
      // spinning warning beacon + glowing headlights
      const beacon = new THREE.Mesh(
        new THREE.ConeGeometry(0.24, 0.5, 10),
        new THREE.MeshStandardMaterial({ color: 0xff4fa3, emissive: 0xb3125e, emissiveIntensity: 1.6 }),
      );
      beacon.position.set(0, 3.95, o.length / 2 - 0.8);
      group.add(beacon);
      o.parts.beacon = beacon;
      o.parts.body = body;
    } else if (o.type === "hammer") {
      // Swinging pendulum hammer over the lane: slide under it, jump it,
      // or switch lanes while it swings away.
      const postMat = new THREE.MeshStandardMaterial({ color: 0x3a2a5e, roughness: 0.45, metalness: 0.6 });
      for (const sx of [-1.25, 1.25]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 4.3, 8), postMat);
        post.position.set(sx, 2.15, 0);
        post.castShadow = true;
        group.add(post);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.24, 0.3), postMat);
      beam.position.y = 4.3;
      group.add(beam);
      const pivot = new THREE.Group();
      pivot.position.y = 4.25;
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 2.9, 8), postMat);
      arm.position.y = -1.45;
      pivot.add(arm);
      const headColor = TRAIN_COLORS[o.colorIdx] ?? "#ff5a3c";
      const head = new THREE.Mesh(
        new THREE.CylinderGeometry(0.62, 0.62, 1.15, 14),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(headColor), roughness: 0.4, emissive: new THREE.Color(headColor), emissiveIntensity: 0.25 }),
      );
      head.rotation.z = Math.PI / 2;
      head.position.y = -3.05;
      head.castShadow = true;
      pivot.add(head);
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(0.63, 0.09, 8, 20),
        new THREE.MeshStandardMaterial({ color: 0xffc531, emissive: 0x7a5200, roughness: 0.4 }),
      );
      band.rotation.y = Math.PI / 2;
      band.position.y = -3.05;
      pivot.add(band);
      group.add(pivot);
      o.parts.pivot = pivot;
    } else if (o.type === "gate") {
      // Laser gate: the panel rises and drops. Slide under when it drops,
      // run through when it rises.
      const postMat = new THREE.MeshStandardMaterial({ color: 0x3a2a5e, roughness: 0.45, metalness: 0.6 });
      for (const sx of [-1.12, 1.12]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.22, 3.6, 0.3), postMat);
        post.position.set(sx, 1.8, 0);
        post.castShadow = true;
        group.add(post);
        const tip = new THREE.Mesh(
          new THREE.SphereGeometry(0.16, 10, 8),
          new THREE.MeshStandardMaterial({ color: 0xb26bff, emissive: 0x7b2ff7, emissiveIntensity: 1.8 }),
        );
        tip.position.set(sx, 3.72, 0);
        group.add(tip);
      }
      const panel = new THREE.Group();
      const slab = new THREE.Mesh(
        new THREE.BoxGeometry(2.1, 1.35, 0.14),
        new THREE.MeshStandardMaterial({ color: 0x7b2ff7, transparent: true, opacity: 0.55, emissive: 0x7b2ff7, emissiveIntensity: 0.9, roughness: 0.2 }),
      );
      slab.castShadow = true;
      panel.add(slab);
      for (let i = -2; i <= 2; i++) {
        const bar = new THREE.Mesh(
          new THREE.BoxGeometry(0.09, 1.35, 0.18),
          new THREE.MeshStandardMaterial({ color: 0xe6ccff, emissive: 0xb26bff, emissiveIntensity: 1.6 }),
        );
        bar.position.x = i * 0.42;
        panel.add(bar);
      }
      panel.position.y = 2.6;
      group.add(panel);
      o.parts.panel = panel;
    } else {
      // Runaway cart crossing all three lanes, wheels spinning, beacon flashing.
      const color = TRAIN_COLORS[o.colorIdx] ?? "#ffc531";
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(2.0, 1.7, 1.7),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.4, metalness: 0.3, emissive: new THREE.Color(color), emissiveIntensity: 0.18 }),
      );
      body.position.y = 1.35;
      body.castShadow = true;
      group.add(body);
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(1.9, 1.6),
        new THREE.MeshStandardMaterial({ map: stripesTexture("#ffc531", "#1b1035"), roughness: 0.55 }),
      );
      face.position.set(0, 1.35, 0.87);
      group.add(face);
      const wheelMat = new THREE.MeshStandardMaterial({ color: 0x140a2a, roughness: 0.5, metalness: 0.6 });
      const wheels: THREE.Mesh[] = [];
      for (const wx of [-0.75, 0.75]) {
        for (const wz of [-0.6, 0.6]) {
          const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.22, 14), wheelMat);
          wheel.rotation.x = Math.PI / 2;
          wheel.position.set(wx, 0.42, wz);
          group.add(wheel);
          wheels.push(wheel);
        }
      }
      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 12, 10),
        new THREE.MeshStandardMaterial({ color: 0xff4fa3, emissive: 0xb3125e, emissiveIntensity: 2 }),
      );
      beacon.position.y = 2.5;
      group.add(beacon);
      o.parts.beacon = beacon;
      o.parts.body = body;
      wheels.forEach((w, i) => { o.parts[`wheel${i}`] = w; });
    }
    group.position.x = LANE_X[o.lane + 1]!;
    return group;
  }

  /* Animated-obstacle motion (formulas shared with collision above). */
  private hammerSwing(o: Obstacle): number {
    return hammerSwingAt(o.dist, this.elapsed);
  }
  private gatePanelY(o: Obstacle): number {
    return gatePanelYAt(o.dist, this.elapsed);
  }
  private cartX(o: Obstacle): number {
    return cartXAt(o.dist, this.elapsed);
  }

  private makePowerMesh(item: PowerItem): THREE.Group {
    const def = POWER_DEFS[item.type];
    const group = new THREE.Group();
    const coreMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(def.color), emissive: new THREE.Color(def.color),
      emissiveIntensity: 0.85, roughness: 0.25, metalness: 0.2,
    });
    let core: THREE.Mesh;
    if (item.type === "rope") core = new THREE.Mesh(new THREE.TorusKnotGeometry(0.3, 0.11, 48, 10), coreMat);
    else if (item.type === "boost") core = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.95, 6), coreMat);
    else if (item.type === "shield") core = new THREE.Mesh(new THREE.SphereGeometry(0.46, 16, 12), coreMat);
    else if (item.type === "magnet") core = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.16, 10, 22, Math.PI * 1.35), coreMat);
    else if (item.type === "freeze") core = new THREE.Mesh(new THREE.OctahedronGeometry(0.55), coreMat);
    else core = new THREE.Mesh(new THREE.ConeGeometry(0.5, 0.8, 4), coreMat);
    if (item.type === "boost") core.rotation.x = -Math.PI / 2.4;
    core.castShadow = true;
    group.add(core);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.72, 0.055, 8, 28),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: new THREE.Color(def.color), emissiveIntensity: 1.2, roughness: 0.3 }),
    );
    ring.rotation.x = Math.PI / 2.6;
    group.add(ring);
    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.85, 16, 12),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(def.color), transparent: true, opacity: 0.16, depthWrite: false }),
    );
    group.add(halo);
    group.position.set(LANE_X[item.lane + 1]!, 1.35, 0);
    return group;
  }

  private burst(x: number, y: number, z: number, color: number) {
    const count = 16;
    const positions = new Float32Array(count * 3);
    const vel = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
      vel[i * 3] = (Math.random() - 0.5) * 3.4;
      vel[i * 3 + 1] = Math.random() * 3.2;
      vel[i * 3 + 2] = (Math.random() - 0.5) * 3.4;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const points = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ color, size: 0.14, transparent: true, opacity: 0.95, depthWrite: false }),
    );
    this.scene.add(points);
    this.particles.push({ points, vel, life: 0.55 });
  }

  /* -------- per-frame -------- */
  private update(dt: number) {
    if (this.state !== "paused") this.elapsed += dt;
    const running = this.state === "running";
    const scrollDist = this.state === "menu" ? this.menuScroll : this.distance;

    if (this.state === "menu") {
      this.menuScroll += dt * 6.5;
      this.runPhase += dt * 9;
      animateRunner(this.player, this.runPhase, { airborne: false, sliding: false, idle: false });
      this.player.group.position.set(0, 0.1, 0);
    } else if (this.state === "ready") {
      this.runPhase += dt * 5;
      animateRunner(this.player, this.runPhase, { airborne: false, sliding: false, idle: true });
      this.player.group.position.set(this.playerX, 0.1, 0);
    } else if (running || this.state === "finished") {
      // pose at frame start, for the swept collision check
      const prevPose: PlayerPose = {
        x: this.playerX,
        y: this.playerY,
        dist: this.distance,
        sliding: this.slideT > 0 && this.playerY <= 0.05,
      };
      const prevElapsed = this.elapsed - dt;
      const base =
        this.mode === "race"
          ? 14.5 + Math.min(9.5, (this.distance / this.raceLength) * 11)
          : 13.5 + Math.min(12, this.distance / 160);
      const stumbleFactor = this.stumbleT > 0 ? 0.38 + (1 - this.stumbleT / 1.6) * 0.62 : 1;
      let powerFactor = 1;
      if (this.boostT > 0) powerFactor *= 1.45;
      if (this.ropePullT > 0) powerFactor *= 1.32;
      if (this.ropeSlowT > 0) powerFactor *= 0.45;
      if (this.freezeT > 0) powerFactor *= 0.3;
      const target = this.state === "finished" ? 4 : base * stumbleFactor * powerFactor;
      const snappy = this.stumbleT > 0 || this.freezeT > 0 || this.ropeSlowT > 0 || this.boostT > 0 || this.ropePullT > 0;
      this.speed += (target - this.speed) * Math.min(1, dt * (snappy ? 5 : 1.6));
      this.distance += this.speed * dt;
      this.runPhase += dt * (7 + this.speed * 0.55);
      if (this.stumbleT > 0) this.stumbleT -= dt;
      if (this.invulnT > 0) this.invulnT -= dt;
      if (this.slideT > 0) this.slideT -= dt;
      for (const key of ["boostT", "shieldT", "magnetT", "jumpBootsT", "freezeT", "ropeSlowT", "ropePullT", "rivalEffectT", "ropeVisualT", "powerCooldownT"] as const) {
        if (this[key] > 0) this[key] = Math.max(0, this[key] - dt);
      }
      // speed trail while boosted / rope-pulling
      this.trailT -= dt;
      if ((this.boostT > 0 || this.ropePullT > 0) && this.trailT <= 0) {
        this.trailT = 0.09;
        this.burst(this.playerX, 0.7 + this.playerY, 0.7, this.ropePullT > 0 ? 0xff4fa3 : 0xffc531);
      }

      // lane + jump physics
      const targetX = LANE_X[this.lane + 1]!;
      this.playerX += (targetX - this.playerX) * Math.min(1, dt * 11);
      if (this.playerY > 0 || this.vy > 0) {
        this.vy -= 31 * dt;
        this.playerY = Math.max(0, this.playerY + this.vy * dt);
        if (this.playerY === 0) this.vy = 0;
      }
      animateRunner(this.player, this.runPhase, {
        airborne: this.playerY > 0.05,
        sliding: this.slideT > 0 && this.playerY <= 0.05,
        idle: false,
      });
      this.player.group.position.set(this.playerX, 0.1 + this.playerY, 0);
      this.player.group.rotation.z = THREE.MathUtils.clamp((targetX - this.playerX) * -0.14, -0.3, 0.3);
      this.player.group.visible = this.invulnT <= 0 || Math.floor(performance.now() / 90) % 2 === 0;

      if (running) {
        this.generateAhead();
        this.checkCollisions(prevPose, prevElapsed);
        if (this.mode === "race" && this.distance >= this.raceLength) {
          this.distance = this.raceLength;
          this.state = "finished";
          this.events.onFinish();
        }
      }
    } else if (this.state === "crashed") {
      this.crashT += dt;
      this.speed = Math.max(0, this.speed - dt * 26);
      this.distance += this.speed * dt;
      this.player.group.rotation.x = -Math.min(1.35, this.crashT * 4.5);
      this.player.group.position.y = 0.1 + Math.max(0, 0.55 - this.crashT * 1.4);
    }

    this.syncWorld(scrollDist, dt);
    this.syncRival(dt);
    this.syncStorm(scrollDist, dt);
    this.syncPowerVisuals(dt);

    // camera
    const shake = this.shakeT > 0 ? (Math.random() - 0.5) * 0.22 * this.shakeT : 0;
    if (this.shakeT > 0) this.shakeT -= dt * 2.2;
    const camX = this.playerX * 0.45;
    this.camera.position.set(camX + shake, 5.4 + this.playerY * 0.22 + shake, 8.2);
    this.camera.lookAt(this.playerX * 0.62, 1.35, -9);

    // particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.life -= dt;
      const pos = p.points.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (let j = 0; j < pos.count; j++) {
        pos.setXYZ(
          j,
          pos.getX(j) + p.vel[j * 3]! * dt,
          pos.getY(j) + p.vel[j * 3 + 1]! * dt,
          pos.getZ(j) + p.vel[j * 3 + 2]! * dt,
        );
        p.vel[j * 3 + 1] = p.vel[j * 3 + 1]! - 7 * dt;
      }
      pos.needsUpdate = true;
      (p.points.material as THREE.PointsMaterial).opacity = Math.max(0, p.life / 0.55);
      if (p.life <= 0) {
        this.scene.remove(p.points);
        p.points.geometry.dispose();
        this.particles.splice(i, 1);
      }
    }
  }

  private syncStorm(scrollDist: number, dt: number) {
    // black clouds drifting overhead
    const cloudTotal = 200;
    for (const c of this.clouds) {
      const rel = (((c.offset - scrollDist * 0.32 - this.elapsed * c.speed * 2.2) % cloudTotal) + cloudTotal) % cloudTotal;
      c.group.position.z = 18 - rel;
    }
    // purple lightning: random strikes with a double-flash
    if (this.state !== "paused" && this.elapsed >= this.nextLightningAt) {
      this.strikeLightning();
      this.nextLightningAt = this.elapsed + 3.5 + Math.random() * 6;
    }
    if (this.lightningFlashT > 0) {
      this.lightningFlashT -= dt;
      const t = Math.max(0, this.lightningFlashT / 0.42);
      const flicker = t > 0.55 ? 1 : t > 0.38 ? 0.25 : t > 0.18 ? 0.85 : t * 2;
      this.stormLight.intensity = 5.5 * flicker;
      (this.lightningBolt.material as THREE.LineBasicMaterial).opacity = Math.min(1, flicker + 0.15);
      (this.scene.background as THREE.Color).setRGB(0.03 + 0.16 * flicker, 0.015 + 0.05 * flicker, 0.06 + 0.3 * flicker);
      if (this.lightningFlashT <= 0) {
        this.stormLight.intensity = 0;
        (this.lightningBolt.material as THREE.LineBasicMaterial).opacity = 0;
        (this.scene.background as THREE.Color).set(0x07040f);
      }
    }
    // rain falling around the track
    const pos = this.rain.geometry.getAttribute("position") as THREE.BufferAttribute;
    const fall = dt * (15 + this.speed * 0.35);
    for (let i = 0; i < pos.count; i++) {
      let y = pos.getY(i) - fall;
      let z = pos.getZ(i) + dt * this.speed * 0.55;
      if (y < 0) y = 16 + Math.random() * 2;
      if (z > 9) z = -54;
      pos.setY(i, y);
      pos.setZ(i, z);
    }
    pos.needsUpdate = true;
  }

  private syncPowerVisuals(dt: number) {
    void dt;
    const py = 1.15 + this.playerY;
    this.shieldBubble.visible = this.shieldT > 0 && this.state !== "menu";
    if (this.shieldBubble.visible) {
      this.shieldBubble.position.set(this.playerX, py, 0);
      const pulse = 1 + Math.sin(this.elapsed * 6) * 0.06;
      this.shieldBubble.scale.setScalar(pulse);
    }
    this.freezeBlock.visible = this.freezeT > 0 && this.state !== "menu";
    if (this.freezeBlock.visible) this.freezeBlock.position.set(this.playerX, 1.25 + this.playerY, 0);

    const rivalZ = this.rival.group.position.z;
    const rivalShown = this.rival.group.visible;
    this.rivalShieldBubble.visible = rivalShown && this.rivalEffectType === "shield" && this.rivalEffectT > 0;
    if (this.rivalShieldBubble.visible) this.rivalShieldBubble.position.set(this.rivalX, 1.15, rivalZ);
    this.rivalFreezeBlock.visible = rivalShown && this.rivalEffectType === "freeze" && this.rivalEffectT > 0;
    if (this.rivalFreezeBlock.visible) this.rivalFreezeBlock.position.set(this.rivalX, 1.25, rivalZ);

    // The rope: a sagging pink line from my hands to the rival, hook on them.
    const showRope = this.ropeVisualT > 0 && rivalShown && this.state !== "menu";
    this.ropeLine.visible = showRope;
    this.ropeHook.visible = showRope;
    if (showRope) {
      const from = new THREE.Vector3(this.playerX, 1.45 + this.playerY, 0);
      const to = new THREE.Vector3(this.rivalX, 1.45, rivalZ);
      const pos = this.ropeLine.geometry.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const t = i / (pos.count - 1);
        const sag = Math.sin(t * Math.PI) * -0.55 + Math.sin(this.elapsed * 22 + t * 9) * 0.05;
        pos.setXYZ(
          i,
          from.x + (to.x - from.x) * t,
          from.y + (to.y - from.y) * t + sag,
          from.z + (to.z - from.z) * t,
        );
      }
      pos.needsUpdate = true;
      this.ropeHook.position.copy(to);
      this.ropeHook.rotation.z += dt * 6;
      if (Math.random() < 0.35) this.burst(to.x, to.y, to.z, 0xff4fa3);
    }
  }

  private syncWorld(scrollDist: number, dt: number) {
    // sleepers
    const rows = 64;
    const spacing = 2.4;
    const total = rows * spacing;
    let idx = 0;
    for (let i = 0; i < rows; i++) {
      const rel = (((i * spacing - scrollDist) % total) + total) % total;
      const z = 9 - rel;
      for (const lx of LANE_X) {
        this.dummy.position.set(lx, 0.1, z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.sleepers.setMatrixAt(idx++, this.dummy.matrix);
      }
    }
    this.sleepers.instanceMatrix.needsUpdate = true;

    const cityTotal = 34 * 13;
    for (const b of this.buildings) {
      const rel = (((b.offset - scrollDist * 0.92) % cityTotal) + cityTotal) % cityTotal;
      b.mesh.position.z = 16 - rel;
    }
    const lampTotal = 16 * 22;
    for (const l of this.lamps) {
      const rel = (((l.offset - scrollDist) % lampTotal) + lampTotal) % lampTotal;
      l.group.position.z = 10 - rel;
    }

    if (this.state === "menu") return;

    // arches
    this.startArch.position.z = -(0 - this.distance) + 0;
    this.startArch.visible = this.distance < 30;
    if (this.mode === "race") {
      this.finishArch.position.z = -(this.raceLength - this.distance);
      this.finishArch.visible = this.raceLength - this.distance < VIEW_AHEAD;
    }

    // obstacles: spawn meshes ahead, drop behind
    for (const o of this.obstacles) {
      const ahead = o.dist - this.distance;
      if (!o.mesh && ahead < VIEW_AHEAD && ahead > -o.length - 14) {
        o.mesh = this.makeObstacleMesh(o);
        this.worldGroup.add(o.mesh);
      }
      if (o.mesh) {
        o.mesh.position.z = o.type === "train" ? -(ahead + o.length / 2) : -ahead;
        this.animateObstacle(o, dt);
        if (ahead < -o.length - 16) {
          this.worldGroup.remove(o.mesh);
          o.mesh = null;
          o.resolved = true;
        }
      }
    }
    this.obstacles = this.obstacles.filter((o) => o.dist + o.length > this.distance - 20);

    for (const c of this.coinItems) {
      const ahead = c.dist - this.distance;
      if (!c.mesh && !c.taken && ahead < VIEW_AHEAD && ahead > -8) {
        c.mesh = new THREE.Mesh(this.coinGeo, this.coinMat);
        c.mesh.rotation.x = Math.PI / 2;
        c.mesh.castShadow = true;
        this.worldGroup.add(c.mesh);
      }
      if (c.mesh) {
        let cx = LANE_X[c.lane + 1]!;
        let cy = c.y + Math.sin(this.elapsed * 3.6 + c.dist) * 0.07;
        if (this.magnetT > 0 && ahead > -1 && ahead < 9) {
          const pull = 1 - ahead / 9;
          cx += (this.playerX - cx) * pull * 0.85;
          cy += (1.15 + this.playerY - cy) * pull * 0.85;
        }
        c.mesh.position.set(cx, cy, -ahead);
        c.mesh.rotation.z += dt * 4.5;
        if (ahead < -9 || c.taken) {
          this.worldGroup.remove(c.mesh);
          c.mesh = null;
        }
      }
    }
    this.coinItems = this.coinItems.filter((c) => c.dist > this.distance - 12 && !c.taken);

    // power orbs: spin, bob, glow
    for (const item of this.powerItems) {
      const ahead = item.dist - this.distance;
      if (!item.mesh && !item.taken && ahead < VIEW_AHEAD && ahead > -8) {
        item.mesh = this.makePowerMesh(item);
        this.worldGroup.add(item.mesh);
      }
      if (item.mesh) {
        item.mesh.position.set(
          LANE_X[item.lane + 1]!,
          1.35 + Math.sin(this.elapsed * 3.2 + item.dist) * 0.18,
          -ahead,
        );
        item.mesh.rotation.y += dt * 3.4;
        const pulse = 1 + Math.sin(this.elapsed * 5 + item.dist) * 0.1;
        item.mesh.scale.setScalar(pulse);
        if (ahead < -9 || item.taken) {
          this.worldGroup.remove(item.mesh);
          item.mesh = null;
        }
      }
    }
    this.powerItems = this.powerItems.filter((item) => item.dist > this.distance - 12 && !item.taken);
  }

  private animateObstacle(o: Obstacle, dt: number) {
    if (!o.mesh) return;
    const t = this.elapsed;
    const phase = o.dist * 0.37;
    if (o.type === "barrier") {
      // bobbing board + blinking warning lamp
      if (o.parts.board) {
        o.parts.board.position.y = 0.62 + Math.abs(Math.sin(t * 3.4 + phase)) * 0.16;
        o.parts.board.rotation.z = Math.sin(t * 3.4 + phase) * 0.05;
      }
      if (o.parts.lamp) o.parts.lamp.scale.setScalar(Math.sin(t * 9 + phase) > 0 ? 1.45 : 0.75);
    } else if (o.type === "sign") {
      // spinning sign board + bouncing arrow
      if (o.parts.board) o.parts.board.rotation.y = Math.sin(t * 2.6 + phase) * 0.55;
      if (o.parts.arrow) {
        o.parts.arrow.position.y = 1.28 + Math.abs(Math.sin(t * 4.2 + phase)) * 0.22;
        o.parts.arrow.rotation.y += dt * 5;
      }
    } else if (o.type === "train") {
      if (o.parts.beacon) {
        o.parts.beacon.rotation.y += dt * 9;
        o.parts.beacon.scale.setScalar(Math.sin(t * 10 + phase) > 0 ? 1.3 : 0.8);
      }
      if (o.parts.body) o.parts.body.position.y = 1.85 + Math.sin(t * 26 + phase) * 0.015;
    } else if (o.type === "hammer") {
      if (o.parts.pivot) o.parts.pivot.rotation.z = this.hammerSwing(o);
    } else if (o.type === "gate") {
      if (o.parts.panel) o.parts.panel.position.y = this.gatePanelY(o);
    } else if (o.type === "cart") {
      o.mesh.position.x = this.cartX(o);
      const dir = Math.cos(t * 0.95 + o.dist * 0.29) >= 0 ? 1 : -1;
      if (o.parts.body) o.parts.body.rotation.z = dir * 0.05;
      if (o.parts.beacon) o.parts.beacon.scale.setScalar(Math.sin(t * 11 + phase) > 0 ? 1.5 : 0.7);
      for (let i = 0; i < 4; i++) {
        const wheel = o.parts[`wheel${i}`];
        if (wheel) wheel.rotation.y += dt * 7 * dir;
      }
    }
  }

  private syncRival(dt: number) {
    if (!this.rivalVisible) return;
    const gap = this.rivalDist - this.distance;
    const targetX = LANE_X[this.rivalLane + 1]!;
    this.rivalX += (targetX - this.rivalX) * Math.min(1, dt * 7);
    const z = THREE.MathUtils.clamp(-gap, -46, 9);
    const show = gap > -14 && gap < 60 && this.state !== "menu";
    this.rival.group.visible = show;
    this.rivalMarker.visible = show;
    if (!show) return;
    const moving = this.state === "running" || this.state === "finished";
    this.rivalPhase += dt * (moving ? 13 : 5);
    animateRunner(this.rival, this.rivalPhase, { airborne: false, sliding: false, idle: !moving });
    this.rival.group.position.set(this.rivalX, 0.1, z);
    this.rival.group.rotation.y = 0;
    this.rivalMarker.position.set(this.rivalX, 2.85 + Math.sin(performance.now() / 240) * 0.14, z);
    this.rivalMarker.rotation.y += dt * 3;
  }

  private checkCollisions(prevPose: PlayerPose, prevElapsed: number) {
    // power orbs (one held at a time; extra orbs wait for you)
    for (const item of this.powerItems) {
      if (item.taken || this.heldPower) continue;
      if (Math.abs(item.dist - this.distance) < 1.15 && Math.abs(LANE_X[item.lane + 1]! - this.playerX) < 1.1) {
        item.taken = true;
        this.heldPower = item.type;
        this.burst(this.playerX, 1.7, -0.4, new THREE.Color(POWER_DEFS[item.type].color).getHex());
        sfx.powerPickup();
        this.events.onPowerPickup(item.type);
      }
    }
    // coins (magnet pulls them in from any lane)
    for (const c of this.coinItems) {
      if (c.taken) continue;
      const magnetGrab = this.magnetT > 0 && Math.abs(c.dist - this.distance) < 2.4;
      if (magnetGrab || (Math.abs(c.dist - this.distance) < 1.05 && Math.abs(LANE_X[c.lane + 1]! - this.playerX) < 1.05)) {
        if (magnetGrab || Math.abs(this.playerY + 1.0 - c.y) < 1.25) {
          c.taken = true;
          this.coins += 1;
          this.burst(this.playerX, c.y + 0.4, -0.4, 0xffc531);
          sfx.coin();
          this.events.onCoin(this.coins);
        }
      }
    }
    if (this.invulnT > 0) return;
    const pose: PlayerPose = {
      x: this.playerX,
      y: this.playerY,
      dist: this.distance,
      sliding: this.slideT > 0 && this.playerY <= 0.05,
    };
    for (const o of this.obstacles) {
      if (o.resolved) continue;
      // broad phase: only obstacles the swept path can actually reach
      if (o.dist > pose.dist + 1.6) continue;
      if (o.dist + o.length < prevPose.dist - 1.6) continue;
      if (sweptObstacleHit(o, prevPose, pose, prevElapsed, this.elapsed)) {
        o.resolved = true;
        this.handleHit();
        return;
      }
    }
  }

  private handleHit() {
    if (this.shieldT > 0) {
      // Shield eats the hit.
      this.shieldT = 0;
      this.invulnT = 1.6;
      this.burst(this.playerX, 1.4, -0.5, 0x3fe0d4);
      sfx.shieldBreak();
      this.events.onShieldBreak();
      return;
    }
    this.shakeT = 1;
    this.burst(this.playerX, 1.1, -0.6, 0xff5a3c);
    if (this.mode === "race") {
      this.stumbleT = 1.6;
      this.invulnT = 1.5;
      this.speed *= 0.35;
      sfx.stumble();
      this.events.onStumble();
    } else {
      this.state = "crashed";
      this.crashT = 0;
      sfx.crash();
      this.events.onCrash();
    }
  }
}
