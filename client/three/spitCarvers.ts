import * as THREE from 'three';
import { createToonMaterial } from './materials';

/*
 * A crew of tiny shawarma cooks who parade around the inside edge of the board,
 * march up the rotisserie pedestal, carve meat off the giant center spit, and
 * munch their pita on the way back. Purely cosmetic: every browser runs its own crew.
 *
 * Positions are polar around the spit. Azimuth 0 points at +Z (toward the default
 * camera) and grows toward +X, so x = r * sin(azimuth) and z = r * cos(azimuth).
 */

const TAU = Math.PI * 2;

/** Plaza floor height (PLAZA_TOP_Y in boardMesh.ts). */
const FLOOR_Y = 0.05;

/**
 * Parade lanes: rounded squares (|x|^n + |z|^n = halfSize^n) hugging the inner edge of
 * the tile ring, outside the card decks, the garlic pot, and the dice landing zone.
 */
const LANE_HALF_SIZES = [5.55, 5.95, 6.35];
const LANE_POWER = 6;
/** How far past the inner and outer lanes still counts as lane traffic. */
const LANE_BAND_MARGIN = 0.3;

/**
 * Straight paths from the lanes to the spit that miss the dice, card decks, garlic pot,
 * and the grill heaters on the +/-X sides of the spit.
 */
const CARVE_SPOT_AZIMUTHS = [-0.46, 0.8, 2.75, -2.8];
/**
 * Distance from the spit axis where a cook stands on the drip tray to carve. Tuned with
 * CREW_SCALE so the knife tip sweeps down the meat cone's surface.
 */
const CARVE_RADIUS = 0.98;
const MAX_CARVERS = 4;
/** Cooks only claim a spot coming up within this much azimuth, so spots aren't hogged. */
const RESERVE_REACH = 1.3;

/**
 * Walkable surface of the rotisserie pedestal, outermost step first. Mirrors the stone
 * base (an octagon), trim rim, and drip tray built in ShawarmolyBoard.buildCenterPlaza.
 */
interface Ramp {
  outer: number;
  inner: number;
  yOuter: number;
  yInner: number;
  hop: number;
  octagonal: boolean;
}
const PEDESTAL_RAMPS: Ramp[] = [
  { outer: 2.65, inner: 2.35, yOuter: FLOOR_Y, yInner: 0.34, hop: 0.03, octagonal: true },
  { outer: 2.14, inner: 1.96, yOuter: 0.34, yInner: 0.54, hop: 0.1, octagonal: false },
  { outer: 1.38, inner: 1.3, yOuter: 0.54, yInner: 0.63, hop: 0.07, octagonal: false },
];
const OCTAGON_SIDE = Math.PI / 4;

const CREW_SIZE = 6;
/** Model scale: about 0.65 tall, just under a player token. */
const CREW_SCALE = 1.25;
const WALK_SPEED_MIN = 0.4;
const WALK_SPEED_MAX = 0.52;
/** Cooks hurry a little when heading to or from the spit. */
const MISSION_SPEED = 1.5;
/** Leg-cycle radians per world unit walked. */
const GAIT_PER_UNIT = 26;
const TURN_RATE = 8;
const STROLL_MIN = 2;
const STROLL_MAX = 6;

const STROKES_MIN = 20;
const STROKES_MAX = 30;
const STROKE_SECONDS = 0.62;
/** Point in each stroke (0..1) where the blade bites the meat and shavings fly. */
const CHOP_MOMENT = 0.7;
/** Knife-arm pitch: raised up the meat cone, and at the bottom of the chop. */
const KNIFE_HIGH = -2.55;
const KNIFE_LOW = -1.5;
/** Wrist pitch while walking, so the knife points forward instead of into the floor. */
const KNIFE_CARRY = -1.45;

const BITE_SECONDS = 0.7;
const BITE_GAP = 0.9;

/** Single-file spacing between cooks on the same lane. */
const FOLLOW_GAP = 0.5;
/** How close a walking cook gets to someone crossing its lane before stopping. */
const GIVE_WAY_GAP = 0.45;
/** Free space needed around a crossing path before a cook starts across. */
const CROSSING_CLEARANCE = 0.55;

const SHAVING_POOL = 36;
const SHAVINGS_PER_CHOP = 3;
const GRAVITY = 4.2;
const SHAVING_REST = 1.4;
const SHAVING_FADE = 0.5;

const JACKET = 0xf8fafc;
const PANTS = 0x334155;
const SHOE = 0x1f1a17;
const EYE = 0x1e1b18;
const KNIFE_HANDLE = 0x4b2816;
const PITA = 0xf3c677;
const MEAT_COLORS = [0x92400e, 0xb45309, 0x9a3412];

interface Outfit {
  apron: number;
  skin: number;
  mustache: number;
  hat: 'toque' | 'tembel';
  hatColor: number;
}

const OUTFITS: Outfit[] = [
  { apron: 0xef4444, skin: 0xf2c79e, mustache: 0x2b1b12, hat: 'toque', hatColor: 0xffffff },
  { apron: 0x0ea5e9, skin: 0xc68a55, mustache: 0x111111, hat: 'tembel', hatColor: 0x1d4ed8 },
  { apron: 0xf59e0b, skin: 0xe0ac7e, mustache: 0x3f2a1d, hat: 'toque', hatColor: 0xffffff },
  { apron: 0x22c55e, skin: 0xb97a4a, mustache: 0x1c1917, hat: 'tembel', hatColor: 0xa3a26b },
  { apron: 0xa855f7, skin: 0xf2c79e, mustache: 0x7c2d12, hat: 'toque', hatColor: 0xffffff },
  { apron: 0x14b8a6, skin: 0xd9a066, mustache: 0x2b1b12, hat: 'tembel', hatColor: 0x2563eb },
];

type CarverState = 'stroll' | 'toSpot' | 'approach' | 'carve' | 'retreat';

interface Carver {
  root: THREE.Group;
  body: THREE.Group;
  /** [right, left] leg pivots at the hips. */
  legs: [THREE.Group, THREE.Group];
  knifeArm: THREE.Group;
  wrist: THREE.Group;
  knifeTip: THREE.Object3D;
  pitaArm: THREE.Group;
  pita: THREE.Group;
  lane: number;
  speed: number;
  azimuth: number;
  radius: number;
  yaw: number;
  desiredYaw: number;
  state: CarverState;
  /** Wanted to move this frame but held still for traffic. */
  waiting: boolean;
  moving: boolean;
  strollTimer: number;
  /** Index into spots, or -1. */
  spot: number;
  strokesLeft: number;
  strokeT: number;
  gait: number;
  stride: number;
  bitesLeft: number;
  biteT: number;
  biteTimer: number;
}

interface CarveSpot {
  azimuth: number;
  occupant: Carver | null;
  /** Radial extent of lane traffic along this spot's path. */
  bandInner: number;
  bandOuter: number;
}

interface Shaving {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  spin: THREE.Vector3;
  /** Seconds since landing, or -1 while airborne. */
  restTime: number;
  active: boolean;
}

function wrapAngle(angle: number): number {
  const r = angle % TAU;
  return r < 0 ? r + TAU : r;
}

/** How far `to` lies ahead of `from` when walking toward increasing azimuth. */
function angleAhead(from: number, to: number): number {
  return wrapAngle(to - from);
}

function turnToward(current: number, target: number, maxStep: number): number {
  let diff = (target - current) % TAU;
  if (diff > Math.PI) diff -= TAU;
  if (diff < -Math.PI) diff += TAU;
  return current + Math.max(-maxStep, Math.min(maxStep, diff));
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function laneRadius(halfSize: number, azimuth: number): number {
  const s = Math.abs(Math.sin(azimuth)) ** LANE_POWER;
  const c = Math.abs(Math.cos(azimuth)) ** LANE_POWER;
  return halfSize / (s + c) ** (1 / LANE_POWER);
}

function lanePoint(halfSize: number, azimuth: number): [number, number] {
  const r = laneRadius(halfSize, azimuth);
  return [r * Math.sin(azimuth), r * Math.cos(azimuth)];
}

/** World units travelled along a lane per radian of azimuth. */
function laneArcRate(halfSize: number, azimuth: number): number {
  const eps = 1e-3;
  const [x0, z0] = lanePoint(halfSize, azimuth);
  const [x1, z1] = lanePoint(halfSize, azimuth + eps);
  return Math.hypot(x1 - x0, z1 - z0) / eps;
}

function laneTangentYaw(halfSize: number, azimuth: number): number {
  const [x0, z0] = lanePoint(halfSize, azimuth);
  const [x1, z1] = lanePoint(halfSize, azimuth + 1e-3);
  return Math.atan2(x1 - x0, z1 - z0);
}

/** Boundary radius of the octagonal pedestal base relative to its corner radius. */
function octagonRadiusScale(azimuth: number): number {
  const local = wrapAngle(azimuth) % OCTAGON_SIDE;
  return Math.cos(OCTAGON_SIDE / 2) / Math.cos(local - OCTAGON_SIDE / 2);
}

/** Height a cook stands at, including a little hop up each pedestal step. */
function surfaceHeight(radius: number, azimuth: number): number {
  let y = FLOOR_Y;
  for (const ramp of PEDESTAL_RAMPS) {
    const scale = ramp.octagonal ? octagonRadiusScale(azimuth) : 1;
    const outer = ramp.outer * scale;
    const inner = ramp.inner * scale;
    if (radius >= outer) return y;
    if (radius > inner) {
      const u = (outer - radius) / (outer - inner);
      const eased = u * u * (3 - 2 * u);
      return ramp.yOuter + (ramp.yInner - ramp.yOuter) * eased + Math.sin(u * Math.PI) * ramp.hop;
    }
    y = ramp.yInner;
  }
  return y;
}

/** Distance from (x, z) to the stretch of a spot's path between radii r0 and r1. */
function distanceToPath(x: number, z: number, azimuth: number, r0: number, r1: number): number {
  const dx = Math.sin(azimuth);
  const dz = Math.cos(azimuth);
  const t = Math.min(r1, Math.max(r0, x * dx + z * dz));
  return Math.hypot(x - t * dx, z - t * dz);
}

/** Knife-arm pitch through one carving stroke: slow raise, fast chop, short hold. */
function carveArmAngle(t: number): number {
  if (t < 0.55) {
    const u = t / 0.55;
    return KNIFE_LOW + (KNIFE_HIGH - KNIFE_LOW) * u * u * (3 - 2 * u);
  }
  if (t < 0.72) {
    const u = (t - 0.55) / 0.17;
    return KNIFE_HIGH + (KNIFE_LOW - KNIFE_HIGH) * u * u;
  }
  return KNIFE_LOW;
}

function isOnLane(c: Carver): boolean {
  return c.state === 'stroll' || c.state === 'toSpot';
}

export class SpitCarverCrew {
  public readonly group = new THREE.Group();

  private readonly carvers: Carver[] = [];
  private readonly spots: CarveSpot[];
  private readonly shavings: Shaving[] = [];
  private nextShaving = 0;

  private readonly materials = new Map<number, THREE.MeshToonMaterial>();
  private readonly extraMaterials: THREE.Material[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly scratch = new THREE.Vector3();

  private readonly geo = {
    leg: this.trackGeo(new THREE.CylinderGeometry(0.024, 0.028, 0.12, 8)),
    shoe: this.trackGeo(new THREE.SphereGeometry(0.03, 8, 6)),
    torso: this.trackGeo(new THREE.CylinderGeometry(0.072, 0.088, 0.17, 12)),
    apron: this.trackGeo(new THREE.BoxGeometry(0.11, 0.13, 0.012)),
    head: this.trackGeo(new THREE.SphereGeometry(0.072, 14, 12)),
    nose: this.trackGeo(new THREE.SphereGeometry(0.017, 8, 6)),
    mustache: this.trackGeo(new THREE.CapsuleGeometry(0.011, 0.05, 4, 8)),
    eye: this.trackGeo(new THREE.SphereGeometry(0.011, 6, 5)),
    toqueBand: this.trackGeo(new THREE.CylinderGeometry(0.058, 0.058, 0.035, 12)),
    toquePuff: this.trackGeo(new THREE.SphereGeometry(0.068, 12, 10)),
    tembel: this.trackGeo(new THREE.ConeGeometry(0.084, 0.11, 12)),
    arm: this.trackGeo(new THREE.CylinderGeometry(0.02, 0.022, 0.1, 8)),
    hand: this.trackGeo(new THREE.SphereGeometry(0.024, 8, 6)),
    knifeHandle: this.trackGeo(new THREE.CylinderGeometry(0.011, 0.011, 0.05, 6)),
    knifeBlade: this.trackGeo(new THREE.BoxGeometry(0.006, 0.27, 0.034)),
    pita: this.trackGeo(new THREE.SphereGeometry(0.05, 10, 8)),
    filling: this.trackGeo(new THREE.BoxGeometry(0.05, 0.025, 0.04)),
    shaving: this.trackGeo(new THREE.BoxGeometry(0.075, 0.014, 0.042)),
  };

  private readonly bladeMaterial: THREE.MeshToonMaterial;

  constructor() {
    this.bladeMaterial = createToonMaterial(0xe2e8f0, {
      emissive: 0x94a3b8,
      emissiveIntensity: 0.25,
    });
    this.extraMaterials.push(this.bladeMaterial);

    const innerLane = LANE_HALF_SIZES[0];
    const outerLane = LANE_HALF_SIZES[LANE_HALF_SIZES.length - 1];
    this.spots = CARVE_SPOT_AZIMUTHS.map((raw) => {
      const azimuth = wrapAngle(raw);
      return {
        azimuth,
        occupant: null,
        bandInner: laneRadius(innerLane, azimuth) - LANE_BAND_MARGIN,
        bandOuter: laneRadius(outerLane, azimuth) + LANE_BAND_MARGIN,
      };
    });

    for (let i = 0; i < CREW_SIZE; i++) {
      const carver = this.buildCarver(OUTFITS[i % OUTFITS.length], i);
      this.carvers.push(carver);
      this.group.add(carver.root);
    }

    for (let i = 0; i < SHAVING_POOL; i++) {
      const mesh = new THREE.Mesh(
        this.geo.shaving,
        this.material(MEAT_COLORS[i % MEAT_COLORS.length]),
      );
      mesh.visible = false;
      this.group.add(mesh);
      this.shavings.push({
        mesh,
        velocity: new THREE.Vector3(),
        spin: new THREE.Vector3(),
        restTime: -1,
        active: false,
      });
    }
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometries.push(geo);
    return geo;
  }

  private material(color: number): THREE.MeshToonMaterial {
    let mat = this.materials.get(color);
    if (!mat) {
      mat = createToonMaterial(color);
      this.materials.set(color, mat);
    }
    return mat;
  }

  private part(
    geo: THREE.BufferGeometry,
    material: THREE.Material,
    parent: THREE.Object3D,
    x: number,
    y: number,
    z: number,
    castShadow = true,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = castShadow;
    parent.add(mesh);
    return mesh;
  }

  /** Builds one cook facing +Z with feet at y = 0 (dimensions before CREW_SCALE). */
  private buildCarver(outfit: Outfit, index: number): Carver {
    const g = this.geo;
    const skin = this.material(outfit.skin);
    const jacket = this.material(JACKET);

    const root = new THREE.Group();
    root.scale.setScalar(CREW_SCALE);
    const body = new THREE.Group();
    root.add(body);

    const legs: THREE.Group[] = [];
    for (const side of [-1, 1]) {
      const leg = new THREE.Group();
      leg.position.set(side * 0.038, 0.125, 0);
      this.part(g.leg, this.material(PANTS), leg, 0, -0.06, 0);
      const shoe = this.part(g.shoe, this.material(SHOE), leg, 0, -0.11, 0.014, false);
      shoe.scale.set(1, 0.6, 1.4);
      body.add(leg);
      legs.push(leg);
    }

    this.part(g.torso, jacket, body, 0, 0.205, 0);
    this.part(g.apron, this.material(outfit.apron), body, 0, 0.18, 0.087, false);
    this.part(g.head, skin, body, 0, 0.355, 0);
    this.part(g.nose, skin, body, 0, 0.348, 0.072, false);
    const mustache = this.part(
      g.mustache,
      this.material(outfit.mustache),
      body,
      0,
      0.328,
      0.064,
      false,
    );
    mustache.rotation.z = Math.PI / 2;
    for (const side of [-1, 1]) {
      this.part(g.eye, this.material(EYE), body, side * 0.026, 0.372, 0.062, false);
    }

    const hat = this.material(outfit.hatColor);
    if (outfit.hat === 'toque') {
      this.part(g.toqueBand, hat, body, 0, 0.42, 0);
      const puff = this.part(g.toquePuff, hat, body, 0, 0.468, 0);
      puff.scale.set(1, 0.8, 1);
    } else {
      // Kova tembel: the classic floppy Israeli bucket hat.
      this.part(g.tembel, hat, body, 0, 0.445, 0);
    }

    const makeArm = (side: number): THREE.Group => {
      const arm = new THREE.Group();
      arm.position.set(side * 0.094, 0.27, 0);
      this.part(g.arm, jacket, arm, 0, -0.05, 0);
      this.part(g.hand, skin, arm, 0, -0.115, 0, false);
      body.add(arm);
      return arm;
    };

    // Right hand: a long shawarma knife on a wrist pivot.
    const knifeArm = makeArm(-1);
    const wrist = new THREE.Group();
    wrist.position.y = -0.12;
    wrist.rotation.x = KNIFE_CARRY;
    knifeArm.add(wrist);
    this.part(g.knifeHandle, this.material(KNIFE_HANDLE), wrist, 0, -0.025, 0, false);
    this.part(g.knifeBlade, this.bladeMaterial, wrist, 0, -0.185, 0.008, false);
    const knifeTip = new THREE.Object3D();
    knifeTip.position.y = -0.32;
    wrist.add(knifeTip);

    // Left hand: the freshly stuffed pita, shown after carving.
    const pitaArm = makeArm(1);
    const pita = new THREE.Group();
    pita.position.set(0, -0.125, 0.03);
    const bread = this.part(g.pita, this.material(PITA), pita, 0, 0, 0, false);
    bread.scale.set(1, 0.55, 0.75);
    this.part(g.filling, this.material(MEAT_COLORS[0]), pita, 0, 0.022, 0, false);
    pita.visible = false;
    pitaArm.add(pita);

    const lane = index % LANE_HALF_SIZES.length;
    const azimuth = wrapAngle((index / CREW_SIZE) * TAU + 0.3);
    const yaw = laneTangentYaw(LANE_HALF_SIZES[lane], azimuth);

    return {
      root,
      body,
      legs: [legs[0], legs[1]],
      knifeArm,
      wrist,
      knifeTip,
      pitaArm,
      pita,
      lane,
      speed: randomBetween(WALK_SPEED_MIN, WALK_SPEED_MAX),
      azimuth,
      radius: laneRadius(LANE_HALF_SIZES[lane], azimuth),
      yaw,
      desiredYaw: yaw,
      state: 'stroll',
      waiting: false,
      moving: false,
      // Stagger the first trips so carving starts soon after the board appears.
      strollTimer: 1 + index * 2.2,
      spot: -1,
      strokesLeft: 0,
      strokeT: 0,
      gait: Math.random() * TAU,
      stride: 0,
      bitesLeft: 0,
      biteT: 0,
      biteTimer: 0,
    };
  }

  public update(dt: number): void {
    for (const c of this.carvers) this.step(c, dt);
    for (const c of this.carvers) this.pose(c, dt);
    this.updateShavings(dt);
  }

  private step(c: Carver, dt: number): void {
    c.waiting = false;
    c.moving = false;

    switch (c.state) {
      case 'stroll': {
        if (c.pita.visible) this.updateBites(c, dt);
        c.strollTimer -= dt;
        if (c.strollTimer <= 0 && !c.pita.visible && this.reserveSpot(c)) {
          c.state = 'toSpot';
        }
        this.walkLane(c, dt, null);
        c.desiredYaw = laneTangentYaw(LANE_HALF_SIZES[c.lane], c.azimuth);
        break;
      }

      case 'toSpot': {
        const spot = this.spots[c.spot];
        const remaining = angleAhead(c.azimuth, spot.azimuth);
        if (remaining > 1e-6 && remaining < TAU - 1e-6) {
          this.walkLane(c, dt, spot.azimuth);
          c.desiredYaw = laneTangentYaw(LANE_HALF_SIZES[c.lane], c.azimuth);
          break;
        }
        // Above the spot: face the spit and wait for the inner lanes to clear.
        c.desiredYaw = spot.azimuth + Math.PI;
        if (this.pathClear(c, spot, spot.bandInner, c.radius, c.lane - 1)) {
          c.state = 'approach';
        } else {
          c.waiting = true;
        }
        break;
      }

      case 'approach': {
        c.desiredYaw = c.azimuth + Math.PI;
        c.radius = Math.max(CARVE_RADIUS, c.radius - c.speed * MISSION_SPEED * dt);
        c.moving = true;
        if (c.radius <= CARVE_RADIUS) {
          c.state = 'carve';
          c.strokesLeft = Math.round(randomBetween(STROKES_MIN, STROKES_MAX));
          c.strokeT = 0;
        }
        break;
      }

      case 'carve': {
        c.desiredYaw = c.azimuth + Math.PI;
        const before = c.strokeT;
        c.strokeT += dt / STROKE_SECONDS;
        if (before < CHOP_MOMENT && c.strokeT >= CHOP_MOMENT) this.spawnShavings(c);
        if (c.strokeT >= 1) {
          c.strokeT -= 1;
          c.strokesLeft -= 1;
          if (c.strokesLeft <= 0) {
            c.state = 'retreat';
            c.strokeT = 0;
            c.pita.visible = true;
            c.pita.scale.setScalar(1);
            c.bitesLeft = 3;
            c.biteT = 0;
            c.biteTimer = BITE_GAP;
          }
        }
        break;
      }

      case 'retreat': {
        c.desiredYaw = c.azimuth;
        const spot = this.spots[c.spot];
        const laneR = laneRadius(LANE_HALF_SIZES[c.lane], spot.azimuth);
        const next = Math.min(laneR, c.radius + c.speed * MISSION_SPEED * dt);
        const entersTraffic = c.radius < spot.bandInner && next >= spot.bandInner;
        if (entersTraffic && !this.pathClear(c, spot, spot.bandInner, laneR, c.lane)) {
          c.waiting = true;
          break;
        }
        c.radius = next;
        c.moving = true;
        if (c.radius >= laneR) {
          c.state = 'stroll';
          spot.occupant = null;
          c.spot = -1;
          c.strollTimer = randomBetween(STROLL_MIN, STROLL_MAX);
        }
        break;
      }
    }
  }

  /** Claims the nearest free carving spot just ahead, if the crew isn't already at capacity. */
  private reserveSpot(c: Carver): boolean {
    let busy = 0;
    let best = -1;
    let bestAhead = Number.POSITIVE_INFINITY;
    this.spots.forEach((spot, i) => {
      if (spot.occupant) {
        busy += 1;
        return;
      }
      const ahead = angleAhead(c.azimuth, spot.azimuth);
      if (ahead <= RESERVE_REACH && ahead < bestAhead) {
        bestAhead = ahead;
        best = i;
      }
    });
    if (busy >= MAX_CARVERS || best < 0) return false;
    this.spots[best].occupant = c;
    c.spot = best;
    return true;
  }

  /** Advances a cook along its lane, stopping at `target` azimuth if given. */
  private walkLane(c: Carver, dt: number, target: number | null): void {
    const halfSize = LANE_HALF_SIZES[c.lane];
    const step = (c.speed * dt) / laneArcRate(halfSize, c.azimuth);
    let nextAz = wrapAngle(c.azimuth + step);
    if (target !== null && angleAhead(c.azimuth, target) <= step) nextAz = target;
    const nextR = laneRadius(halfSize, nextAz);
    if (this.isBlocked(c, nextAz, nextR)) {
      c.waiting = true;
      return;
    }
    c.azimuth = nextAz;
    c.radius = nextR;
    c.moving = true;
  }

  /** Lane etiquette: keep single-file spacing and give way to anyone crossing. */
  private isBlocked(c: Carver, nextAz: number, nextR: number): boolean {
    const nx = nextR * Math.sin(nextAz);
    const nz = nextR * Math.cos(nextAz);
    const cx = c.radius * Math.sin(c.azimuth);
    const cz = c.radius * Math.cos(c.azimuth);

    for (const o of this.carvers) {
      if (o === c) continue;
      const ox = o.radius * Math.sin(o.azimuth);
      const oz = o.radius * Math.cos(o.azimuth);

      if (isOnLane(o) && o.lane === c.lane) {
        const ahead = angleAhead(c.azimuth, o.azimuth);
        if (ahead > 0 && ahead < 0.5 && Math.hypot(nx - ox, nz - oz) < FOLLOW_GAP) return true;
      }

      if (this.isCrossing(o)) {
        const spot = this.spots[o.spot];
        const dNext = distanceToPath(nx, nz, spot.azimuth, spot.bandInner, spot.bandOuter);
        const dNow = distanceToPath(cx, cz, spot.azimuth, spot.bandInner, spot.bandOuter);
        if (dNext < GIVE_WAY_GAP && dNext < dNow) return true;
      }
    }
    return false;
  }

  /** Whether a cook is mid-way across the lanes (others must give way). */
  private isCrossing(c: Carver): boolean {
    if (c.spot < 0 || c.waiting) return false;
    if (c.state !== 'approach' && c.state !== 'retreat') return false;
    const spot = this.spots[c.spot];
    return c.radius >= spot.bandInner && c.radius <= spot.bandOuter;
  }

  /**
   * Whether the stretch of a spot's path between r0 and r1 is free of other cooks.
   * Cooks on lanes above `maxLane` are ignored because the crossing never reaches them.
   */
  private pathClear(c: Carver, spot: CarveSpot, r0: number, r1: number, maxLane: number): boolean {
    for (const o of this.carvers) {
      if (o === c) continue;
      if (isOnLane(o) && o.lane > maxLane) continue;
      const ox = o.radius * Math.sin(o.azimuth);
      const oz = o.radius * Math.cos(o.azimuth);
      if (distanceToPath(ox, oz, spot.azimuth, r0, r1) < CROSSING_CLEARANCE) return false;
    }
    return true;
  }

  private updateBites(c: Carver, dt: number): void {
    if (c.biteT === 0) {
      c.biteTimer -= dt;
      if (c.biteTimer > 0) return;
    }
    const before = c.biteT;
    c.biteT += dt / BITE_SECONDS;
    if (before < 0.5 && c.biteT >= 0.5) {
      c.bitesLeft -= 1;
      c.pita.scale.setScalar(c.bitesLeft > 0 ? 0.45 + 0.18 * c.bitesLeft : 0.001);
    }
    if (c.biteT >= 1) {
      c.biteT = 0;
      c.biteTimer = BITE_GAP + Math.random() * 0.8;
      if (c.bitesLeft <= 0) c.pita.visible = false;
    }
  }

  private pose(c: Carver, dt: number): void {
    c.root.position.set(
      c.radius * Math.sin(c.azimuth),
      surfaceHeight(c.radius, c.azimuth),
      c.radius * Math.cos(c.azimuth),
    );
    c.yaw = turnToward(c.yaw, c.desiredYaw, dt * TURN_RATE);
    c.root.rotation.y = c.yaw;

    // Waddling walk cycle that eases out when standing still.
    const onMission = c.state === 'approach' || c.state === 'retreat';
    const speed = c.speed * (onMission ? MISSION_SPEED : 1);
    if (c.moving) c.gait += dt * speed * GAIT_PER_UNIT;
    c.stride += ((c.moving ? 1 : 0) - c.stride) * Math.min(1, dt * 10);
    const swing = Math.sin(c.gait) * c.stride;
    c.legs[0].rotation.x = swing * 0.75;
    c.legs[1].rotation.x = -swing * 0.75;
    c.body.position.y = Math.abs(Math.cos(c.gait)) * 0.016 * c.stride;
    c.body.rotation.z = swing * 0.08;

    let knifeTarget = -swing * 0.25;
    let wristTarget = KNIFE_CARRY;
    let pitaTarget = swing * 0.5;
    let leanTarget = 0;
    if (c.state === 'carve') {
      knifeTarget = carveArmAngle(c.strokeT);
      wristTarget = 0;
      pitaTarget = -1.1;
      leanTarget = 0.12;
    } else if (c.pita.visible) {
      pitaTarget = -0.9 - Math.sin(Math.PI * c.biteT) * 1.5;
    }

    c.knifeArm.rotation.x += (knifeTarget - c.knifeArm.rotation.x) * Math.min(1, dt * 20);
    c.wrist.rotation.x += (wristTarget - c.wrist.rotation.x) * Math.min(1, dt * 12);
    c.pitaArm.rotation.x += (pitaTarget - c.pitaArm.rotation.x) * Math.min(1, dt * 14);
    c.body.rotation.x += (leanTarget - c.body.rotation.x) * Math.min(1, dt * 8);
  }

  private spawnShavings(c: Carver): void {
    c.knifeTip.getWorldPosition(this.scratch);
    this.group.worldToLocal(this.scratch);
    const outX = Math.sin(c.azimuth);
    const outZ = Math.cos(c.azimuth);

    for (let i = 0; i < SHAVINGS_PER_CHOP; i++) {
      const s = this.shavings[this.nextShaving];
      this.nextShaving = (this.nextShaving + 1) % this.shavings.length;

      s.mesh.position.set(
        this.scratch.x + outX * 0.05 + (Math.random() - 0.5) * 0.05,
        this.scratch.y + Math.random() * 0.12,
        this.scratch.z + outZ * 0.05 + (Math.random() - 0.5) * 0.05,
      );
      const push = randomBetween(0.25, 0.55);
      const sideways = (Math.random() - 0.5) * 0.3;
      s.velocity.set(
        outX * push + outZ * sideways,
        randomBetween(0.3, 0.7),
        outZ * push - outX * sideways,
      );
      s.spin.set(randomBetween(-9, 9), randomBetween(-9, 9), randomBetween(-9, 9));
      s.mesh.rotation.set(Math.random() * TAU, Math.random() * TAU, 0);
      s.mesh.scale.setScalar(1);
      s.mesh.visible = true;
      s.restTime = -1;
      s.active = true;
    }
  }

  private updateShavings(dt: number): void {
    for (const s of this.shavings) {
      if (!s.active) continue;
      const p = s.mesh.position;

      if (s.restTime < 0) {
        s.velocity.y -= GRAVITY * dt;
        p.addScaledVector(s.velocity, dt);
        s.mesh.rotation.x += s.spin.x * dt;
        s.mesh.rotation.y += s.spin.y * dt;
        s.mesh.rotation.z += s.spin.z * dt;
        const floor = surfaceHeight(Math.hypot(p.x, p.z), Math.atan2(p.x, p.z)) + 0.006;
        if (p.y <= floor) {
          p.y = floor;
          s.mesh.rotation.x = 0;
          s.mesh.rotation.z = 0;
          s.restTime = 0;
        }
        continue;
      }

      s.restTime += dt;
      if (s.restTime > SHAVING_REST) {
        const k = 1 - (s.restTime - SHAVING_REST) / SHAVING_FADE;
        if (k <= 0) {
          s.active = false;
          s.mesh.visible = false;
        } else {
          s.mesh.scale.setScalar(k);
        }
      }
    }
  }

  public dispose(): void {
    for (const geo of this.geometries) geo.dispose();
    for (const mat of this.materials.values()) mat.dispose();
    for (const mat of this.extraMaterials) mat.dispose();
  }
}
