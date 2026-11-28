import * as THREE from 'three';
import { BOARD_TILES, isOwnableTile } from '../../shared/boardData';
import type { GameState } from '../../shared/types';
import {
  createCheckeredPlazaTexture,
  createTileFaceTexture,
  createToonMaterial,
  createWoodTableTexture,
} from './materials';
import { ShukCountertop } from './shukCountertop';
import { SpitCarverCrew } from './spitCarvers';

export const CORNER_SIZE = 2.4;
export const EDGE_WIDTH = 1.55;
export const EDGE_DEPTH = 2.4;
export const BOARD_OUTER_SPAN = CORNER_SIZE * 2 + 9 * EDGE_WIDTH; // 18.75
export const HALF_BOARD = BOARD_OUTER_SPAN / 2; // 9.375
export const TILE_HEIGHT = 0.34;
export const TILE_TOP_Y = TILE_HEIGHT;
const TABLE_TOP_Y = -0.23;
const PLAZA_TOP_Y = 0.05;

export interface TileWorldTransform {
  x: number;
  y: number;
  z: number;
  rotationY: number;
  isCorner: boolean;
}

/**
 * Exact world transform for the top surface center of tile 0..39.
 * Classic Monopoly clockwise layout:
 * 0 (bottom-right) -> 1..9 (bottom) -> 10 (bottom-left) -> 11..19 (left)
 * -> 20 (top-left) -> 21..29 (top) -> 30 (top-right) -> 31..39 (right)
 */
export function getTileWorldTransform(tileIndex: number): TileWorldTransform {
  const idx = ((tileIndex % 40) + 40) % 40;
  const edgeAxis = HALF_BOARD - CORNER_SIZE / 2; // 8.175
  const innerStart = HALF_BOARD - CORNER_SIZE; // 6.975

  if (idx === 0) {
    return { x: edgeAxis, y: TILE_TOP_Y, z: edgeAxis, rotationY: 0, isCorner: true };
  }
  if (idx >= 1 && idx <= 9) {
    const x = innerStart - (idx - 0.5) * EDGE_WIDTH;
    return { x, y: TILE_TOP_Y, z: edgeAxis, rotationY: 0, isCorner: false };
  }
  if (idx === 10) {
    return { x: -edgeAxis, y: TILE_TOP_Y, z: edgeAxis, rotationY: -Math.PI / 2, isCorner: true };
  }
  if (idx >= 11 && idx <= 19) {
    const step = idx - 10;
    const z = innerStart - (step - 0.5) * EDGE_WIDTH;
    return { x: -edgeAxis, y: TILE_TOP_Y, z, rotationY: -Math.PI / 2, isCorner: false };
  }
  if (idx === 20) {
    return { x: -edgeAxis, y: TILE_TOP_Y, z: -edgeAxis, rotationY: Math.PI, isCorner: true };
  }
  if (idx >= 21 && idx <= 29) {
    const step = idx - 20;
    const x = -innerStart + (step - 0.5) * EDGE_WIDTH;
    return { x, y: TILE_TOP_Y, z: -edgeAxis, rotationY: Math.PI, isCorner: false };
  }
  if (idx === 30) {
    return { x: edgeAxis, y: TILE_TOP_Y, z: -edgeAxis, rotationY: Math.PI / 2, isCorner: true };
  }
  const step = idx - 30;
  const z = -innerStart + (step - 0.5) * EDGE_WIDTH;
  return { x: edgeAxis, y: TILE_TOP_Y, z, rotationY: Math.PI / 2, isCorner: false };
}

interface SteamPuff {
  mesh: THREE.Mesh;
  material: THREE.MeshToonMaterial;
  phase: number;
  speed: number;
  baseX: number;
  baseZ: number;
}

interface PropertyVisualEntry {
  anchor: THREE.Group;
  ownerColor: string | null;
  level: number;
  mortgaged: boolean;
  bounceT: number;
  roofSpits: THREE.Object3D[];
}

export class ShawarmolyBoard {
  public readonly group = new THREE.Group();
  public readonly tileMeshes = new Map<number, THREE.Mesh>();

  private readonly tileHighlightHover: THREE.Group;
  private readonly tileHighlightSelected: THREE.Group;
  private readonly centerSpitGroup = new THREE.Group();
  private readonly carverCrew = new SpitCarverCrew();
  private readonly shukCountertop: ShukCountertop;
  private readonly grillHeaterMaterials: THREE.MeshToonMaterial[] = [];
  private readonly steamPuffs: SteamPuff[] = [];
  private readonly saucePotGroup = new THREE.Group();
  private readonly sauceLiquidMesh: THREE.Mesh;
  private readonly saucePotLight: THREE.PointLight;
  private readonly cornerBobbingProps: Array<{
    obj: THREE.Object3D;
    baseY: number;
    offset: number;
  }> = [];
  private readonly propertyVisuals = new Map<number, PropertyVisualEntry>();
  private readonly texturesToDispose: THREE.Texture[] = [];
  private readonly geometriesToDispose: THREE.BufferGeometry[] = [];
  private readonly materialsToDispose: THREE.Material[] = [];

  private hasActivePot = false;
  private rotisserieLight: THREE.PointLight | null = null;

  constructor() {
    this.buildTableAndBoardBase();
    this.shukCountertop = new ShukCountertop(TABLE_TOP_Y);
    this.group.add(this.shukCountertop.group);
    this.buildTiles();
    this.buildCenterPlaza();
    this.sauceLiquidMesh = this.buildGarlicSaucePot();
    this.saucePotLight = new THREE.PointLight(0xfbbf24, 0, 5.5);
    this.saucePotLight.position.set(0, 1.1, 0);
    this.saucePotGroup.add(this.saucePotLight);
    this.buildCornerLandmarks();

    this.tileHighlightHover = this.createTileOutlineFrame(0xfde047, 0.08);
    this.tileHighlightHover.visible = false;
    this.group.add(this.tileHighlightHover);

    this.tileHighlightSelected = this.createTileOutlineFrame(0x38bdf8, 0.11);
    this.tileHighlightSelected.visible = false;
    this.group.add(this.tileHighlightSelected);
  }

  private trackGeo<T extends THREE.BufferGeometry>(geo: T): T {
    this.geometriesToDispose.push(geo);
    return geo;
  }

  private trackMat<T extends THREE.Material>(mat: T): T {
    this.materialsToDispose.push(mat);
    return mat;
  }

  private trackTex<T extends THREE.Texture>(tex: T): T {
    this.texturesToDispose.push(tex);
    return tex;
  }

  private buildTableAndBoardBase(): void {
    const woodTex = this.trackTex(createWoodTableTexture());
    const woodMat = this.trackMat(createToonMaterial(0xffffff, { map: woodTex }));

    // Butcher-block countertop beneath the board
    const tableGeo = this.trackGeo(new THREE.BoxGeometry(28.5, 0.9, 28.5));
    const tableMesh = new THREE.Mesh(tableGeo, woodMat);
    tableMesh.position.set(0, TABLE_TOP_Y - 0.45, 0);
    tableMesh.receiveShadow = true;
    this.group.add(tableMesh);

    // Chunky dark walnut table edge molding
    const trimMat = this.trackMat(createToonMaterial(0x4b2816));
    const trimGeo = this.trackGeo(new THREE.BoxGeometry(29.1, 0.72, 29.1));
    const trimMesh = new THREE.Mesh(trimGeo, trimMat);
    trimMesh.position.set(0, -0.78, 0);
    trimMesh.receiveShadow = true;
    this.group.add(trimMesh);

    // Chunky espresso-trimmed game board slab
    const boardSlabGeo = this.trackGeo(
      new THREE.BoxGeometry(BOARD_OUTER_SPAN + 0.55, 0.45, BOARD_OUTER_SPAN + 0.55),
    );
    const boardSlabMat = this.trackMat(createToonMaterial(0x3b1f12));
    const boardSlab = new THREE.Mesh(boardSlabGeo, boardSlabMat);
    boardSlab.position.set(0, -0.225, 0);
    boardSlab.castShadow = true;
    boardSlab.receiveShadow = true;
    this.group.add(boardSlab);

    // Warm golden trim band around the game board edge
    const goldTrimGeo = this.trackGeo(
      new THREE.BoxGeometry(BOARD_OUTER_SPAN + 0.62, 0.1, BOARD_OUTER_SPAN + 0.62),
    );
    const goldTrimMat = this.trackMat(createToonMaterial(0xd97706));
    const goldTrim = new THREE.Mesh(goldTrimGeo, goldTrimMat);
    goldTrim.position.set(0, -0.1, 0);
    goldTrim.receiveShadow = true;
    this.group.add(goldTrim);
  }

  private buildTiles(): void {
    const sideMat = this.trackMat(createToonMaterial(0xf5e1c0));

    for (const tile of BOARD_TILES) {
      const tf = getTileWorldTransform(tile.index);
      const w = tf.isCorner ? CORNER_SIZE - 0.04 : EDGE_WIDTH - 0.04;
      const d = tf.isCorner ? CORNER_SIZE - 0.04 : EDGE_DEPTH - 0.04;

      const faceTex = this.trackTex(createTileFaceTexture(tile));
      const topMat = this.trackMat(createToonMaterial(0xffffff, { map: faceTex }));
      const geo = this.trackGeo(new THREE.BoxGeometry(w, TILE_HEIGHT, d));

      const mesh = new THREE.Mesh(geo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
      mesh.position.set(tf.x, TILE_HEIGHT / 2, tf.z);
      mesh.rotation.y = tf.rotationY;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.tileIndex = tile.index;

      this.group.add(mesh);
      this.tileMeshes.set(tile.index, mesh);

      if (isOwnableTile(tile)) {
        const anchor = new THREE.Group();
        anchor.position.set(tf.x, TILE_TOP_Y, tf.z);
        anchor.rotation.y = tf.rotationY;
        this.group.add(anchor);

        this.propertyVisuals.set(tile.index, {
          anchor,
          ownerColor: null,
          level: 0,
          mortgaged: false,
          bounceT: 1,
          roofSpits: [],
        });
      }
    }
  }

  private buildCenterPlaza(): void {
    const plazaSpan = BOARD_OUTER_SPAN - CORNER_SIZE * 2 - 0.04; // ~13.91
    const plazaTex = this.trackTex(createCheckeredPlazaTexture());
    plazaTex.repeat.set(2, 2);
    const plazaMat = this.trackMat(createToonMaterial(0xffffff, { map: plazaTex }));
    plazaMat.polygonOffset = true;
    plazaMat.polygonOffsetFactor = -1;
    plazaMat.polygonOffsetUnits = -1;
    const plazaMesh = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(plazaSpan, plazaSpan)),
      plazaMat,
    );
    plazaMesh.rotation.x = -Math.PI / 2;
    plazaMesh.position.y = PLAZA_TOP_Y;
    plazaMesh.receiveShadow = true;
    this.group.add(plazaMesh);

    // Raised stone rotisserie pedestal in dead center
    const stoneMat = this.trackMat(createToonMaterial(0xd6cfc2));
    const stoneTrimMat = this.trackMat(createToonMaterial(0xb45309));
    const steelMat = this.trackMat(createToonMaterial(0xcbd5e1));
    const darkSteelMat = this.trackMat(createToonMaterial(0x334155));

    const pedestalBase = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(2.35, 2.65, 0.34, 8)),
      stoneMat,
    );
    pedestalBase.position.y = 0.17;
    pedestalBase.castShadow = true;
    pedestalBase.receiveShadow = true;
    this.group.add(pedestalBase);

    const pedestalRim = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(1.95, 2.15, 0.24, 16)),
      stoneTrimMat,
    );
    pedestalRim.position.y = 0.42;
    pedestalRim.castShadow = true;
    pedestalRim.receiveShadow = true;
    this.group.add(pedestalRim);

    const dripTray = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(1.35, 1.25, 0.14, 20)),
      steelMat,
    );
    dripTray.position.y = 0.56;
    dripTray.receiveShadow = true;
    this.group.add(dripTray);

    // Giant Rotating Shawarma Spit
    this.centerSpitGroup.position.set(0, 0.62, 0);
    this.group.add(this.centerSpitGroup);

    const skewerPole = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.08, 0.08, 3.35, 12)),
      steelMat,
    );
    skewerPole.position.y = 1.65;
    skewerPole.castShadow = true;
    this.centerSpitGroup.add(skewerPole);

    // Layered roasted meat cone (7 juicy caramelized meat discs!)
    const meatColors = [0x92400e, 0xb45309, 0xa16207, 0x9a3412, 0xb45309, 0x854d0e, 0x78350f];
    for (let layer = 0; layer < 7; layer++) {
      const t = layer / 6;
      const rBottom = 0.42 + t * 0.62;
      const rTop = 0.48 + t * 0.64;
      const meatMat = this.trackMat(createToonMaterial(meatColors[layer % meatColors.length]));
      const slice = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(rTop, rBottom, 0.28, 16)),
        meatMat,
      );
      slice.position.y = 0.35 + layer * 0.27;
      slice.rotation.y = layer * 0.45;
      slice.castShadow = true;
      this.centerSpitGroup.add(slice);
    }

    // Tomato slice & lemon wedge crown on top!
    const tomatoMat = this.trackMat(createToonMaterial(0xef4444));
    const tomato = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.62, 0.62, 0.14, 16)),
      tomatoMat,
    );
    tomato.position.y = 2.22;
    tomato.castShadow = true;
    this.centerSpitGroup.add(tomato);

    const lemonMat = this.trackMat(createToonMaterial(0xfacc15));
    const lemon = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.46, 0.46, 0.16, 12, 1, false, 0, Math.PI)),
      lemonMat,
    );
    lemon.position.set(0.08, 2.38, 0);
    lemon.rotation.z = 0.28;
    lemon.castShadow = true;
    this.centerSpitGroup.add(lemon);

    // Glowing vertical grill heaters flanking the spit
    for (const side of [-1, 1]) {
      const heater = new THREE.Group();
      heater.position.set(side * 1.48, 1.75, 0);
      heater.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;

      const shell = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(1.1, 2.2, 0.3)),
        darkSteelMat,
      );
      shell.castShadow = true;
      heater.add(shell);

      for (let r = -1; r <= 1; r++) {
        const rodMat = this.trackMat(
          createToonMaterial(0xff6b2b, {
            emissive: 0xff4500,
            emissiveIntensity: 0.9,
          }),
        );
        this.grillHeaterMaterials.push(rodMat);
        const rod = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.06, 0.06, 1.75, 10)),
          rodMat,
        );
        rod.position.set(r * 0.26, 0, 0.16);
        heater.add(rod);
      }

      this.group.add(heater);
    }

    // Warm glowing rotisserie point light
    this.rotisserieLight = new THREE.PointLight(0xff9436, 2.4, 9.5, 1.4);
    this.rotisserieLight.position.set(0, 2.3, 0);
    this.group.add(this.rotisserieLight);

    // Rising cartoon steam puffs
    const steamGeo = this.trackGeo(new THREE.SphereGeometry(0.24, 10, 8));
    for (let i = 0; i < 8; i++) {
      const mat = this.trackMat(
        createToonMaterial(0xffffff, {
          transparent: true,
          opacity: 0.75,
        }),
      );
      const puff = new THREE.Mesh(steamGeo, mat);
      const angle = (i / 8) * Math.PI * 2;
      const baseX = Math.cos(angle) * 0.45;
      const baseZ = Math.sin(angle) * 0.45;
      puff.position.set(baseX, 2.8, baseZ);
      this.group.add(puff);
      this.steamPuffs.push({
        mesh: puff,
        material: mat,
        phase: i / 8,
        speed: 0.28 + (i % 3) * 0.04,
        baseX,
        baseZ,
      });
    }

    // Tiny cooks who parade the plaza and carve meat off the spit
    this.group.add(this.carverCrew.group);

    // Twin angled 3D card decks: AMBA RUSH (mango-orange) & SAVTA'S SECRET (Mediterranean teal)
    this.buildCardDeck(-3.75, 3.75, 0xf59e0b, 0xfef3c7, 'chance');
    this.buildCardDeck(3.75, -3.75, 0x14b8a6, 0xfef9c3, 'community');
  }

  private buildCardDeck(
    x: number,
    z: number,
    deckColor: number,
    trimColor: number,
    kind: 'chance' | 'community',
  ): void {
    const deckGroup = new THREE.Group();
    deckGroup.position.set(x, PLAZA_TOP_Y, z);
    deckGroup.rotation.y = Math.PI / 4;

    const holderMat = this.trackMat(createToonMaterial(0x3b1f12));
    const holder = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(2.35, 0.14, 1.55)),
      holderMat,
    );
    holder.position.y = 0.07;
    holder.receiveShadow = true;
    holder.castShadow = true;
    deckGroup.add(holder);

    const cardMat = this.trackMat(createToonMaterial(deckColor));
    const cardEdgeMat = this.trackMat(createToonMaterial(trimColor));
    for (let c = 0; c < 4; c++) {
      const card = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(2.05, 0.08, 1.32)),
        c === 3 ? cardMat : cardEdgeMat,
      );
      card.position.set(c % 2 === 0 ? 0.02 : -0.02, 0.16 + c * 0.085, 0);
      card.rotation.y = (c - 1.5) * 0.03;
      card.castShadow = true;
      deckGroup.add(card);
    }

    // Top-card miniature 3D emblem
    const emblemMat = this.trackMat(createToonMaterial(trimColor));
    if (kind === 'chance') {
      const badge = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(0.24, 12, 10)),
        emblemMat,
      );
      badge.scale.set(1, 0.45, 1);
      badge.position.set(0, 0.5, 0);
      deckGroup.add(badge);
    } else {
      const hatPuff = new THREE.Mesh(
        this.trackGeo(new THREE.SphereGeometry(0.22, 12, 10)),
        emblemMat,
      );
      hatPuff.position.set(0, 0.54, 0);
      deckGroup.add(hatPuff);
    }

    this.group.add(deckGroup);
  }

  private buildGarlicSaucePot(): THREE.Mesh {
    this.saucePotGroup.position.set(-4.15, PLAZA_TOP_Y, -3.85);
    this.group.add(this.saucePotGroup);

    const ironMat = this.trackMat(createToonMaterial(0x334155));
    const rimMat = this.trackMat(createToonMaterial(0x0ea5e9));
    const ambaMat = this.trackMat(
      createToonMaterial(0xf59e0b, {
        emissive: 0xfbbf24,
        emissiveIntensity: 0.48,
      }),
    );
    const woodMat = this.trackMat(createToonMaterial(0xc2783e));

    const potBody = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.85, 16, 12)), ironMat);
    potBody.scale.set(1, 0.78, 1);
    potBody.position.y = 0.58;
    potBody.castShadow = true;
    this.saucePotGroup.add(potBody);

    const potRim = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(0.7, 0.1, 10, 20)), rimMat);
    potRim.rotation.x = Math.PI / 2;
    potRim.position.y = 1.05;
    this.saucePotGroup.add(potRim);

    const liquid = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.66, 0.66, 0.08, 18)),
      ambaMat,
    );
    liquid.position.y = 1.04;
    this.saucePotGroup.add(liquid);

    const ladle = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.05, 0.06, 1.15, 8)),
      woodMat,
    );
    ladle.position.set(0.28, 1.35, 0.1);
    ladle.rotation.z = -0.5;
    ladle.castShadow = true;
    this.saucePotGroup.add(ladle);

    return liquid;
  }

  private buildCornerLandmarks(): void {
    const redMat = this.trackMat(createToonMaterial(0xef4444));
    const whiteMat = this.trackMat(createToonMaterial(0xffffff));
    const goldMat = this.trackMat(createToonMaterial(0xfacc15));
    const ambaMat = this.trackMat(createToonMaterial(0xf59e0b));
    const steelMat = this.trackMat(createToonMaterial(0x475569));
    const greenMat = this.trackMat(createToonMaterial(0x22c55e));

    // Corner 0 (Tahana Merkazit): Striped bazaar arch on outer corner
    const archGroup = new THREE.Group();
    const tf0 = getTileWorldTransform(0);
    archGroup.position.set(tf0.x + 0.75, TILE_TOP_Y, tf0.z + 0.75);
    archGroup.rotation.y = -Math.PI / 4;
    for (const side of [-0.55, 0.55]) {
      const pillar = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.11, 0.13, 1.15, 10)),
        whiteMat,
      );
      pillar.position.set(side, 0.57, 0);
      pillar.castShadow = true;
      archGroup.add(pillar);
    }
    const awning = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.5, 0.25, 0.44)), redMat);
    awning.position.set(0, 1.2, 0);
    awning.castShadow = true;
    archGroup.add(awning);
    this.group.add(archGroup);
    this.cornerBobbingProps.push({ obj: awning, baseY: 1.2, offset: 0 });

    // Corner 10 (Misrad HaBriut): Open barred cage on the inner cage quadrant!
    const tf10 = getTileWorldTransform(10);
    const cageGroup = new THREE.Group();
    // Inner quadrant of tile 10 is (+X, -Z) relative to tile center
    cageGroup.position.set(tf10.x + 0.36, TILE_TOP_Y, tf10.z - 0.36);

    const frameRim = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(1.42, 0.08, 1.42)),
      steelMat,
    );
    frameRim.position.y = 1.05;
    frameRim.castShadow = true;
    cageGroup.add(frameRim);

    const barGeo = this.trackGeo(new THREE.CylinderGeometry(0.04, 0.04, 1.05, 8));
    const corners = [
      [-0.65, -0.65],
      [0.65, -0.65],
      [-0.65, 0.65],
      [0.65, 0.65],
      [0, -0.65],
      [0, 0.65],
      [-0.65, 0],
      [0.65, 0],
    ];
    for (const [bx, bz] of corners) {
      const bar = new THREE.Mesh(barGeo, steelMat);
      bar.position.set(bx, 0.525, bz);
      bar.castShadow = true;
      cageGroup.add(bar);
    }
    this.group.add(cageGroup);

    // Corner 20 (Free Amba & Chips): Giant Mango-Gold Amba Squeeze Bottle with Mint Nozzle
    const tf20 = getTileWorldTransform(20);
    const bottleGroup = new THREE.Group();
    bottleGroup.position.set(tf20.x - 0.78, TILE_TOP_Y, tf20.z - 0.78);
    const bottleBody = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.32, 0.36, 0.95, 14)),
      ambaMat,
    );
    bottleBody.position.y = 0.48;
    bottleBody.castShadow = true;
    bottleGroup.add(bottleBody);
    const collar = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.24, 0.32, 0.16, 12)),
      greenMat,
    );
    collar.position.y = 1.02;
    bottleGroup.add(collar);
    const nozzle = new THREE.Mesh(this.trackGeo(new THREE.ConeGeometry(0.11, 0.36, 10)), greenMat);
    nozzle.position.y = 1.24;
    nozzle.castShadow = true;
    bottleGroup.add(nozzle);
    // Side cup of golden chips
    const chipsCup = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.2, 0.15, 0.36, 10)),
      redMat,
    );
    chipsCup.position.set(0.45, 0.18, 0.25);
    chipsCup.castShadow = true;
    bottleGroup.add(chipsCup);
    for (let f = -1; f <= 1; f++) {
      const fry = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.06, 0.26, 0.06)), goldMat);
      fry.position.set(0.45 + f * 0.08, 0.42, 0.25 + (f === 0 ? 0.04 : -0.03));
      fry.rotation.z = f * 0.18;
      bottleGroup.add(fry);
    }
    this.group.add(bottleGroup);
    this.cornerBobbingProps.push({ obj: bottleGroup, baseY: TILE_TOP_Y, offset: 1.6 });

    // Corner 30 (Go To Inspection): Warning siren & whistle post on outer corner
    const tf30 = getTileWorldTransform(30);
    const sirenGroup = new THREE.Group();
    sirenGroup.position.set(tf30.x + 0.78, TILE_TOP_Y, tf30.z - 0.78);
    const post = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.08, 0.11, 1.05, 10)),
      steelMat,
    );
    post.position.y = 0.52;
    post.castShadow = true;
    sirenGroup.add(post);
    const beacon = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.26, 12, 10)), redMat);
    beacon.position.y = 1.15;
    beacon.castShadow = true;
    sirenGroup.add(beacon);
    const ring = new THREE.Mesh(this.trackGeo(new THREE.TorusGeometry(0.3, 0.06, 8, 16)), goldMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 1.05;
    sirenGroup.add(ring);
    this.group.add(sirenGroup);
    this.cornerBobbingProps.push({ obj: beacon, baseY: 1.15, offset: 3.1 });
  }

  private createTileOutlineFrame(colorHex: number, heightOffset: number): THREE.Group {
    const group = new THREE.Group();
    const mat = this.trackMat(
      createToonMaterial(colorHex, {
        emissive: colorHex,
        emissiveIntensity: 0.65,
      }),
    );

    const thickness = 0.09;
    const h = 0.09;
    // Unit-ish bars scaled dynamically in positionOutlineFrame
    const barGeo = this.trackGeo(new THREE.BoxGeometry(1, h, thickness));
    const topBar = new THREE.Mesh(barGeo, mat);
    const botBar = new THREE.Mesh(barGeo, mat);
    const leftBar = new THREE.Mesh(barGeo, mat);
    const rightBar = new THREE.Mesh(barGeo, mat);

    topBar.name = 'top';
    botBar.name = 'bot';
    leftBar.name = 'left';
    rightBar.name = 'right';

    group.add(topBar, botBar, leftBar, rightBar);
    group.userData.heightOffset = heightOffset;
    return group;
  }

  private positionOutlineFrame(frame: THREE.Group, tileIndex: number | null): void {
    if (tileIndex === null || tileIndex < 0 || tileIndex >= 40) {
      frame.visible = false;
      return;
    }

    const tf = getTileWorldTransform(tileIndex);
    const w = tf.isCorner ? CORNER_SIZE : EDGE_WIDTH;
    const d = tf.isCorner ? CORNER_SIZE : EDGE_DEPTH;
    const yOff = (frame.userData.heightOffset as number) ?? 0.08;

    frame.visible = true;
    frame.position.set(tf.x, TILE_TOP_Y + yOff, tf.z);
    frame.rotation.y = tf.rotationY;

    const top = frame.getObjectByName('top')!;
    const bot = frame.getObjectByName('bot')!;
    const left = frame.getObjectByName('left')!;
    const right = frame.getObjectByName('right')!;

    top.scale.set(w + 0.08, 1, 1);
    top.position.set(0, 0, -d / 2);

    bot.scale.set(w + 0.08, 1, 1);
    bot.position.set(0, 0, d / 2);

    left.rotation.y = Math.PI / 2;
    left.scale.set(d + 0.08, 1, 1);
    left.position.set(-w / 2, 0, 0);

    right.rotation.y = Math.PI / 2;
    right.scale.set(d + 0.08, 1, 1);
    right.position.set(w / 2, 0, 0);
  }

  public setHoverTile(tileIndex: number | null): void {
    this.positionOutlineFrame(this.tileHighlightHover, tileIndex);
  }

  public setSelectedTile(tileIndex: number | null): void {
    this.positionOutlineFrame(this.tileHighlightSelected, tileIndex);
  }

  private createShawarmaStandMesh(): THREE.Group {
    const stand = new THREE.Group();
    const woodMat = this.trackMat(createToonMaterial(0xb45309));
    const creamMat = this.trackMat(createToonMaterial(0xfffbeb));
    const redMat = this.trackMat(createToonMaterial(0xef4444));
    const meatMat = this.trackMat(createToonMaterial(0x9a3412));

    const cart = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.28, 0.22, 0.24)), woodMat);
    cart.position.y = 0.11;
    cart.castShadow = true;
    stand.add(cart);

    const spit = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.05, 0.035, 0.16, 8)),
      meatMat,
    );
    spit.position.set(0, 0.29, 0);
    stand.add(spit);

    for (const sx of [-0.11, 0.11]) {
      const pole = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.24, 6)),
        creamMat,
      );
      pole.position.set(sx, 0.32, 0.09);
      stand.add(pole);
    }

    const roof = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.32, 0.07, 0.28)), redMat);
    roof.position.y = 0.44;
    roof.rotation.x = 0.16;
    roof.castShadow = true;
    stand.add(roof);

    return stand;
  }

  private createShipudiyaPalaceMesh(): { group: THREE.Group; roofSpit: THREE.Object3D } {
    const palace = new THREE.Group();
    const goldMat = this.trackMat(createToonMaterial(0xfacc15));
    const redMat = this.trackMat(createToonMaterial(0xdc2626));
    const creamMat = this.trackMat(createToonMaterial(0xfffbeb));
    const windowMat = this.trackMat(
      createToonMaterial(0xfef08a, {
        emissive: 0xf59e0b,
        emissiveIntensity: 0.55,
      }),
    );
    const meatMat = this.trackMat(createToonMaterial(0x92400e));

    const base = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.95, 0.46, 0.48)), creamMat);
    base.position.y = 0.23;
    base.castShadow = true;
    palace.add(base);

    const win = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.56, 0.22, 0.5)), windowMat);
    win.position.y = 0.24;
    palace.add(win);

    const dome = new THREE.Mesh(this.trackGeo(new THREE.SphereGeometry(0.38, 14, 10)), redMat);
    dome.scale.set(1.25, 0.65, 0.72);
    dome.position.y = 0.52;
    dome.castShadow = true;
    palace.add(dome);

    const trim = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.04, 0.08, 0.54)), goldMat);
    trim.position.y = 0.47;
    palace.add(trim);

    // Spinning mini roof spit
    const roofSpit = new THREE.Group();
    roofSpit.position.y = 0.85;
    const cone = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.11, 0.07, 0.26, 10)),
      meatMat,
    );
    cone.castShadow = true;
    roofSpit.add(cone);
    const skewer = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.02, 0.02, 0.36, 8)),
      goldMat,
    );
    roofSpit.add(skewer);
    palace.add(roofSpit);

    return { group: palace, roofSpit };
  }

  private rebuildPropertyVisual(entry: PropertyVisualEntry): void {
    while (entry.anchor.children.length > 0) {
      entry.anchor.remove(entry.anchor.children[0]);
    }
    entry.roofSpits = [];

    if (!entry.ownerColor) return;

    // Colored ownership flag / awning strip along the inner-front rim of the tile
    const flagMat = this.trackMat(
      createToonMaterial(entry.mortgaged ? 0x64748b : entry.ownerColor, {
        emissive: entry.mortgaged ? 0x000000 : entry.ownerColor,
        emissiveIntensity: entry.mortgaged ? 0 : 0.16,
      }),
    );
    const strip = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(1.36, 0.08, 0.16)), flagMat);
    strip.position.set(0, 0.04, EDGE_DEPTH / 2 - 0.12);
    strip.castShadow = true;
    if (entry.mortgaged) {
      strip.rotation.z = 0.08;
    }
    entry.anchor.add(strip);

    // Small ownership pennant flag pole on outer-right corner of tile
    const poleMat = this.trackMat(createToonMaterial(0x3b1f12));
    const pole = new THREE.Mesh(
      this.trackGeo(new THREE.CylinderGeometry(0.025, 0.025, 0.52, 8)),
      poleMat,
    );
    pole.position.set(EDGE_WIDTH / 2 - 0.16, 0.26, EDGE_DEPTH / 2 - 0.16);
    entry.anchor.add(pole);

    const pennant = new THREE.Mesh(this.trackGeo(new THREE.BoxGeometry(0.24, 0.14, 0.03)), flagMat);
    pennant.position.set(EDGE_WIDTH / 2 - 0.04, 0.44, EDGE_DEPTH / 2 - 0.16);
    if (entry.mortgaged) {
      pennant.rotation.z = -0.35;
    }
    entry.anchor.add(pennant);

    if (entry.mortgaged) {
      const ribbonMat = this.trackMat(createToonMaterial(0x1e293b));
      const ribbon = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(1.4, 0.05, 0.22)),
        ribbonMat,
      );
      ribbon.position.set(0, 0.04, 0);
      ribbon.rotation.y = 0.45;
      entry.anchor.add(ribbon);
      return;
    }

    if (entry.level >= 5) {
      const { group: palace, roofSpit } = this.createShipudiyaPalaceMesh();
      palace.position.set(0, 0, -EDGE_DEPTH / 2 + 0.3);
      entry.anchor.add(palace);
      entry.roofSpits.push(roofSpit);
    } else if (entry.level > 0) {
      const count = Math.min(4, entry.level);
      const spacing = 0.34;
      const startX = -((count - 1) * spacing) / 2;
      for (let i = 0; i < count; i++) {
        const stand = this.createShawarmaStandMesh();
        stand.position.set(startX + i * spacing, 0, -EDGE_DEPTH / 2 + 0.28);
        entry.anchor.add(stand);
      }
    }
  }

  public syncProperties(state: GameState): void {
    const playerColorMap = new Map<string, string>();
    for (const p of state.players) {
      playerColorMap.set(p.id, p.color);
    }

    this.hasActivePot = state.settings.freeParkingPot && state.freeParkingPot > 0;

    for (const [tileIndex, entry] of this.propertyVisuals.entries()) {
      const prop = state.properties[tileIndex];
      const nextColor = prop?.ownerId ? (playerColorMap.get(prop.ownerId) ?? null) : null;
      const nextLevel = prop?.level ?? 0;
      const nextMortgaged = prop?.mortgaged ?? false;

      if (
        entry.ownerColor !== nextColor ||
        entry.level !== nextLevel ||
        entry.mortgaged !== nextMortgaged
      ) {
        const upgraded = nextLevel > entry.level || (!entry.ownerColor && !!nextColor);
        entry.ownerColor = nextColor;
        entry.level = nextLevel;
        entry.mortgaged = nextMortgaged;
        this.rebuildPropertyVisual(entry);
        if (upgraded) {
          entry.bounceT = 0;
        }
      }
    }
  }

  public update(dt: number, elapsed: number): void {
    // 1. Spin the giant center shawarma spit
    this.centerSpitGroup.rotation.y += dt * 0.9;
    this.carverCrew.update(dt);

    // 2. Pulse grill heater coils & rotisserie point light
    const glow = 0.85 + Math.sin(elapsed * 4.2) * 0.25;
    for (const mat of this.grillHeaterMaterials) {
      mat.emissiveIntensity = glow;
    }
    if (this.rotisserieLight) {
      this.rotisserieLight.intensity = 2.1 + Math.sin(elapsed * 4.2) * 0.35;
    }

    // 3. Rising cartoon steam puffs
    for (const puff of this.steamPuffs) {
      puff.phase = (puff.phase + dt * puff.speed) % 1;
      const p = puff.phase;
      puff.mesh.position.set(
        puff.baseX + Math.sin(elapsed * 2 + puff.phase * 6.28) * 0.16,
        2.75 + p * 2.1,
        puff.baseZ + Math.cos(elapsed * 1.7 + puff.phase * 6.28) * 0.16,
      );
      const scale = 0.65 + p * 1.1;
      puff.mesh.scale.setScalar(scale);
      puff.material.opacity = Math.sin(p * Math.PI) * 0.58;
    }

    // 4. Gently bob corner landmarks
    for (const item of this.cornerBobbingProps) {
      item.obj.position.y = item.baseY + Math.sin(elapsed * 2.1 + item.offset) * 0.06;
    }

    // 5. Garlic sauce pot bubbles & glows when Free Parking pot > 0
    if (this.hasActivePot) {
      this.saucePotGroup.position.y = PLAZA_TOP_Y + Math.abs(Math.sin(elapsed * 3.0)) * 0.08;
      this.sauceLiquidMesh.scale.setScalar(1 + Math.sin(elapsed * 6.0) * 0.04);
      this.saucePotLight.intensity = 1.1 + Math.sin(elapsed * 4.5) * 0.3;
    } else {
      this.saucePotGroup.position.y = PLAZA_TOP_Y;
      this.sauceLiquidMesh.scale.setScalar(1);
      this.saucePotLight.intensity = 0;
    }

    // 6. Scale bounce on newly bought/upgraded buildings & spinning palace roof spits
    for (const entry of this.propertyVisuals.values()) {
      if (entry.bounceT < 1) {
        entry.bounceT = Math.min(1, entry.bounceT + dt * 3.4);
        const s =
          entry.bounceT < 0.65
            ? 0.2 + (entry.bounceT / 0.65) * 1.0
            : 1.2 - ((entry.bounceT - 0.65) / 0.35) * 0.2;
        entry.anchor.scale.set(s, s, s);
      } else if (entry.anchor.scale.x !== 1) {
        entry.anchor.scale.set(1, 1, 1);
      }

      for (const spit of entry.roofSpits) {
        spit.rotation.y += dt * 2.2;
      }
    }
  }

  public dispose(): void {
    this.shukCountertop.dispose();
    for (const geo of this.geometriesToDispose) geo.dispose();
    for (const mat of this.materialsToDispose) mat.dispose();
    for (const tex of this.texturesToDispose) tex.dispose();
    this.carverCrew.dispose();
  }
}
