import * as THREE from 'three';
import { JAIL_TILE_INDEX } from '../../shared/constants';
import type { GameEvent, GameState, PieceId } from '../../shared/types';
import { TILE_TOP_Y, getTileWorldTransform } from './boardMesh';
import { createDiceFaceTexture, createToonMaterial } from './materials';

function addCartoonEyes(
  parent: THREE.Group,
  y: number,
  z: number,
  eyeSpacing = 0.11,
  eyeScale = 1,
): void {
  const whiteMat = createToonMaterial(0xffffff);
  const pupilMat = createToonMaterial(0x1e1b18);
  const eyeGeo = new THREE.SphereGeometry(0.055 * eyeScale, 10, 8);
  const pupilGeo = new THREE.SphereGeometry(0.032 * eyeScale, 8, 6);

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(eyeGeo, whiteMat);
    eye.position.set(side * eyeSpacing, y, z);
    parent.add(eye);

    const pupil = new THREE.Mesh(pupilGeo, pupilMat);
    pupil.position.set(side * eyeSpacing, y, z + 0.036 * eyeScale);
    parent.add(pupil);
  }
}

/**
 * Builds one of the 8 distinct, chunky Overcooked-style 3D player figurines
 * standing on a glossy colored disc base.
 */
export function createPieceMesh(piece: PieceId, colorHex: string): THREE.Group {
  const root = new THREE.Group();

  // Colored glossy player disc base with dark espresso rim
  const rimMat = createToonMaterial(0x3b1f12);
  const baseMat = createToonMaterial(colorHex, {
    emissive: colorHex,
    emissiveIntensity: 0.14,
  });

  const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.39, 0.08, 20), rimMat);
  rim.position.y = 0.04;
  rim.castShadow = true;
  rim.receiveShadow = true;
  root.add(rim);

  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.31, 0.33, 0.09, 20), baseMat);
  disc.position.y = 0.07;
  disc.castShadow = true;
  root.add(disc);

  const body = new THREE.Group();
  body.position.y = 0.11;
  root.add(body);

  switch (piece) {
    case 'chef-hat': {
      const whiteMat = createToonMaterial(0xffffff);
      const bandMat = createToonMaterial(0xef4444);

      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.15, 16), bandMat);
      band.position.y = 0.08;
      band.castShadow = true;
      body.add(band);

      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.21, 0.24, 16), whiteMat);
      collar.position.y = 0.26;
      collar.castShadow = true;
      body.add(collar);

      const puffs: Array<[number, number, number, number]> = [
        [0, 0.48, 0, 0.22],
        [-0.14, 0.43, 0.06, 0.15],
        [0.14, 0.43, 0.06, 0.15],
        [0, 0.43, -0.14, 0.15],
        [0, 0.44, 0.13, 0.14],
      ];
      for (const [px, py, pz, pr] of puffs) {
        const puff = new THREE.Mesh(new THREE.SphereGeometry(pr, 12, 10), whiteMat);
        puff.position.set(px, py, pz);
        puff.castShadow = true;
        body.add(puff);
      }

      addCartoonEyes(body, 0.24, 0.19, 0.08, 0.9);
      break;
    }

    case 'shawarma-spit': {
      const brassMat = createToonMaterial(0xf59e0b);
      const steelMat = createToonMaterial(0xcbd5e1);
      const meatMat = createToonMaterial(0x9a3412);
      const searMat = createToonMaterial(0xb45309);
      const tomatoMat = createToonMaterial(0xef4444);

      const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.26, 0.08, 14), brassMat);
      stand.position.y = 0.04;
      stand.castShadow = true;
      body.add(stand);

      const spinGroup = new THREE.Group();
      spinGroup.position.y = 0.08;
      body.userData.spinTarget = spinGroup;
      body.add(spinGroup);

      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.7, 10), steelMat);
      rod.position.y = 0.35;
      spinGroup.add(rod);

      for (let i = 0; i < 4; i++) {
        const rBot = 0.12 + i * 0.03;
        const rTop = 0.15 + i * 0.03;
        const slice = new THREE.Mesh(
          new THREE.CylinderGeometry(rTop, rBot, 0.12, 12),
          i % 2 === 0 ? meatMat : searMat,
        );
        slice.position.y = 0.14 + i * 0.11;
        slice.castShadow = true;
        spinGroup.add(slice);
      }

      const tomato = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.06, 12), tomatoMat);
      tomato.position.y = 0.57;
      tomato.castShadow = true;
      spinGroup.add(tomato);
      break;
    }

    case 'pita-wrap': {
      const pitaMat = createToonMaterial(0xf3c677);
      const lettuceMat = createToonMaterial(0x22c55e);
      const tomatoMat = createToonMaterial(0xef4444);
      const toumMat = createToonMaterial(0xfffbeb);

      // Tilted golden flatbread wrap cone
      const wrapGroup = new THREE.Group();
      wrapGroup.position.y = 0.32;
      wrapGroup.rotation.z = -0.18;
      body.add(wrapGroup);

      const shell = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.14, 0.58, 16), pitaMat);
      shell.castShadow = true;
      wrapGroup.add(shell);

      // Lettuce puffs poking out the top
      for (const [lx, lz] of [
        [-0.09, 0.05],
        [0.09, 0.06],
        [0, -0.09],
      ]) {
        const letSphere = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), lettuceMat);
        letSphere.position.set(lx, 0.32, lz);
        letSphere.castShadow = true;
        wrapGroup.add(letSphere);
      }

      const tom = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.06, 10), tomatoMat);
      tom.position.set(-0.04, 0.36, -0.01);
      tom.rotation.x = 0.5;
      wrapGroup.add(tom);

      const drizzle = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), toumMat);
      drizzle.position.set(0.05, 0.37, 0.04);
      wrapGroup.add(drizzle);
      break;
    }

    case 'garlic-bottle': {
      // Israeli Amba Squeeze Bottle: vibrant golden-mango Amba with red & mint cap
      const ambaMat = createToonMaterial(0xfbbf24);
      const redMat = createToonMaterial(0xef4444);
      const mintMat = createToonMaterial(0x22c55e);
      const badgeMat = createToonMaterial(0xfffbeb);

      const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.22, 0.44, 16), ambaMat);
      bottle.position.y = 0.22;
      bottle.castShadow = true;
      body.add(bottle);

      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.2, 0.11, 14), redMat);
      collar.position.y = 0.48;
      collar.castShadow = true;
      body.add(collar);

      const nozzle = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.22, 12), mintMat);
      nozzle.position.y = 0.63;
      nozzle.castShadow = true;
      body.add(nozzle);

      const badge = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), badgeMat);
      badge.scale.set(1, 1.1, 0.45);
      badge.position.set(0, 0.22, 0.19);
      body.add(badge);

      addCartoonEyes(body, 0.32, 0.18, 0.075, 0.85);
      break;
    }

    case 'falafel-ball': {
      const crustMat = createToonMaterial(0xb45309);
      const sesameMat = createToonMaterial(0xfef3c7);
      const herbMat = createToonMaterial(0x16a34a);

      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.26, 16, 14), crustMat);
      ball.position.y = 0.26;
      ball.castShadow = true;
      body.add(ball);

      // Sesame seeds speckled around
      const seedGeo = new THREE.SphereGeometry(0.028, 6, 6);
      const seedDirs: Array<[number, number, number]> = [
        [0.21, 0.34, 0.12],
        [-0.2, 0.36, 0.1],
        [0.14, 0.2, 0.22],
        [-0.14, 0.18, 0.21],
        [0.05, 0.42, -0.18],
        [-0.12, 0.32, -0.2],
      ];
      for (const [sx, sy, sz] of seedDirs) {
        const seed = new THREE.Mesh(seedGeo, sesameMat);
        seed.position.set(sx, sy, sz);
        body.add(seed);
      }

      // Parsley crown
      for (const side of [-0.06, 0.06]) {
        const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), herbMat);
        leaf.scale.set(1.2, 0.7, 0.8);
        leaf.position.set(side, 0.51, 0);
        leaf.castShadow = true;
        body.add(leaf);
      }

      addCartoonEyes(body, 0.28, 0.23, 0.09, 0.9);
      break;
    }

    case 'delivery-scooter': {
      const vespaMat = createToonMaterial(colorHex);
      const tireMat = createToonMaterial(0x1e293b);
      const chromeMat = createToonMaterial(0xe2e8f0);
      const boxMat = createToonMaterial(0xfacc15);
      const lightMat = createToonMaterial(0xfef08a, { emissive: 0xfde047, emissiveIntensity: 0.7 });

      // Wheels
      for (const wx of [-0.2, 0.2]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.09, 12), tireMat);
        wheel.rotation.x = Math.PI / 2;
        wheel.position.set(wx, 0.11, 0);
        wheel.castShadow = true;
        body.add(wheel);
      }

      // Chassis body
      const deck = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.14, 0.22), vespaMat);
      deck.position.y = 0.2;
      deck.castShadow = true;
      body.add(deck);

      // Front steering column + handlebars
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.34, 10), vespaMat);
      stem.position.set(0.18, 0.36, 0);
      stem.rotation.z = 0.18;
      stem.castShadow = true;
      body.add(stem);

      const bars = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.28, 8), chromeMat);
      bars.rotation.x = Math.PI / 2;
      bars.position.set(0.15, 0.51, 0);
      body.add(bars);

      const headlight = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 8), lightMat);
      headlight.position.set(0.24, 0.44, 0);
      body.add(headlight);

      // Hot delivery box on back
      const hotBox = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 0.22), boxMat);
      hotBox.position.set(-0.15, 0.37, 0);
      hotBox.castShadow = true;
      body.add(hotBox);
      break;
    }

    case 'chili-pepper': {
      const chiliMat = createToonMaterial(0xef4444);
      const stemMat = createToonMaterial(0x16a34a);
      const browMat = createToonMaterial(0x3b1f12);

      // Curved chunky chili body
      const lower = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.34, 14), chiliMat);
      lower.position.set(0.03, 0.18, 0);
      lower.rotation.z = Math.PI + 0.25;
      lower.castShadow = true;
      body.add(lower);

      const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.18, 0.32, 14), chiliMat);
      upper.position.set(0, 0.38, 0);
      upper.rotation.z = -0.12;
      upper.castShadow = true;
      body.add(upper);

      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), chiliMat);
      cap.position.set(-0.02, 0.53, 0);
      body.add(cap);

      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.055, 0.16, 8), stemMat);
      stem.position.set(-0.04, 0.68, 0);
      stem.rotation.z = 0.25;
      stem.castShadow = true;
      body.add(stem);

      addCartoonEyes(body, 0.4, 0.14, 0.07, 0.82);

      // Playful angry-cute eyebrows
      for (const side of [-1, 1]) {
        const brow = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.025, 0.03), browMat);
        brow.position.set(side * 0.075, 0.46, 0.15);
        brow.rotation.z = -side * 0.28;
        body.add(brow);
      }
      break;
    }

    case 'golden-tongs': {
      const goldMat = createToonMaterial(0xfacc15, { emissive: 0xd97706, emissiveIntensity: 0.18 });
      const meatMat = createToonMaterial(0x9a3412);

      // Two curved golden arms joined at a top hinge
      const hinge = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10), goldMat);
      hinge.position.y = 0.64;
      hinge.castShadow = true;
      body.add(hinge);

      for (const side of [-1, 1]) {
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.52, 0.12), goldMat);
        arm.position.set(side * 0.11, 0.39, 0);
        arm.rotation.z = side * 0.2;
        arm.castShadow = true;
        body.add(arm);

        const tip = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.16), goldMat);
        tip.position.set(side * 0.14, 0.12, 0);
        tip.rotation.z = -side * 0.15;
        tip.castShadow = true;
        body.add(tip);
      }

      // Juicy mini roasted meat cube clamped inside!
      const cube = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.18), meatMat);
      cube.position.y = 0.14;
      cube.rotation.y = 0.4;
      cube.castShadow = true;
      body.add(cube);
      break;
    }
  }

  return root;
}

interface HopStep {
  fromX: number;
  fromZ: number;
  toX: number;
  toZ: number;
  duration: number;
  height: number;
  pauseAfter?: number;
}

interface PlayerTokenEntry {
  playerId: string;
  piece: PieceId;
  color: string;
  mesh: THREE.Group;
  ringMesh: THREE.Mesh;
  nameplate: HTMLElement;
  nameplateWidth: number;
  nameplateHeight: number;
  nameplateX: number;
  nameplateY: number;
  logicalTile: number;
  inJail: boolean;
  bankrupt: boolean;
  hopQueue: HopStep[];
  activeHop: (HopStep & { elapsed: number }) | null;
  hopDelayRemaining: number;
  targetX: number;
  targetZ: number;
  targetYaw: number;
  fadeAlpha: number;
}

function getLocalSlotOffset(
  slotIndex: number,
  totalOnTile: number,
  isCorner: boolean,
): [number, number] {
  if (totalOnTile <= 1) {
    return isCorner ? [0, 0] : [0, 0.25];
  }

  if (isCorner) {
    const angle = (slotIndex / totalOnTile) * Math.PI * 2;
    const radius = totalOnTile <= 4 ? 0.42 : 0.56;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }

  if (totalOnTile === 2) {
    return [slotIndex === 0 ? -0.34 : 0.34, 0.26];
  }

  if (totalOnTile <= 4) {
    const col = slotIndex % 2;
    const row = Math.floor(slotIndex / 2);
    return [col === 0 ? -0.34 : 0.34, row === 0 ? -0.02 : 0.48];
  }

  const col = slotIndex % 4;
  const row = Math.floor(slotIndex / 4);
  const xs = [-0.48, -0.16, 0.16, 0.48];
  return [xs[col], row === 0 ? -0.05 : 0.48];
}

function getSlotWorldCoords(
  tileIndex: number,
  inJail: boolean,
  slotIndex: number,
  totalOnTile: number,
): { x: number; z: number; yaw: number } {
  const tf = getTileWorldTransform(tileIndex);

  if (tileIndex === JAIL_TILE_INDEX) {
    if (inJail) {
      // Inside the Misrad HaBriut barred cage quadrant (+0.36, -0.36 from corner 10 center)
      const angle = (slotIndex / Math.max(1, totalOnTile)) * Math.PI * 2;
      const r = totalOnTile <= 1 ? 0 : 0.28;
      return {
        x: tf.x + 0.36 + Math.cos(angle) * r,
        z: tf.z - 0.36 + Math.sin(angle) * r,
        yaw: 0,
      };
    }

    // "Just Visiting" outer L-strip around tile 10
    const visitingSpots: Array<[number, number]> = [
      [-0.78, 0.78],
      [-0.78, 0.12],
      [-0.78, -0.52],
      [-0.12, 0.78],
      [0.52, 0.78],
      [-0.82, -0.82],
      [0.82, 0.82],
      [-0.45, 0.82],
    ];
    const [vx, vz] = visitingSpots[slotIndex % visitingSpots.length];
    return { x: tf.x + vx, z: tf.z + vz, yaw: tf.rotationY };
  }

  const [lx, lz] = getLocalSlotOffset(slotIndex, totalOnTile, tf.isCorner);
  const cos = Math.cos(tf.rotationY);
  const sin = Math.sin(tf.rotationY);
  const wx = tf.x + lx * cos + lz * sin;
  const wz = tf.z - lx * sin + lz * cos;

  return { x: wx, z: wz, yaw: tf.rotationY };
}

export class PieceController {
  public readonly group = new THREE.Group();
  public readonly nameplates = document.createElement('div');
  private readonly entries = new Map<string, PlayerTokenEntry>();
  private activePlayerId: string | null = null;
  private onStepHop: (() => void) | null = null;
  private readonly spotlightRingGeo = new THREE.RingGeometry(0.42, 0.56, 28);
  private readonly nameAnchor = new THREE.Vector3();
  private readonly placedNameplates: PlayerTokenEntry[] = [];

  constructor() {
    this.nameplates.className = 'chef-nameplates';
    this.nameplates.hidden = true;
    this.nameplates.setAttribute('aria-hidden', 'true');
  }

  public syncPlayers(
    state: GameState,
    events?: GameEvent[],
    options?: { startDelay?: number; onStepHop?: () => void; snap?: boolean },
  ): void {
    this.onStepHop = options?.onStepHop ?? null;
    const startDelay = options?.startDelay ?? 0;
    const snap = options?.snap === true;
    this.nameplates.hidden = state.status === 'lobby';

    const activeTurnPlayerId = state.turnOrder[state.currentTurnIndex] ?? null;
    this.activePlayerId = state.status === 'playing' ? activeTurnPlayerId : null;

    const seenIds = new Set<string>();

    // Group active players by (position, inJailZone) for neat multi-token slots
    const slotGroups = new Map<string, string[]>();
    for (const p of state.players) {
      if (p.bankrupt) continue;
      const inJailZone = p.position === JAIL_TILE_INDEX && p.inJail;
      const key = `${p.position}:${inJailZone ? 'J' : 'V'}`;
      const list = slotGroups.get(key) ?? [];
      list.push(p.id);
      slotGroups.set(key, list);
    }

    let moveEventsByPlayer: Map<string, GameEvent[]> | undefined;
    if (!snap && events) {
      for (const ev of events) {
        if ((ev.type === 'playerMoved' || ev.type === 'jailed') && ev.playerId) {
          moveEventsByPlayer ??= new Map();
          const list = moveEventsByPlayer.get(ev.playerId) ?? [];
          list.push(ev);
          moveEventsByPlayer.set(ev.playerId, list);
        }
      }
    }

    for (const p of state.players) {
      seenIds.add(p.id);
      const inJailZone = p.position === JAIL_TILE_INDEX && p.inJail;
      const groupKey = `${p.position}:${inJailZone ? 'J' : 'V'}`;
      const groupMembers = slotGroups.get(groupKey) ?? [p.id];
      const slotIndex = Math.max(0, groupMembers.indexOf(p.id));
      const slot = getSlotWorldCoords(p.position, inJailZone, slotIndex, groupMembers.length);

      let entry = this.entries.get(p.id);

      // Recreate mesh if player switched piece in lobby
      if (entry && entry.piece !== p.piece) {
        this.group.remove(entry.mesh);
        this.group.remove(entry.ringMesh);
        entry.nameplate.remove();
        entry = undefined;
      }

      if (!entry) {
        const mesh = createPieceMesh(p.piece, p.color);
        mesh.position.set(slot.x, TILE_TOP_Y, slot.z);
        mesh.rotation.y = slot.yaw;
        this.group.add(mesh);

        const ringMat = createToonMaterial(0xfacc15, {
          emissive: 0xfacc15,
          emissiveIntensity: 0.75,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
        });
        const ringMesh = new THREE.Mesh(this.spotlightRingGeo, ringMat);
        ringMesh.rotation.x = -Math.PI / 2;
        ringMesh.position.set(slot.x, TILE_TOP_Y + 0.015, slot.z);
        ringMesh.visible = false;
        this.group.add(ringMesh);

        const nameplate = document.createElement('span');
        nameplate.className = 'chef-nameplate';
        nameplate.dir = 'auto';
        nameplate.style.setProperty('--chef-color', p.color);
        this.nameplates.append(nameplate);

        entry = {
          playerId: p.id,
          piece: p.piece,
          color: p.color,
          mesh,
          ringMesh,
          nameplate,
          nameplateWidth: 0,
          nameplateHeight: 0,
          nameplateX: 0,
          nameplateY: 0,
          logicalTile: p.position,
          inJail: p.inJail,
          bankrupt: p.bankrupt,
          hopQueue: [],
          activeHop: null,
          hopDelayRemaining: 0,
          targetX: slot.x,
          targetZ: slot.z,
          targetYaw: slot.yaw,
          fadeAlpha: p.bankrupt ? 0 : 1,
        };
        this.entries.set(p.id, entry);
      }

      if (entry.nameplate.textContent !== p.name) entry.nameplate.textContent = p.name;

      entry.bankrupt = p.bankrupt;
      entry.targetX = slot.x;
      entry.targetZ = slot.z;
      entry.targetYaw = slot.yaw;

      if (snap) {
        entry.logicalTile = p.position;
        entry.inJail = p.inJail;
        entry.hopQueue.length = 0;
        entry.activeHop = null;
        entry.hopDelayRemaining = 0;
        entry.fadeAlpha = p.bankrupt ? 0 : 1;
        entry.mesh.visible = !p.bankrupt;
        entry.mesh.scale.setScalar(p.bankrupt ? 0.01 : 1);
        entry.mesh.position.set(slot.x, TILE_TOP_Y, slot.z);
        entry.mesh.rotation.y = slot.yaw;
        entry.ringMesh.visible = !p.bankrupt && p.id === this.activePlayerId;
        entry.ringMesh.position.set(slot.x, TILE_TOP_Y + 0.015, slot.z);
        continue;
      }

      if (p.bankrupt) {
        entry.hopQueue = [];
        entry.activeHop = null;
        entry.hopDelayRemaining = 0;
        continue;
      }

      const playerMoveEvents = moveEventsByPlayer?.get(p.id);

      // Trigger hopping animation if tile/jail changed or move events arrived
      if (playerMoveEvents || entry.logicalTile !== p.position || entry.inJail !== p.inJail) {
        const prevTile = entry.logicalTile;
        entry.logicalTile = p.position;
        entry.inJail = p.inJail;

        if (playerMoveEvents) {
          const queue: HopStep[] = [];
          let curX = entry.mesh.position.x;
          let curZ = entry.mesh.position.z;

          for (let segIdx = 0; segIdx < playerMoveEvents.length; segIdx++) {
            const ev = playerMoveEvents[segIdx];
            const isLastSegment = segIdx === playerMoveEvents.length - 1;

            if (ev.type === 'jailed') {
              const dest = isLastSegment
                ? { x: slot.x, z: slot.z }
                : getTileWorldTransform(JAIL_TILE_INDEX);
              queue.push({
                fromX: curX,
                fromZ: curZ,
                toX: dest.x,
                toZ: dest.z,
                duration: 0.55,
                height: 2.2,
                pauseAfter: isLastSegment ? undefined : 0.25,
              });
              curX = dest.x;
              curZ = dest.z;
            } else if (
              ev.type === 'playerMoved' &&
              ev.fromTile !== undefined &&
              ev.steps !== undefined
            ) {
              const from = ev.fromTile;
              const steps = Math.abs(ev.steps);
              const dir = Math.sign(ev.steps);
              const perHopDuration = steps <= 12 ? 0.13 : Math.max(0.05, 1.4 / steps);

              for (let s = 1; s <= steps; s++) {
                const stepTile = (((from + s * dir) % 40) + 40) % 40;
                const isLastStep = s === steps;
                const nextCoord =
                  isLastSegment && isLastStep
                    ? { x: slot.x, z: slot.z }
                    : getTileWorldTransform(stepTile);
                queue.push({
                  fromX: curX,
                  fromZ: curZ,
                  toX: nextCoord.x,
                  toZ: nextCoord.z,
                  duration: perHopDuration,
                  height: 0.55,
                  pauseAfter: !isLastSegment && isLastStep ? 0.25 : undefined,
                });
                curX = nextCoord.x;
                curZ = nextCoord.z;
              }
            }
          }

          if (queue.length > 0) {
            entry.hopQueue = queue;
            entry.activeHop = null;
            entry.hopDelayRemaining = startDelay;
          }
        } else {
          const isJailedJump =
            p.inJail && p.position === JAIL_TILE_INDEX && prevTile !== JAIL_TILE_INDEX;

          if (isJailedJump) {
            entry.hopQueue = [
              {
                fromX: entry.mesh.position.x,
                fromZ: entry.mesh.position.z,
                toX: slot.x,
                toZ: slot.z,
                duration: 0.55,
                height: 2.2,
              },
            ];
            entry.activeHop = null;
            entry.hopDelayRemaining = startDelay;
          } else if (prevTile !== p.position) {
            const steps = (p.position - prevTile + 40) % 40;
            if (steps > 0) {
              const perHopDuration = steps <= 12 ? 0.13 : Math.max(0.05, 1.4 / steps);
              const queue: HopStep[] = [];
              let curX = entry.mesh.position.x;
              let curZ = entry.mesh.position.z;

              for (let s = 1; s <= steps; s++) {
                const stepTile = (prevTile + s) % 40;
                const isLast = s === steps;
                const nextCoord = isLast
                  ? { x: slot.x, z: slot.z }
                  : getTileWorldTransform(stepTile);
                queue.push({
                  fromX: curX,
                  fromZ: curZ,
                  toX: nextCoord.x,
                  toZ: nextCoord.z,
                  duration: perHopDuration,
                  height: 0.55,
                });
                curX = nextCoord.x;
                curZ = nextCoord.z;
              }
              entry.hopQueue = queue;
              entry.activeHop = null;
              entry.hopDelayRemaining = startDelay;
            }
          }
        }
      }
    }

    // Remove departed players (e.g. left room in lobby)
    for (const [id, entry] of this.entries.entries()) {
      if (!seenIds.has(id)) {
        this.group.remove(entry.mesh);
        this.group.remove(entry.ringMesh);
        entry.nameplate.remove();
        this.entries.delete(id);
      }
    }
  }

  public isAnimating(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.bankrupt) continue;
      if (entry.hopDelayRemaining > 0 || entry.activeHop !== null || entry.hopQueue.length > 0) {
        return true;
      }
    }
    return false;
  }

  public update(dt: number, elapsed: number): void {
    for (const entry of this.entries.values()) {
      // Spin mini-spit piece gently
      const body = entry.mesh.children[2];
      if (body?.userData.spinTarget) {
        (body.userData.spinTarget as THREE.Object3D).rotation.y += dt * 1.8;
      }

      if (entry.bankrupt) {
        entry.fadeAlpha = Math.max(0, entry.fadeAlpha - dt * 2.2);
        const s = Math.max(0.01, entry.fadeAlpha);
        entry.mesh.scale.setScalar(s);
        entry.mesh.visible = entry.fadeAlpha > 0.02;
        entry.ringMesh.visible = false;
        continue;
      }

      entry.mesh.visible = true;

      if (entry.hopDelayRemaining > 0) {
        entry.hopDelayRemaining = Math.max(0, entry.hopDelayRemaining - dt);
        entry.mesh.position.y = TILE_TOP_Y;
        entry.mesh.scale.x += (1 - entry.mesh.scale.x) * Math.min(1, dt * 12);
        entry.mesh.scale.y += (1 - entry.mesh.scale.y) * Math.min(1, dt * 12);
        entry.mesh.scale.z += (1 - entry.mesh.scale.z) * Math.min(1, dt * 12);
      } else {
        // Advance hopping queue
        if (!entry.activeHop && entry.hopQueue.length > 0) {
          const next = entry.hopQueue.shift()!;
          entry.activeHop = { ...next, elapsed: 0 };
          this.onStepHop?.();
        }

        if (entry.activeHop) {
          const hop = entry.activeHop;
          hop.elapsed += dt;
          const t = Math.min(1, hop.elapsed / hop.duration);
          const smoothT = t;

          const x = hop.fromX + (hop.toX - hop.fromX) * smoothT;
          const z = hop.fromZ + (hop.toZ - hop.fromZ) * smoothT;
          const arc = Math.sin(t * Math.PI);
          const y = TILE_TOP_Y + arc * hop.height;

          entry.mesh.position.set(x, y, z);

          // Squash-and-stretch!
          const stretchY = t > 0.88 ? 0.84 : 1 + arc * 0.28;
          const squashXZ = 1 / Math.sqrt(stretchY);
          entry.mesh.scale.set(squashXZ, stretchY, squashXZ);

          // Face travel direction smoothly
          const dx = hop.toX - hop.fromX;
          const dz = hop.toZ - hop.fromZ;
          if (dx * dx + dz * dz > 0.0001) {
            entry.mesh.rotation.y = Math.atan2(dx, dz);
          }

          if (t >= 1) {
            entry.mesh.position.set(hop.toX, TILE_TOP_Y, hop.toZ);
            if (hop.pauseAfter && hop.pauseAfter > 0) {
              entry.hopDelayRemaining = hop.pauseAfter;
            }
            entry.activeHop = null;
          }
        } else {
          // Settle smoothly into multi-player slot
          entry.mesh.position.x += (entry.targetX - entry.mesh.position.x) * Math.min(1, dt * 10);
          entry.mesh.position.z += (entry.targetZ - entry.mesh.position.z) * Math.min(1, dt * 10);

          const isActive = entry.playerId === this.activePlayerId;
          const idleBounce = isActive ? Math.abs(Math.sin(elapsed * 4.5)) * 0.14 : 0;
          entry.mesh.position.y = TILE_TOP_Y + idleBounce;

          // Recover scale smoothly
          entry.mesh.scale.x += (1 - entry.mesh.scale.x) * Math.min(1, dt * 12);
          entry.mesh.scale.y += (1 - entry.mesh.scale.y) * Math.min(1, dt * 12);
          entry.mesh.scale.z += (1 - entry.mesh.scale.z) * Math.min(1, dt * 12);

          // Smoothly rotate toward tile facing
          let diff = entry.targetYaw - entry.mesh.rotation.y;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          entry.mesh.rotation.y += diff * Math.min(1, dt * 8);
        }
      }

      // Spotlight ring under active player
      const isActive = entry.playerId === this.activePlayerId;
      entry.ringMesh.visible = isActive;
      if (isActive) {
        entry.ringMesh.position.set(
          entry.mesh.position.x,
          TILE_TOP_Y + 0.015,
          entry.mesh.position.z,
        );
        const pulse = 1 + Math.sin(elapsed * 5.0) * 0.1;
        entry.ringMesh.scale.setScalar(pulse);
      }
    }
  }

  public getPlayerWorldPosition(playerId: string): THREE.Vector3 | null {
    const entry = this.entries.get(playerId);
    if (!entry) return null;
    return entry.mesh.position.clone();
  }

  public positionNameplates(camera: THREE.Camera, width: number, height: number): void {
    if (this.nameplates.hidden) return;

    // Read badge sizes together, before updating their positions.
    for (const entry of this.entries.values()) {
      if (!entry.mesh.visible) continue;
      entry.nameplateWidth = entry.nameplate.offsetWidth;
      entry.nameplateHeight = entry.nameplate.offsetHeight;
    }

    const placed = this.placedNameplates;
    placed.length = 0;
    const anchor = this.nameAnchor;
    const gap = 4;
    for (const entry of this.entries.values()) {
      const { mesh, nameplate, nameplateWidth, nameplateHeight } = entry;
      if (!mesh.visible) {
        nameplate.style.visibility = 'hidden';
        continue;
      }
      anchor.copy(mesh.position);
      anchor.y += 0.94 * mesh.scale.y;
      anchor.project(camera);
      if (Math.abs(anchor.x) > 1 || Math.abs(anchor.y) > 1 || Math.abs(anchor.z) > 1) {
        nameplate.style.visibility = 'hidden';
        continue;
      }

      const centeredX = Math.round((anchor.x + 1) * width * 0.5 - nameplateWidth * 0.5);
      const x = THREE.MathUtils.clamp(centeredX, gap, width - nameplateWidth - gap);
      let y = Math.round((1 - anchor.y) * height * 0.5 - nameplateHeight - gap);
      // Nearby tokens share screen space, especially when everyone starts at GO.
      // Restart after moving up so the badge cannot collide with an earlier one.
      let i = 0;
      while (i < placed.length) {
        const other = placed[i];
        if (
          x < other.nameplateX + other.nameplateWidth + gap &&
          x + nameplateWidth + gap > other.nameplateX &&
          y < other.nameplateY + other.nameplateHeight + gap &&
          y + nameplateHeight + gap > other.nameplateY
        ) {
          y = other.nameplateY - nameplateHeight - gap;
          i = 0;
        } else {
          i++;
        }
      }
      if (x !== entry.nameplateX || y !== entry.nameplateY) {
        entry.nameplateX = x;
        entry.nameplateY = y;
        nameplate.style.transform = `translate(${x}px, ${y}px)`;
      }
      placed.push(entry);
      nameplate.style.visibility = 'visible';
    }
  }

  public dispose(): void {
    this.spotlightRingGeo.dispose();
    this.nameplates.remove();
  }
}

interface SingleDieAnim {
  mesh: THREE.Mesh;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  startQuat: THREE.Quaternion;
  endQuat: THREE.Quaternion;
  spinAxis: THREE.Vector3;
  spinTurns: number;
  elapsed: number;
  duration: number;
  rolling: boolean;
}

/**
 * Face order on Three.js BoxGeometry: [+X, -X, +Y, -Y, +Z, -Z].
 * Opposite faces sum to 7:
 * +X=3, -X=4, +Y=1, -Y=6, +Z=2, -Z=5.
 */
const diceFaceRotations = [
  new THREE.Quaternion(),
  new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2),
  new THREE.Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2),
  new THREE.Quaternion(0, 0, -Math.SQRT1_2, Math.SQRT1_2),
  new THREE.Quaternion(Math.SQRT1_2, 0, 0, Math.SQRT1_2),
  new THREE.Quaternion(1, 0, 0, 0),
] as const;

function setQuaternionForTopFace(target: THREE.Quaternion, face: number, yaw: number): void {
  target
    .set(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2))
    .multiply(diceFaceRotations[face - 1] ?? diceFaceRotations[5]);
}

export class DiceController {
  public readonly group = new THREE.Group();
  private readonly dice: [SingleDieAnim, SingleDieAnim];
  private readonly geometry = new THREE.BoxGeometry(0.84, 0.84, 0.84);
  private readonly materials: THREE.MeshToonMaterial[];

  private static readonly DIE_HALF = 0.42;
  private static readonly PLAZA_FLOOR_Y = 0.05 + DiceController.DIE_HALF;

  constructor() {
    // [+X=3, -X=4, +Y=1, -Y=6, +Z=2, -Z=5]
    const faceOrder = [3, 4, 1, 6, 2, 5];
    this.materials = faceOrder.map((pips) =>
      createToonMaterial(0xffffff, {
        map: createDiceFaceTexture(pips),
      }),
    );

    const mesh1 = new THREE.Mesh(this.geometry, this.materials);
    mesh1.castShadow = true;
    mesh1.receiveShadow = true;
    this.group.add(mesh1);

    const mesh2 = new THREE.Mesh(this.geometry, this.materials);
    mesh2.castShadow = true;
    mesh2.receiveShadow = true;
    this.group.add(mesh2);

    this.dice = [
      {
        mesh: mesh1,
        startPos: new THREE.Vector3(),
        endPos: new THREE.Vector3(),
        startQuat: new THREE.Quaternion(),
        endQuat: new THREE.Quaternion(),
        spinAxis: new THREE.Vector3(1, 0.6, 0.3).normalize(),
        spinTurns: 3,
        elapsed: 1,
        duration: 0.85,
        rolling: false,
      },
      {
        mesh: mesh2,
        startPos: new THREE.Vector3(),
        endPos: new THREE.Vector3(),
        startQuat: new THREE.Quaternion(),
        endQuat: new THREE.Quaternion(),
        spinAxis: new THREE.Vector3(-0.5, 0.8, 0.7).normalize(),
        spinTurns: 3,
        elapsed: 1,
        duration: 0.92,
        rolling: false,
      },
    ];

    this.setResult();
  }

  public setResult(die1 = 1, die2 = 6): void {
    const first = this.dice[0];
    first.rolling = false;
    first.mesh.position.set(-0.42, DiceController.PLAZA_FLOOR_Y, 3.85);
    setQuaternionForTopFace(first.mesh.quaternion, die1, 0.2);

    const second = this.dice[1];
    second.rolling = false;
    second.mesh.position.set(1.02, DiceController.PLAZA_FLOOR_Y, 3.55);
    setQuaternionForTopFace(second.mesh.quaternion, die2, -0.3);
  }

  public rollTo(die1: number, die2: number): void {
    const targets: [THREE.Vector3, THREE.Vector3] = [
      new THREE.Vector3(
        -0.45 + (Math.random() - 0.5) * 0.35,
        DiceController.PLAZA_FLOOR_Y,
        3.85 + (Math.random() - 0.5) * 0.35,
      ),
      new THREE.Vector3(
        1.05 + (Math.random() - 0.5) * 0.35,
        DiceController.PLAZA_FLOOR_Y,
        3.55 + (Math.random() - 0.5) * 0.35,
      ),
    ];
    const values: [number, number] = [die1, die2];

    for (let i = 0; i < 2; i++) {
      const d = this.dice[i];
      d.startPos.set(targets[i].x + (i === 0 ? -1.4 : 1.4), 3.1, targets[i].z + 1.8);
      d.endPos.copy(targets[i]);
      d.startQuat.copy(d.mesh.quaternion);
      setQuaternionForTopFace(d.endQuat, values[i], (Math.random() - 0.5) * 1.1);
      d.spinAxis.set(Math.random() - 0.5, Math.random() + 0.3, Math.random() - 0.5).normalize();
      d.spinTurns = 2 + Math.floor(Math.random() * 2);
      d.elapsed = 0;
      d.duration = 0.82 + i * 0.09;
      d.rolling = true;
    }
  }

  public isRolling(): boolean {
    return this.dice[0].rolling || this.dice[1].rolling;
  }

  public update(dt: number): void {
    for (const d of this.dice) {
      if (!d.rolling) continue;
      d.elapsed += dt;
      const t = Math.min(1, d.elapsed / d.duration);

      // Ease-out horizontal travel
      const easeOut = 1 - (1 - t) ** 2.2;
      d.mesh.position.x = THREE.MathUtils.lerp(d.startPos.x, d.endPos.x, easeOut);
      d.mesh.position.z = THREE.MathUtils.lerp(d.startPos.z, d.endPos.z, easeOut);

      // Two-bounce gravity curve landing cleanly on PLAZA_FLOOR_Y
      let heightOffset = 0;
      if (t < 0.65) {
        const u = t / 0.65;
        heightOffset = (1 - u * u) * 2.6;
      } else {
        const u = (t - 0.65) / 0.35;
        heightOffset = Math.sin(u * Math.PI) * 0.65;
      }
      d.mesh.position.y = DiceController.PLAZA_FLOOR_Y + heightOffset;

      // Slerp toward exact target face quaternion + decaying extra spin
      const baseQuat = new THREE.Quaternion().slerpQuaternions(d.startQuat, d.endQuat, easeOut);
      const remainingSpin = (1 - easeOut) * Math.PI * 2 * d.spinTurns;
      const spinQuat = new THREE.Quaternion().setFromAxisAngle(d.spinAxis, remainingSpin);
      d.mesh.quaternion.copy(baseQuat).multiply(spinQuat);

      if (t >= 1) {
        d.mesh.position.copy(d.endPos);
        d.mesh.quaternion.copy(d.endQuat);
        d.rolling = false;
      }
    }
  }

  public dispose(): void {
    this.geometry.dispose();
    for (const mat of this.materials) mat.dispose();
  }
}
