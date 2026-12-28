import * as THREE from "three";
import { skinById, type Skin } from "./skins";

export type MoveDir = "left" | "right" | "jump" | "slide";
export type RunMode = "endless" | "race";

export interface EngineEvents {
  onCoin: (total: number) => void;
  onCrash: () => void;
  onStumble: () => void;
  onFinish: () => void;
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
type ObstacleType = "barrier" | "sign" | "train";
interface Obstacle {
  dist: number;
  lane: number;
  type: ObstacleType;
  length: number;
  colorIdx: number;
  mesh: THREE.Group | null;
  resolved: boolean;
}
interface CoinItem {
  dist: number;
  lane: number;
  y: number;
  taken: boolean;
  mesh: THREE.Mesh | null;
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
  private seed = 1;
  private rng: () => number = mulberry32(1);
  private nextRowAt = 70;
  private obstacles: Obstacle[] = [];
  private coinItems: CoinItem[] = [];
  private worldGroup = new THREE.Group();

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

    this.scene.background = new THREE.Color(0x8fd3f4);
    this.scene.fog = new THREE.Fog(0x8fd3f4, 55, 165);
    this.camera = new THREE.PerspectiveCamera(62, 1, 0.1, 320);

    const sun = new THREE.DirectionalLight(0xfff2d9, 2.6);
    sun.position.set(14, 26, 10);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = -16;
    sun.shadow.camera.right = 16;
    sun.shadow.camera.top = 20;
    sun.shadow.camera.bottom = -30;
    sun.shadow.camera.far = 80;
    this.scene.add(sun);
    this.scene.add(new THREE.HemisphereLight(0xbfe9ff, 0x4a5a48, 0.95));
    const rim = new THREE.DirectionalLight(0xffffff, 0.5);
    rim.position.set(-8, 10, -20);
    this.scene.add(rim);

    this.buildTrack();
    this.sleepers = this.buildSleepers();
    this.buildCity();
    this.scene.add(this.worldGroup);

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
      new THREE.MeshStandardMaterial({ color: 0x5b6b7a, roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, -0.06, -150);
    ground.receiveShadow = true;
    this.scene.add(ground);

    const ballast = new THREE.Mesh(
      new THREE.BoxGeometry(10.6, 0.14, 420),
      new THREE.MeshStandardMaterial({ color: 0x39434f, roughness: 1 }),
    );
    ballast.position.set(0, 0, -150);
    ballast.receiveShadow = true;
    this.scene.add(ballast);

    const railMat = new THREE.MeshStandardMaterial({ color: 0xd7dee6, roughness: 0.22, metalness: 0.95 });
    for (const lx of LANE_X) {
      for (const off of [-0.72, 0.72]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 420), railMat);
        rail.position.set(lx + off, 0.14, -150);
        this.scene.add(rail);
      }
      const bed = new THREE.Mesh(
        new THREE.BoxGeometry(2.05, 0.05, 420),
        new THREE.MeshStandardMaterial({ color: 0x2c333d, roughness: 1 }),
      );
      bed.position.set(lx, 0.08, -150);
      bed.receiveShadow = true;
      this.scene.add(bed);
    }
    // side platforms with safety line
    for (const side of [-1, 1]) {
      const platform = new THREE.Mesh(
        new THREE.BoxGeometry(3.4, 0.55, 420),
        new THREE.MeshStandardMaterial({ color: 0x9aa7b4, roughness: 0.9 }),
      );
      platform.position.set(side * 7.1, 0.27, -150);
      platform.receiveShadow = true;
      this.scene.add(platform);
      const line = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.03, 420),
        new THREE.MeshStandardMaterial({ color: 0xffc531, roughness: 0.7 }),
      );
      line.position.set(side * 5.75, 0.56, -150);
      this.scene.add(line);
      const wall = new THREE.Mesh(
        new THREE.BoxGeometry(0.5, 2.2, 420),
        new THREE.MeshStandardMaterial({ color: 0x2a7f8c, roughness: 0.85 }),
      );
      wall.position.set(side * 9.1, 1.1, -150);
      this.scene.add(wall);
    }
  }

  private buildSleepers(): THREE.InstancedMesh {
    const geo = new THREE.BoxGeometry(1.95, 0.09, 0.42);
    const material = new THREE.MeshStandardMaterial({ color: 0x5a4230, roughness: 1 });
    const rows = 64;
    const mesh = new THREE.InstancedMesh(geo, material, rows * 3);
    mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  private buildCity() {
    const rng = mulberry32(4242);
    const palette = [0xf2c49b, 0xa8d8ea, 0xf6e3b4, 0xd9b8e6, 0xa9dfbf, 0xf5b7b1, 0xaed6f1, 0xf9e79f];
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
      g.fillStyle = "rgba(20,33,61,0.75)";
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
        new THREE.MeshStandardMaterial({ color: 0x2c3e50, roughness: 0.5, metalness: 0.6 }),
      );
      pole.position.y = 2.3;
      group.add(pole);
      const lampBall = new THREE.Mesh(
        new THREE.SphereGeometry(0.24, 14, 12),
        new THREE.MeshStandardMaterial({ color: 0xfff3b0, emissive: 0xffd34d, emissiveIntensity: 0.7 }),
      );
      lampBall.position.y = 4.7;
      group.add(lampBall);
      group.position.x = side * 5.9;
      group.position.y = 0.55;
      this.scene.add(group);
      this.lamps.push({ group, offset: i * 22, side });
    }
  }

  private buildArch(finish: boolean): THREE.Group {
    const group = new THREE.Group();
    const postMat = new THREE.MeshStandardMaterial({ color: finish ? 0x14213d : 0x0a8a90, roughness: 0.5 });
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 5.6, 12), postMat);
      post.position.set(side * 5.1, 2.8, 0);
      post.castShadow = true;
      group.add(post);
      const ball = new THREE.Mesh(
        new THREE.SphereGeometry(0.42, 16, 12),
        new THREE.MeshStandardMaterial({ color: finish ? 0xffc531 : 0xff5a3c, roughness: 0.35 }),
      );
      ball.position.set(side * 5.1, 5.85, 0);
      group.add(ball);
    }
    const banner = new THREE.Mesh(
      new THREE.BoxGeometry(10.6, 1.15, 0.24),
      new THREE.MeshStandardMaterial({
        map: finish ? checkerTexture() : stripesTexture("#0fb5ba", "#ffffff"),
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

  toMenu() {
    this.state = "menu";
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
    this.seed = seed;
    this.raceLength = raceLength;
    this.rng = mulberry32(seed);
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
        this.vy = 11.5;
        this.slideT = 0;
        sfx.jump();
      }
    } else if (dir === "slide") {
      if (this.playerY > 0.05) this.vy = Math.min(this.vy, -16);
      this.slideT = 0.68;
      sfx.slide();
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
    this.obstacles = [];
    this.coinItems = [];
  }

  private generateAhead() {
    const limit = this.mode === "race" ? this.raceLength - 35 : this.distance + 260;
    while (this.nextRowAt < Math.min(limit, this.distance + 260)) {
      this.generateRow(this.nextRowAt);
      const difficulty = Math.min(1, this.nextRowAt / 1400);
      this.nextRowAt += 21 - difficulty * 5 + this.rng() * 7;
    }
  }

  private generateRow(at: number) {
    const rng = this.rng;
    const lanes = [-1, 0, 1];
    const shuffled = [...lanes].sort(() => rng() - 0.5);
    const roll = rng();
    const difficulty = Math.min(1, at / 1400);
    let freeLane = shuffled[0]!;

    if (roll < 0.3) {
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
        });
      }
      freeLane = shuffled[count] ?? 0;
      this.nextRowAt = Math.max(this.nextRowAt, at + 16);
    } else if (roll < 0.58) {
      // barriers to jump (1-3 lanes)
      const count = rng() < 0.4 ? 3 : rng() < 0.6 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        this.obstacles.push({ dist: at, lane: shuffled[i]!, type: "barrier", length: 0.6, colorIdx: 0, mesh: null, resolved: false });
      }
      freeLane = shuffled[count] ?? shuffled[0]!;
      if (rng() < 0.55) this.coinArc(at, shuffled[0]!);
    } else if (roll < 0.82) {
      // overhead signs to slide under (1-3 lanes)
      const count = rng() < 0.4 ? 3 : rng() < 0.6 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        this.obstacles.push({ dist: at, lane: shuffled[i]!, type: "sign", length: 0.6, colorIdx: 0, mesh: null, resolved: false });
      }
      freeLane = shuffled[count] ?? shuffled[0]!;
    } else {
      // mixed: barrier + sign, one lane free
      this.obstacles.push({ dist: at, lane: shuffled[0]!, type: "barrier", length: 0.6, colorIdx: 0, mesh: null, resolved: false });
      this.obstacles.push({ dist: at, lane: shuffled[1]!, type: "sign", length: 0.6, colorIdx: 0, mesh: null, resolved: false });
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
    } else {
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
      // side windows stripe
      const winMat = new THREE.MeshStandardMaterial({ color: 0x14213d, roughness: 0.2, metalness: 0.4 });
      for (const s of [-1, 1]) {
        const win = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.7, o.length - 2.4), winMat);
        win.position.set(s * 1.04, 2.45, 0);
        group.add(win);
      }
    }
    group.position.x = LANE_X[o.lane + 1]!;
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
      const base =
        this.mode === "race"
          ? 14.5 + Math.min(9.5, (this.distance / this.raceLength) * 11)
          : 13.5 + Math.min(12, this.distance / 160);
      const stumbleFactor = this.stumbleT > 0 ? 0.38 + (1 - this.stumbleT / 1.6) * 0.62 : 1;
      const target = this.state === "finished" ? 4 : base * stumbleFactor;
      this.speed += (target - this.speed) * Math.min(1, dt * (this.stumbleT > 0 ? 6 : 1.6));
      this.distance += this.speed * dt;
      this.runPhase += dt * (7 + this.speed * 0.55);
      if (this.stumbleT > 0) this.stumbleT -= dt;
      if (this.invulnT > 0) this.invulnT -= dt;
      if (this.slideT > 0) this.slideT -= dt;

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
        this.checkCollisions();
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
        c.mesh.position.set(LANE_X[c.lane + 1]!, c.y + Math.sin(performance.now() / 280 + c.dist) * 0.07, -ahead);
        c.mesh.rotation.z += dt * 4.5;
        if (ahead < -9 || c.taken) {
          this.worldGroup.remove(c.mesh);
          c.mesh = null;
        }
      }
    }
    this.coinItems = this.coinItems.filter((c) => c.dist > this.distance - 12 && !c.taken);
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

  private checkCollisions() {
    // coins
    for (const c of this.coinItems) {
      if (c.taken) continue;
      if (Math.abs(c.dist - this.distance) < 1.05 && Math.abs(LANE_X[c.lane + 1]! - this.playerX) < 1.05) {
        if (Math.abs(this.playerY + 1.0 - c.y) < 1.25) {
          c.taken = true;
          this.coins += 1;
          this.burst(this.playerX, c.y + 0.4, -0.4, 0xffc531);
          sfx.coin();
          this.events.onCoin(this.coins);
        }
      }
    }
    if (this.invulnT > 0) return;
    for (const o of this.obstacles) {
      if (o.resolved) continue;
      const laneClose = Math.abs(LANE_X[o.lane + 1]! - this.playerX) < 1.12;
      if (!laneClose) continue;
      let hit = false;
      if (o.type === "barrier") {
        if (Math.abs(o.dist - this.distance) < 0.75 && this.playerY < 0.85) hit = true;
      } else if (o.type === "sign") {
        if (Math.abs(o.dist - this.distance) < 0.75 && this.slideT <= 0) hit = true;
      } else {
        if (this.distance > o.dist - 0.55 && this.distance < o.dist + o.length) hit = true;
      }
      if (hit) {
        o.resolved = true;
        this.handleHit();
        return;
      }
    }
  }

  private handleHit() {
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
