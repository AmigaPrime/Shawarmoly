import * as THREE from 'three';
import { CURRENCY_SYMBOL, JAIL_TILE_INDEX } from '../../shared/constants';
import type { GameEvent, GameState } from '../../shared/types';
import { ShawarmolyBoard, TILE_TOP_Y, getTileWorldTransform } from './boardMesh';
import { createFloatingTextTexture } from './materials';
import { DiceController, PieceController } from './piecesAndDice';

export type CameraPreset = 'isometric' | 'top' | 'follow' | 'plaza';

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
  private deferredPopups: Array<{ tileIndex: number; text: string; color: string }> = [];

  // Smooth spherical camera state
  private currentTarget = new THREE.Vector3(0, 0.3, 0);
  private desiredTarget = new THREE.Vector3(0, 0.3, 0);
  private currentSpherical = new THREE.Spherical(23.5, 0.84, 0.42);
  private desiredSpherical = new THREE.Spherical(23.5, 0.84, 0.42);

  // Pointer & touch interaction state
  private isDragging = false;
  private dragMode: 'orbit' | 'pan' = 'orbit';
  private prevPointerPos = { x: 0, y: 0 };
  private pointerMovedDist = 0;
  private activePinchDist: number | null = null;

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
  private readonly onPointerUpBound: (e: PointerEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onContextMenuBound: (e: MouseEvent) => void;
  private readonly onTouchStartBound: (e: TouchEvent) => void;
  private readonly onTouchMoveBound: (e: TouchEvent) => void;
  private readonly onTouchEndBound: () => void;
  private readonly onWindowResizeBound: () => void;

  constructor(container: HTMLElement, callbacks: SceneCallbacks) {
    this.container = container;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xf9ebd4);
    this.scene.fog = new THREE.FogExp2(0xf9ebd4, 0.011);

    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);

    this.camera = new THREE.PerspectiveCamera(44, width / height, 0.5, 120);
    this.updateCameraTransform(1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';

    container.appendChild(this.renderer.domElement);

    this.setupLighting();

    this.board = new ShawarmolyBoard();
    this.scene.add(this.board.group);

    this.pieces = new PieceController();
    this.scene.add(this.pieces.group);

    this.dice = new DiceController();
    this.scene.add(this.dice.group);

    // Bind input events
    const dom = this.renderer.domElement;
    this.onPointerDownBound = this.handlePointerDown.bind(this);
    this.onPointerMoveBound = this.handlePointerMove.bind(this);
    this.onPointerUpBound = this.handlePointerUp.bind(this);
    this.onWheelBound = this.handleWheel.bind(this);
    this.onContextMenuBound = (e: MouseEvent) => e.preventDefault();
    this.onTouchStartBound = this.handleTouchStart.bind(this);
    this.onTouchMoveBound = this.handleTouchMove.bind(this);
    this.onTouchEndBound = () => {
      this.activePinchDist = null;
    };
    this.onWindowResizeBound = this.handleResize.bind(this);

    dom.addEventListener('pointerdown', this.onPointerDownBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    dom.addEventListener('wheel', this.onWheelBound, { passive: false });
    dom.addEventListener('contextmenu', this.onContextMenuBound);
    dom.addEventListener('touchstart', this.onTouchStartBound, { passive: true });
    dom.addEventListener('touchmove', this.onTouchMoveBound, { passive: false });
    dom.addEventListener('touchend', this.onTouchEndBound);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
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
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private handlePointerDown(e: PointerEvent): void {
    this.isDragging = true;
    this.dragMode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
    this.prevPointerPos = { x: e.clientX, y: e.clientY };
    this.pointerMovedDist = 0;
  }

  private handlePointerMove(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    }

    if (this.isDragging) {
      const dx = e.clientX - this.prevPointerPos.x;
      const dy = e.clientY - this.prevPointerPos.y;
      this.prevPointerPos = { x: e.clientX, y: e.clientY };
      this.pointerMovedDist += Math.hypot(dx, dy);

      if (this.dragMode === 'orbit') {
        this.desiredSpherical.theta -= dx * 0.007;
        this.desiredSpherical.phi = THREE.MathUtils.clamp(
          this.desiredSpherical.phi - dy * 0.007,
          0.25,
          1.28,
        );
      } else {
        const panScale = this.desiredSpherical.radius * 0.0014;
        const forward = new THREE.Vector3();
        this.camera.getWorldDirection(forward);
        forward.y = 0;
        forward.normalize();
        const right = new THREE.Vector3()
          .crossVectors(forward, new THREE.Vector3(0, 1, 0))
          .normalize();

        this.desiredTarget.addScaledVector(right, -dx * panScale);
        this.desiredTarget.addScaledVector(forward, dy * panScale);
        this.desiredTarget.x = THREE.MathUtils.clamp(this.desiredTarget.x, -11, 11);
        this.desiredTarget.z = THREE.MathUtils.clamp(this.desiredTarget.z, -11, 11);
      }
      return;
    }

    // Hover raycast only when pointer is over the canvas
    if (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    ) {
      const hitTile = this.raycastTile();
      if (hitTile !== this.hoveredTile) {
        this.hoveredTile = hitTile;
        this.board.setHoverTile(hitTile);
        this.renderer.domElement.style.cursor = hitTile !== null ? 'pointer' : 'grab';
        this.callbacks.onTileHover?.(hitTile);
      }
    }
  }

  private handlePointerUp(e: PointerEvent): void {
    const wasDragging = this.isDragging;
    this.isDragging = false;
    if (!wasDragging) return;

    if (e.button === 0 && this.pointerMovedDist <= 6) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        const hitTile = this.raycastTile();
        if (hitTile !== null) {
          this.callbacks.onTileClick(hitTile);
        }
      }
    }
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    const factor = 1 + Math.sign(e.deltaY) * 0.08;
    this.desiredSpherical.radius = THREE.MathUtils.clamp(
      this.desiredSpherical.radius * factor,
      7.5,
      36,
    );
  }

  private handleTouchStart(e: TouchEvent): void {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      this.activePinchDist = Math.hypot(dx, dy);
    }
  }

  private handleTouchMove(e: TouchEvent): void {
    if (e.touches.length === 2 && this.activePinchDist !== null) {
      e.preventDefault();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const ratio = this.activePinchDist / Math.max(1, dist);
      this.desiredSpherical.radius = THREE.MathUtils.clamp(
        this.desiredSpherical.radius * ratio,
        7.5,
        36,
      );
      this.activePinchDist = dist;
    }
  }

  private raycastTile(): number | null {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const meshes = Array.from(this.board.tileMeshes.values());
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    const idx = hits[0].object.userData.tileIndex;
    return typeof idx === 'number' ? idx : null;
  }

  public setCameraPreset(preset: CameraPreset): void {
    this.preset = preset;
    switch (preset) {
      case 'isometric':
        this.desiredTarget.set(0, 0.3, 0);
        this.desiredSpherical.set(23.5, 0.84, 0.42);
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

  public syncState(state: GameState, events?: GameEvent[]): void {
    this.board.syncProperties(state);
    this.activeTurnPlayerId =
      state.status === 'playing' ? (state.turnOrder[state.currentTurnIndex] ?? null) : null;

    const effectiveHeat =
      state.status === 'lobby' || !state.settings.roguelikeMode
        ? 1
        : Math.max(1, state.heatLevel ?? 1);
    this.targetHeatFactor = THREE.MathUtils.clamp((effectiveHeat - 1) / 2, 0, 1);

    if (state.status === 'lobby') {
      this.turnAnimActive = false;
      this.wasDiceRolling = false;
      this.pendingDiceResult = null;
      this.landingBeatRemaining = 0;
      this.deferredPopups = [];
      this.pieces.syncPlayers(state, events, {
        startDelay: 0,
        onStepHop: this.callbacks.onStepHop,
      });
      return;
    }

    // Detect whether a new dice roll is starting
    let rolledDice: [number, number] | null = null;
    if (events) {
      for (const ev of events) {
        if (ev.type === 'diceRolled' && ev.dice) {
          rolledDice = [ev.dice[0], ev.dice[1]];
          if (state.lastDice) {
            this.lastDiceTimestamp = state.lastDice.rolledAt;
          }
          break;
        }
      }
    }

    if (!rolledDice && state.lastDice && state.lastDice.rolledAt > this.lastDiceTimestamp) {
      this.lastDiceTimestamp = state.lastDice.rolledAt;
      rolledDice = [state.lastDice.die1, state.lastDice.die2];
    }

    const getPlayerTile = (id?: string): number =>
      id ? (state.players.find((p) => p.id === id)?.position ?? 0) : 0;

    const popupsToHandle: Array<{ tileIndex: number; text: string; color: string }> = [];
    if (events) {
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
    if (this.preset === 'follow' && this.activeTurnPlayerId && !this.isDragging) {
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

    const offset = new THREE.Vector3().setFromSpherical(this.currentSpherical);
    this.camera.position.copy(this.currentTarget).add(offset);
    this.camera.lookAt(this.currentTarget);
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
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    dom.removeEventListener('wheel', this.onWheelBound);
    dom.removeEventListener('contextmenu', this.onContextMenuBound);
    dom.removeEventListener('touchstart', this.onTouchStartBound);
    dom.removeEventListener('touchmove', this.onTouchMoveBound);
    dom.removeEventListener('touchend', this.onTouchEndBound);
    window.removeEventListener('resize', this.onWindowResizeBound);

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    for (const p of this.popups) {
      this.scene.remove(p.sprite);
      p.material.dispose();
      p.texture.dispose();
    }
    this.popups.length = 0;

    this.board.dispose();
    this.pieces.dispose();
    this.dice.dispose();
    this.renderer.dispose();

    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
