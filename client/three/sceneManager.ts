import * as THREE from 'three';
import { CURRENCY_SYMBOL, JAIL_TILE_INDEX } from '../../shared/constants';
import type { GameEvent, GameState } from '../../shared/types';
import { ShawarmolyBoard, TILE_TOP_Y, getTileWorldTransform } from './boardMesh';
import { createFloatingTextTexture } from './materials';
import { DiceController, PieceController } from './piecesAndDice';

export type CameraPreset = 'isometric' | 'top' | 'follow' | 'plaza';

export const COMPACT_VIEWPORT =
  '(max-width: 700px), (orientation: landscape) and (max-height: 540px), (pointer: coarse) and (max-width: 1024px)';
const BASE_CAMERA_FOV = 44;
const BASE_HALF_FOV_TAN = Math.tan(THREE.MathUtils.degToRad(BASE_CAMERA_FOV / 2));
// Mobile's steeper overview fits the tile ring without reserving room for the tabletop trim.
const COMPACT_OVERVIEW_HALF_WIDTH_TAN = 0.61;
const COMPACT_OVERVIEW_HALF_HEIGHT_TAN = 0.56;
const DESKTOP_OVERVIEW_HALF_WIDTH_TAN = 0.72;
const TAP_SLOP_SQ = 6 * 6;

export interface SceneCallbacks {
  onTileClick: (tileIndex: number) => void;
  onTileHover?: (tileIndex: number | null) => void;
  onDiceSettled?: (dice: [number, number]) => void;
  onStepHop?: () => void;
  onTurnAnimationComplete?: () => void;
}

interface FloatingPopup {
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
  texture: THREE.CanvasTexture;
  startY: number;
  elapsed: number;
  duration: number;
}

interface PointerContact {
  id: number;
  isTouch: boolean;
  x: number;
  y: number;
}

export class ShawarmolyScene {
  private readonly container: HTMLElement;
  private readonly callbacks: SceneCallbacks;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly board: ShawarmolyBoard;
  private readonly pieces: PieceController;
  private readonly dice: DiceController;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly tileMeshes: THREE.Mesh[];
  private readonly tileHits: THREE.Intersection[] = [];
  private readonly popups: FloatingPopup[] = [];

  private preset: CameraPreset = 'isometric';
  private activeTurnPlayerId: string | null = null;
  private lastDiceTimestamp = 0;
  private hoveredTile: number | null = null;

  // Turn choreography animation state
  private pendingDiceResult: [number, number] | null = null;
  private wasDiceRolling = false;
  private turnAnimActive = false;
  private landingBeatRemaining = 0;
  private readonly deferredPopups: Array<{ tileIndex: number; text: string; color: string }> = [];

  // Smooth spherical camera state
  private currentTarget = new THREE.Vector3(0, 0.3, 0);
  private desiredTarget = new THREE.Vector3(0, 0.3, 0);
  private currentSpherical = new THREE.Spherical(23.5, 0.84, 0.42);
  private desiredSpherical = new THREE.Spherical(23.5, 0.84, 0.42);
  private readonly cameraOffset = new THREE.Vector3();
  private readonly panForward = new THREE.Vector3();
  private readonly panRight = new THREE.Vector3();
  private readonly renderSize = new THREE.Vector2();
  private readonly compactViewport = window.matchMedia(COMPACT_VIEWPORT);
  private touchPanPerPixel = 0;

  // Capture all board contacts; the first two touches drive a pinch.
  private readonly pointers: PointerContact[] = [];
  private readonly tapStart = new THREE.Vector2();
  private tapPending = false;
  private dragMode: 'orbit' | 'pan' = 'orbit';

  private rafId: number | null = null;
  private lastTime = performance.now();
  private elapsed = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver | null = null;

  // Hafla Heat visual atmosphere state
  private ambientLight!: THREE.AmbientLight;
  private hemiLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private readonly baseSkyColor = new THREE.Color(0xf9ebd4);
  private readonly heatSkyColor = new THREE.Color(0xfde6c4);
  private readonly baseSunColor = new THREE.Color(0xffe9bd);
  private readonly heatSunColor = new THREE.Color(0xffd08a);
  private readonly baseHemiGroundColor = new THREE.Color(0xd47948);
  private readonly heatHemiGroundColor = new THREE.Color(0xe6683c);
  private currentHeatFactor = 0;
  private targetHeatFactor = 0;

  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerEndBound: (e: PointerEvent) => void;
  private readonly onPointerLeaveBound: (e: PointerEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onContextMenuBound: (e: MouseEvent) => void;
  private readonly onWindowResizeBound: () => void;

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf9ebd4);
    this.scene.fog = new THREE.FogExp2(0xf9ebd4, 0.011);

    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    this.camera = new THREE.PerspectiveCamera(BASE_CAMERA_FOV, width / height, 0.5, 120);
    this.updateCameraLens(width, height);
    this.setCameraPreset('isometric');
    this.updateCameraTransform(1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    const maxPixelRatio = window.matchMedia('(pointer: coarse)').matches ? 1.5 : 2;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.cursor = 'grab';
    this.renderer.domElement.style.touchAction = 'none';

    container.appendChild(this.renderer.domElement);

    this.setupLighting();

    this.board = new ShawarmolyBoard();
    this.tileMeshes = Array.from(this.board.tileMeshes.values());
    this.scene.add(this.board.group);

    this.pieces = new PieceController();
    container.appendChild(this.pieces.nameplates);
    this.scene.add(this.pieces.group);

    this.dice = new DiceController();
    this.scene.add(this.dice.group);

    // Bind input events
    const dom = this.renderer.domElement;
    this.onPointerDownBound = this.handlePointerDown.bind(this);
    this.onPointerMoveBound = this.handlePointerMove.bind(this);
    this.onPointerEndBound = this.handlePointerEnd.bind(this);
    this.onPointerLeaveBound = this.handlePointerLeave.bind(this);
    this.onWheelBound = this.handleWheel.bind(this);
    this.onContextMenuBound = (e: MouseEvent) => e.preventDefault();
    this.onWindowResizeBound = this.handleResize.bind(this);

    dom.addEventListener('pointerdown', this.onPointerDownBound);
    dom.addEventListener('pointermove', this.onPointerMoveBound);
    dom.addEventListener('pointerup', this.onPointerEndBound);
    dom.addEventListener('pointercancel', this.onPointerEndBound);
    dom.addEventListener('lostpointercapture', this.onPointerEndBound);
    dom.addEventListener('pointerleave', this.onPointerLeaveBound);
    dom.addEventListener('wheel', this.onWheelBound, { passive: false });
    dom.addEventListener('contextmenu', this.onContextMenuBound);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.onWindowResizeBound);
      this.resizeObserver.observe(container);
    }
    window.addEventListener('resize', this.onWindowResizeBound);

    this.lastTime = performance.now();
    this.animate();
  }

  private setupLighting(): void {
    this.ambientLight = new THREE.AmbientLight(0xfff1dc, 0.42);
    this.scene.add(this.ambientLight);

    this.hemiLight = new THREE.HemisphereLight(0xfff7e6, 0xd47948, 1.05);
    this.hemiLight.position.set(0, 18, 0);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffe9bd, 2.05);
    this.sunLight.position.set(14, 22, 13);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 55;
    this.sunLight.shadow.camera.left = -15.5;
    this.sunLight.shadow.camera.right = 15.5;
    this.sunLight.shadow.camera.top = 15.5;
    this.sunLight.shadow.camera.bottom = -15.5;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.scene.add(this.sunLight);

    // Soft cool rim fill from opposite side for crisp cel-shaded silhouette separation
    const rimLight = new THREE.DirectionalLight(0xdbeafe, 0.45);
    rimLight.position.set(-14, 10, -12);
    this.scene.add(rimLight);
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.updateCameraLens(width, height);
    this.renderer.getSize(this.renderSize);
    if (width !== this.renderSize.x || height !== this.renderSize.y) {
      this.renderer.setSize(width, height, false);
    }
  }

  private updateCameraLens(width: number, height: number): void {
    const aspect = width / height;
    const compact = this.compactViewport.matches;
    const halfFovTan = compact
      ? Math.max(COMPACT_OVERVIEW_HALF_HEIGHT_TAN, COMPACT_OVERVIEW_HALF_WIDTH_TAN / aspect)
      : Math.max(BASE_HALF_FOV_TAN, DESKTOP_OVERVIEW_HALF_WIDTH_TAN / aspect);
    this.camera.aspect = aspect;
    this.camera.zoom = BASE_HALF_FOV_TAN / halfFovTan;
    this.camera.updateProjectionMatrix();
    this.touchPanPerPixel = (2 * halfFovTan) / height;
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0 && e.button !== 2) return;
    const isTouch = e.pointerType === 'touch';
    const first = this.pointers[0];
    if (first && (!first.isTouch || !isTouch)) return;

    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.pointers.push({ id: e.pointerId, isTouch, x: e.clientX, y: e.clientY });
    this.tapPending = !first && e.button === 0;
    if (!first) {
      this.tapStart.set(e.clientX, e.clientY);
      this.dragMode = !isTouch && (e.button === 2 || e.shiftKey) ? 'pan' : 'orbit';
    }
    this.setHoveredTile(null);
  }

  private handlePointerMove(e: PointerEvent): void {
    if (this.pointers.length === 0) {
      if (e.pointerType !== 'touch') {
        this.setHoveredTile(this.tileAtPointer(e.clientX, e.clientY));
      }
      return;
    }

    const index = this.pointerIndex(e.pointerId);
    if (index < 0) return;
    const pointer = this.pointers[index];
    let dx = e.clientX - pointer.x;
    let dy = e.clientY - pointer.y;
    if (index < 2 && this.pointers.length > 1) {
      const other = this.pointers[1 - index];
      const prevDistance = Math.hypot(pointer.x - other.x, pointer.y - other.y);
      const distance = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      this.zoomBy(Math.max(1, prevDistance) / Math.max(1, distance));
      this.panCamera(dx / 2, dy / 2, true);
    } else if (index === 0) {
      if (this.tapPending && this.outsideTapSlop(e.clientX, e.clientY)) {
        this.tapPending = false;
        if (pointer.isTouch) {
          dx = e.clientX - this.tapStart.x;
          dy = e.clientY - this.tapStart.y;
        }
      }
      if (this.dragMode === 'pan') {
        this.panCamera(dx, dy, false);
      } else if (!pointer.isTouch || !this.tapPending) {
        this.desiredSpherical.theta -= dx * 0.007;
        this.desiredSpherical.phi = THREE.MathUtils.clamp(
          this.desiredSpherical.phi - dy * 0.007,
          0.25,
          1.28,
        );
      }
    }
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  }

  private handlePointerEnd(e: PointerEvent): void {
    const index = this.pointerIndex(e.pointerId);
    if (index < 0) return;
    const isTouch = this.pointers[index].isTouch;
    const released = e.type === 'pointerup';
    const inspect =
      released && this.tapPending && e.button === 0 && !this.outsideTapSlop(e.clientX, e.clientY);
    this.pointers.splice(index, 1);
    this.tapPending = false;

    if (released && (inspect || !isTouch)) {
      const hitTile = this.tileAtPointer(e.clientX, e.clientY);
      if (!isTouch) this.setHoveredTile(hitTile);
      if (inspect && hitTile !== null) this.callbacks.onTileClick(hitTile);
    }
  }

  private handlePointerLeave(e: PointerEvent): void {
    if (e.pointerType !== 'touch') this.setHoveredTile(null);
  }

  private pointerIndex(id: number): number {
    for (let i = 0; i < this.pointers.length; i++) {
      if (this.pointers[i].id === id) return i;
    }
    return -1;
  }

  private outsideTapSlop(x: number, y: number): boolean {
    const dx = x - this.tapStart.x;
    const dy = y - this.tapStart.y;
    return dx * dx + dy * dy > TAP_SLOP_SQ;
  }

  private panCamera(dx: number, dy: number, isTouch: boolean): void {
    const panScale = this.desiredSpherical.radius * (isTouch ? this.touchPanPerPixel : 0.0014);
    this.camera.getWorldDirection(this.panForward);
    this.panForward.y = 0;
    this.panForward.normalize();
    this.panRight.set(-this.panForward.z, 0, this.panForward.x);

    this.desiredTarget.addScaledVector(this.panRight, -dx * panScale);
    this.desiredTarget.addScaledVector(this.panForward, dy * panScale);
    this.desiredTarget.x = THREE.MathUtils.clamp(this.desiredTarget.x, -11, 11);
    this.desiredTarget.z = THREE.MathUtils.clamp(this.desiredTarget.z, -11, 11);
  }

  private setHoveredTile(tileIndex: number | null): void {
    if (this.hoveredTile === tileIndex) return;
    this.hoveredTile = tileIndex;
    this.board.setHoverTile(tileIndex);
    this.renderer.domElement.style.cursor = tileIndex !== null ? 'pointer' : 'grab';
    this.callbacks.onTileHover?.(tileIndex);
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    this.zoomBy(1 + Math.sign(e.deltaY) * 0.08);
  }

  public zoomBy(factor: number): void {
    this.desiredSpherical.radius = THREE.MathUtils.clamp(
      this.desiredSpherical.radius * factor,
      7.5,
      36,
    );
  }

  private tileAtPointer(x: number, y: number): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      x < rect.left ||
      x > rect.right ||
      y < rect.top ||
      y > rect.bottom
    ) {
      return null;
    }
    this.pointerNdc.set(
      ((x - rect.left) / rect.width) * 2 - 1,
      1 - ((y - rect.top) / rect.height) * 2,
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    this.raycaster.intersectObjects(this.tileMeshes, false, this.tileHits);
    const idx = this.tileHits[0]?.object.userData.tileIndex;
    this.tileHits.length = 0;
    return typeof idx === 'number' ? idx : null;
  }

  public setCameraPreset(preset: CameraPreset): void {
    this.preset = preset;
    switch (preset) {
      case 'isometric':
        this.desiredTarget.set(0, 0.3, 0);
        if (this.compactViewport.matches) {
          this.desiredSpherical.set(23.5, 0.52, 0.16);
        } else {
          this.desiredSpherical.set(23.5, 0.84, 0.42);
        }
        break;
      case 'top':
        this.desiredTarget.set(0, 0.2, 0);
        this.desiredSpherical.set(24.5, 0.27, 0);
        break;
      case 'follow':
        this.desiredSpherical.set(12.5, 0.86, this.desiredSpherical.theta);
        break;
      case 'plaza':
        this.desiredTarget.set(0, 1.15, 1.35);
        this.desiredSpherical.set(10.2, 1.1, 0.35);
        break;
    }
  }

  public focusTile(tileIndex: number): void {
    const tf = getTileWorldTransform(tileIndex);
    this.preset = 'isometric';
    this.desiredTarget.set(tf.x * 0.72, TILE_TOP_Y + 0.25, tf.z * 0.72);
    this.desiredSpherical.radius = Math.min(this.desiredSpherical.radius, 17.5);
  }

  public setSelectedTile(tileIndex: number | null): void {
    this.board.setSelectedTile(tileIndex);
  }

  public spawnFloatingText(tileIndex: number, text: string, color = '#facc15'): void {
    const tf = getTileWorldTransform(tileIndex);
    const nearbyRecent = this.popups.filter(
      (p) =>
        p.elapsed < 0.55 &&
        Math.hypot(p.sprite.position.x - tf.x, p.sprite.position.z - tf.z) < 0.8,
    ).length;
    const texture = createFloatingTextTexture(text, color);
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      opacity: 1,
      depthTest: false,
    });
    const sprite = new THREE.Sprite(material);
    const startY = TILE_TOP_Y + 1.55 + nearbyRecent * 0.7;
    sprite.position.set(tf.x, startY, tf.z);
    sprite.scale.set(2.9, 0.92, 1);
    sprite.renderOrder = 20 + nearbyRecent;
    this.scene.add(sprite);

    this.popups.push({
      sprite,
      material,
      texture,
      startY,
      elapsed: 0,
      duration: 1.65,
    });
  }

  public isTurnAnimating(): boolean {
    return this.turnAnimActive || this.dice.isRolling() || this.pieces.isAnimating();
  }

  private flushDeferredPopups(): void {
    if (this.deferredPopups.length === 0) return;
    const toSpawn = this.deferredPopups.splice(0, this.deferredPopups.length);
    for (const p of toSpawn) {
      this.spawnFloatingText(p.tileIndex, p.text, p.color);
    }
  }

  public restoreState(state: GameState): void {
    this.syncBoardState(state);
    const lastDice = state.status === 'lobby' ? null : state.lastDice;
    this.lastDiceTimestamp = lastDice?.rolledAt ?? 0;
    this.pendingDiceResult = null;
    this.wasDiceRolling = false;
    this.turnAnimActive = false;
    this.landingBeatRemaining = 0;
    this.deferredPopups.length = 0;
    this.clearPopups();
    this.dice.setResult(lastDice?.die1, lastDice?.die2);
    this.pieces.syncPlayers(state, undefined, { snap: true });
  }

  private syncBoardState(state: GameState): void {
    this.board.syncProperties(state);
    this.activeTurnPlayerId =
      state.status === 'playing' ? (state.turnOrder[state.currentTurnIndex] ?? null) : null;

    const effectiveHeat =
      state.status === 'lobby' || !state.settings.roguelikeMode
        ? 1
        : Math.max(1, state.heatLevel ?? 1);
    this.targetHeatFactor = THREE.MathUtils.clamp((effectiveHeat - 1) / 2, 0, 1);
  }

  public syncState(state: GameState, events: GameEvent[]): void {
    if (state.status === 'lobby') {
      this.restoreState(state);
      return;
    }
    this.syncBoardState(state);

    // Detect whether a new dice roll is starting
    let rolledDice: [number, number] | null = null;
    for (const ev of events) {
      if (ev.type === 'diceRolled' && ev.dice) {
        rolledDice = ev.dice;
        break;
      }
    }

    // HTTP polling can miss older events once the server's event buffer rolls over.
    if (!rolledDice && state.lastDice && state.lastDice.rolledAt > this.lastDiceTimestamp) {
      rolledDice = [state.lastDice.die1, state.lastDice.die2];
    }
    if (rolledDice && state.lastDice) {
      this.lastDiceTimestamp = state.lastDice.rolledAt;
    }

    const getPlayerTile = (id?: string): number =>
      id ? (state.players.find((p) => p.id === id)?.position ?? 0) : 0;

    const popupsToHandle: Array<{ tileIndex: number; text: string; color: string }> = [];
    for (const ev of events) {
      if (ev.type === 'playerMoved' && ev.amount !== undefined) {
        popupsToHandle.push({
          tileIndex: 0,
          text: `+${CURRENCY_SYMBOL}${ev.amount}`,
          color: '#22c55e',
        });
      } else if (ev.type === 'propertyBought' && ev.tileIndex !== undefined) {
        const label =
          ev.amount !== undefined ? `BOUGHT! -${CURRENCY_SYMBOL}${ev.amount}` : 'BOUGHT!';
        popupsToHandle.push({ tileIndex: ev.tileIndex, text: label, color: '#22c55e' });
      } else if (ev.type === 'rentPaid' && ev.tileIndex !== undefined) {
        popupsToHandle.push({
          tileIndex: ev.tileIndex,
          text: `-${CURRENCY_SYMBOL}${ev.amount ?? 0}`,
          color: '#ef4444',
        });
      } else if (ev.type === 'upgraded' && ev.tileIndex !== undefined) {
        popupsToHandle.push({ tileIndex: ev.tileIndex, text: 'BASTA UP!', color: '#facc15' });
      } else if (ev.type === 'jailed') {
        popupsToHandle.push({ tileIndex: JAIL_TILE_INDEX, text: 'AUDIT!', color: '#f97316' });
      } else if (ev.type === 'auctionWon' && ev.tileIndex !== undefined) {
        popupsToHandle.push({
          tileIndex: ev.tileIndex,
          text: `SOLD ${CURRENCY_SYMBOL}${ev.amount ?? 0}!`,
          color: '#38bdf8',
        });
      } else if (ev.type === 'boonChosen') {
        popupsToHandle.push({
          tileIndex: ev.tileIndex ?? getPlayerTile(ev.playerId),
          text: '👑 BOON!',
          color: '#facc15',
        });
      } else if (ev.type === 'critRent') {
        popupsToHandle.push({
          tileIndex: ev.tileIndex ?? getPlayerTile(ev.playerId),
          text: `🔥 2× CRIT! -${CURRENCY_SYMBOL}${ev.amount ?? 0}`,
          color: '#ef4444',
        });
      } else if (ev.type === 'lightningZap') {
        popupsToHandle.push({
          tileIndex: ev.tileIndex ?? getPlayerTile(ev.targetPlayerId ?? ev.playerId),
          text: `⚡ ZAP! -${CURRENCY_SYMBOL}${ev.amount ?? 0}`,
          color: '#f97316',
        });
      } else if (ev.type === 'haflaHeatUp') {
        popupsToHandle.push({
          tileIndex: 0,
          text: `🔥 HEAT LV.${state.heatLevel}!`,
          color: '#f97316',
        });
      } else if (ev.type === 'diceRerolled') {
        popupsToHandle.push({
          tileIndex: ev.tileIndex ?? getPlayerTile(ev.playerId),
          text: '⚡ FATED DASH!',
          color: '#06b6d4',
        });
      } else if (ev.type === 'minigameStarted') {
        popupsToHandle.push({
          tileIndex: ev.tileIndex ?? getPlayerTile(ev.playerId),
          text: '⚔️ SHOWDOWN!',
          color: '#f97316',
        });
      } else if (ev.type === 'minigameFinished') {
        popupsToHandle.push({
          tileIndex: ev.tileIndex ?? getPlayerTile(ev.playerId),
          text: `🏆 +${CURRENCY_SYMBOL}${ev.amount ?? 0}!`,
          color: '#facc15',
        });
      }
    }

    if (rolledDice) {
      this.flushDeferredPopups();
      this.dice.rollTo(rolledDice[0], rolledDice[1]);
      this.pendingDiceResult = rolledDice;
      this.wasDiceRolling = true;
      this.pieces.syncPlayers(state, events, {
        startDelay: 1.08,
        onStepHop: this.callbacks.onStepHop,
      });
      this.turnAnimActive = true;
      this.landingBeatRemaining = 0.35;
      this.deferredPopups.push(...popupsToHandle);
    } else {
      this.pieces.syncPlayers(state, events, {
        startDelay: 0,
        onStepHop: this.callbacks.onStepHop,
      });
      if (this.pieces.isAnimating()) {
        if (!this.turnAnimActive) {
          this.turnAnimActive = true;
          this.landingBeatRemaining = 0.3;
        }
        this.deferredPopups.push(...popupsToHandle);
      } else if (this.turnAnimActive) {
        this.deferredPopups.push(...popupsToHandle);
      } else {
        for (const p of popupsToHandle) {
          this.spawnFloatingText(p.tileIndex, p.text, p.color);
        }
      }
    }
  }

  private updateCameraTransform(alpha: number): void {
    if (this.preset === 'follow' && this.activeTurnPlayerId && this.pointers.length === 0) {
      const playerPos = this.pieces.getPlayerWorldPosition(this.activeTurnPlayerId);
      if (playerPos) {
        this.desiredTarget.set(playerPos.x * 0.78, TILE_TOP_Y + 0.4, playerPos.z * 0.78);
      }
    }

    this.currentTarget.lerp(this.desiredTarget, alpha);
    this.currentSpherical.radius = THREE.MathUtils.lerp(
      this.currentSpherical.radius,
      this.desiredSpherical.radius,
      alpha,
    );
    this.currentSpherical.phi = THREE.MathUtils.lerp(
      this.currentSpherical.phi,
      this.desiredSpherical.phi,
      alpha,
    );
    this.currentSpherical.theta = THREE.MathUtils.lerp(
      this.currentSpherical.theta,
      this.desiredSpherical.theta,
      alpha,
    );

    this.cameraOffset.setFromSpherical(this.currentSpherical);
    this.camera.position.copy(this.currentTarget).add(this.cameraOffset);
    this.camera.lookAt(this.currentTarget);
  }

  private clearPopups(): void {
    for (const p of this.popups) {
      this.scene.remove(p.sprite);
      p.material.dispose();
      p.texture.dispose();
    }
    this.popups.length = 0;
  }

  private updatePopups(dt: number): void {
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.elapsed += dt;
      const t = Math.min(1, p.elapsed / p.duration);

      p.sprite.position.y = p.startY + t * 1.45;
      p.material.opacity = t < 0.7 ? 1 : 1 - (t - 0.7) / 0.3;

      const popScale =
        t < 0.15 ? 0.6 + (t / 0.15) * 0.48 : 1.08 - Math.min(0.08, (t - 0.15) * 0.15);
      p.sprite.scale.set(2.9 * popScale, 0.92 * popScale, 1);

      if (t >= 1) {
        this.scene.remove(p.sprite);
        p.material.dispose();
        p.texture.dispose();
        this.popups.splice(i, 1);
      }
    }
  }

  private updateHeatAtmosphere(dt: number): void {
    const diff = Math.abs(this.currentHeatFactor - this.targetHeatFactor);
    if (diff < 0.0005) {
      return;
    }
    this.currentHeatFactor =
      diff < 0.002
        ? this.targetHeatFactor
        : THREE.MathUtils.lerp(
            this.currentHeatFactor,
            this.targetHeatFactor,
            Math.min(1, dt * 3.5),
          );

    if (this.scene.background instanceof THREE.Color) {
      this.scene.background.copy(this.baseSkyColor).lerp(this.heatSkyColor, this.currentHeatFactor);
    }
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(this.baseSkyColor).lerp(this.heatSkyColor, this.currentHeatFactor);
      this.scene.fog.density = THREE.MathUtils.lerp(0.011, 0.0135, this.currentHeatFactor);
    }
    this.sunLight.color.copy(this.baseSunColor).lerp(this.heatSunColor, this.currentHeatFactor);
    this.sunLight.intensity = THREE.MathUtils.lerp(2.05, 2.25, this.currentHeatFactor);
    this.ambientLight.intensity = THREE.MathUtils.lerp(0.42, 0.5, this.currentHeatFactor);
    this.hemiLight.groundColor
      .copy(this.baseHemiGroundColor)
      .lerp(this.heatHemiGroundColor, this.currentHeatFactor);
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);

    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.elapsed += dt;

    this.board.update(dt, this.elapsed);
    this.pieces.update(dt, this.elapsed);
    this.dice.update(dt);

    if (this.wasDiceRolling && !this.dice.isRolling()) {
      this.wasDiceRolling = false;
      const result = this.pendingDiceResult;
      this.pendingDiceResult = null;
      if (result) {
        this.callbacks.onDiceSettled?.(result);
      }
    }

    if (this.turnAnimActive && !this.dice.isRolling() && !this.pieces.isAnimating()) {
      this.flushDeferredPopups();
      this.landingBeatRemaining -= dt;
      if (this.landingBeatRemaining <= 0) {
        this.landingBeatRemaining = 0;
        this.turnAnimActive = false;
        this.callbacks.onTurnAnimationComplete?.();
      }
    }

    this.updatePopups(dt);
    this.updateHeatAtmosphere(dt);
    this.updateCameraTransform(Math.min(1, dt * 7.5));

    this.renderer.render(this.scene, this.camera);
    this.renderer.getSize(this.renderSize);
    this.pieces.positionNameplates(this.camera, this.renderSize.x, this.renderSize.y);
  };

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointerdown', this.onPointerDownBound);
    dom.removeEventListener('pointermove', this.onPointerMoveBound);
    dom.removeEventListener('pointerup', this.onPointerEndBound);
    dom.removeEventListener('pointercancel', this.onPointerEndBound);
    dom.removeEventListener('lostpointercapture', this.onPointerEndBound);
    dom.removeEventListener('pointerleave', this.onPointerLeaveBound);
    dom.removeEventListener('wheel', this.onWheelBound);
    dom.removeEventListener('contextmenu', this.onContextMenuBound);
    window.removeEventListener('resize', this.onWindowResizeBound);
    for (const { id } of this.pointers) {
      if (dom.hasPointerCapture(id)) dom.releasePointerCapture(id);
    }
    this.pointers.length = 0;

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    this.clearPopups();

    this.board.dispose();
    this.pieces.dispose();
    this.dice.dispose();
    this.renderer.dispose();

    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
