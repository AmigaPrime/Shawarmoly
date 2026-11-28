import { CURRENCY_SYMBOL, PIECE_CATALOG } from '../../shared/constants';
import { getMinigameDefinition } from '../../shared/minigames';
import type {
  GameState,
  MinigameDefinition,
  MinigameResult,
  MinigameState,
  PlayerState,
} from '../../shared/types';

export interface MinigameArenaCallbacks {
  onSubmitScore(minigameId: string, score: number): void;
  onTick?: () => void;
}

const INTRO_DURATION_MS = 4000;

interface ToppingDef {
  key: number;
  emoji: string;
  label: string;
  color: string;
}

const TOPPINGS: readonly ToppingDef[] = [
  { key: 1, emoji: '🥩', label: 'Meat', color: '#dc2626' },
  { key: 2, emoji: '🥭', label: 'Amba', color: '#f59e0b' },
  { key: 3, emoji: '🧄', label: 'Tahini', color: '#fde68a' },
  { key: 4, emoji: '🍟', label: 'Chips', color: '#facc15' },
  { key: 5, emoji: '🌶️', label: 'Skhug', color: '#16a34a' },
  { key: 6, emoji: '🥗', label: 'Salad', color: '#22c55e' },
];

type FallingKind = 'bamba' | 'pita' | 'audit';

interface FallingSpawn {
  spawnAtMs: number;
  kind: FallingKind;
  x: number;
  speed: number;
  radius: number;
}

interface ActiveFallingItem extends FallingSpawn {
  y: number;
  collected: boolean;
}

interface CanvasPopup {
  x: number;
  y: number;
  text: string;
  color: string;
  bornAt: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getPieceEmoji(player: PlayerState | null): string {
  if (!player) return '👨‍🍳';
  return PIECE_CATALOG.find((p) => p.id === player.piece)?.emoji ?? '👨‍🍳';
}

export function renderMinigameResultModal(
  root: HTMLElement,
  result: MinigameResult,
  state: GameState,
  onDismiss: () => void,
): void {
  const def = getMinigameDefinition(result.gameId);
  const challenger = state.players.find((p) => p.id === result.challengerId) ?? null;
  const opponent = state.players.find((p) => p.id === result.opponentId) ?? null;
  const winner = result.winnerId
    ? (state.players.find((p) => p.id === result.winnerId) ?? null)
    : null;

  const cScore = result.scores[result.challengerId] ?? 0;
  const oScore = result.scores[result.opponentId] ?? 0;
  const isTie = result.winnerId === null;

  const bannerHeadline = isTie
    ? '🤝 TIE GAME! NO STAKES EXCHANGED.'
    : `👑 ${escapeHtml(winner?.name ?? 'Champion')} WINS +${CURRENCY_SYMBOL}${result.stake}!`;

  root.innerHTML = `
    <div class="modal-backdrop" id="mg-result-backdrop">
      <div class="modal-card mg-result-card">
        <div class="mg-result-kicker">${def.emoji} ${escapeHtml(def.name)}</div>
        <h2 class="mg-result-title">⚔️ SHOWDOWN RESULT!</h2>
        <div class="mg-result-banner ${isTie ? 'is-tie' : ''}">${bannerHeadline}</div>

        <div class="mg-result-scores">
          <div class="mg-result-player ${result.winnerId === result.challengerId ? 'is-winner' : ''}">
            <div class="mg-result-avatar" style="background: ${challenger?.color ?? '#f97316'};">
              ${getPieceEmoji(challenger)}
            </div>
            <div class="mg-result-name">
              ${result.winnerId === result.challengerId ? '👑 ' : ''}${escapeHtml(challenger?.name ?? 'Challenger')}
            </div>
            <div class="mg-result-pts">${cScore} pts</div>
          </div>

          <div class="mg-result-vs">VS</div>

          <div class="mg-result-player ${result.winnerId === result.opponentId ? 'is-winner' : ''}">
            <div class="mg-result-avatar" style="background: ${opponent?.color ?? '#0ea5e9'};">
              ${getPieceEmoji(opponent)}
            </div>
            <div class="mg-result-name">
              ${result.winnerId === result.opponentId ? '👑 ' : ''}${escapeHtml(opponent?.name ?? 'Opponent')}
            </div>
            <div class="mg-result-pts">${oScore} pts</div>
          </div>
        </div>

        <p class="mg-result-summary">${escapeHtml(result.summary)}</p>

        <button type="button" class="btn btn-primary btn-lg" id="mg-result-dismiss" style="width: 100%;">
          🎲 BACK TO BOARD
        </button>
      </div>
    </div>
  `;

  root.querySelector('#mg-result-dismiss')?.addEventListener('click', onDismiss);
  root.querySelector('#mg-result-backdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) {
      onDismiss();
    }
  });
}

export class MinigameArena {
  private root: HTMLElement;
  private callbacks: MinigameArenaCallbacks;

  private activeMinigameId: string | null = null;
  private mode: 'none' | 'spectator' | 'intro' | 'playing' | 'submitted' = 'none';
  private submitted = false;
  private finalScore = 0;

  private rafId: number | null = null;
  private timers: number[] = [];
  private intervals: number[] = [];
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private keyupHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(root: HTMLElement, callbacks: MinigameArenaCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
  }

  mountOrUpdate(state: GameState, playerId: string): void {
    const mg = state.minigame;
    if (!mg) {
      this.unmount();
      return;
    }

    const isDuelist = playerId === mg.challengerId || playerId === mg.opponentId;

    // Already mounted for this minigame instance -> lightweight in-place update only!
    if (this.activeMinigameId === mg.id) {
      if (this.mode === 'spectator') {
        this.updateSpectatorInPlace(state, mg);
      } else if (this.mode === 'submitted') {
        this.updateSubmittedInPlace(state, mg, playerId);
      }
      return;
    }

    // Fresh mount for new minigame instance
    this.cleanupRun();
    this.activeMinigameId = mg.id;
    this.submitted = Object.prototype.hasOwnProperty.call(mg.scores, playerId);
    this.finalScore = this.submitted ? (mg.scores[playerId] ?? 0) : 0;

    if (!isDuelist) {
      this.mode = 'spectator';
      this.mountSpectator(state, mg);
      return;
    }

    if (this.submitted) {
      this.mode = 'submitted';
      this.renderWaitingState(state, mg, playerId);
      return;
    }

    this.mode = 'intro';
    this.startVsIntro(state, mg, playerId);
  }

  unmount(): void {
    if (this.activeMinigameId === null && this.mode === 'none') {
      return;
    }
    this.cleanupRun();
    this.activeMinigameId = null;
    this.mode = 'none';
    this.submitted = false;
    this.finalScore = 0;
    this.root.innerHTML = '';
  }

  destroy(): void {
    this.unmount();
  }

  private cleanupRun(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    for (const id of this.timers) {
      window.clearTimeout(id);
    }
    this.timers = [];
    for (const id of this.intervals) {
      window.clearInterval(id);
    }
    this.intervals = [];
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    if (this.keyupHandler) {
      window.removeEventListener('keyup', this.keyupHandler);
      this.keyupHandler = null;
    }
  }

  // =========================================================================
  // Spectator Mode (non-blocking top card so 3D board remains visible)
  // =========================================================================

  private mountSpectator(state: GameState, mg: MinigameState): void {
    const def = getMinigameDefinition(mg.gameId);
    const challenger = state.players.find((p) => p.id === mg.challengerId) ?? null;
    const opponent = state.players.find((p) => p.id === mg.opponentId) ?? null;

    this.root.innerHTML = `
      <div class="mg-spectator-wrap">
        <div class="mg-spectator-card">
          <div class="mg-spectator-header">
            <span class="mg-spectator-badge">⚔️ LIVE SHOWDOWN</span>
            <span class="mg-stake-pill">🏆 Up to ${CURRENCY_SYMBOL}${mg.stake}</span>
            <span class="mg-spectator-timer" id="mg-spec-timer">--s</span>
          </div>
          <div class="mg-spectator-title">
            ${def.emoji} ${escapeHtml(def.name)}
          </div>
          <div class="mg-spectator-duelists">
            <div class="mg-spec-duelist">
              <span class="mg-spec-avatar" style="background: ${challenger?.color ?? '#f97316'};">
                ${getPieceEmoji(challenger)}
              </span>
              <span class="mg-spec-name">${escapeHtml(challenger?.name ?? 'Chef A')}</span>
              <span class="badge" id="mg-spec-c-status">Playing...</span>
            </div>
            <span class="mg-spec-vs">VS</span>
            <div class="mg-spec-duelist">
              <span class="mg-spec-avatar" style="background: ${opponent?.color ?? '#0ea5e9'};">
                ${getPieceEmoji(opponent)}
              </span>
              <span class="mg-spec-name">${escapeHtml(opponent?.name ?? 'Chef B')}</span>
              <span class="badge" id="mg-spec-o-status">Playing...</span>
            </div>
          </div>
        </div>
      </div>
    `;

    this.updateSpectatorInPlace(state, mg);
    const interval = window.setInterval(() => {
      this.updateSpectatorTimer(mg.endsAt);
    }, 150);
    this.intervals.push(interval);
  }

  private updateSpectatorInPlace(_state: GameState, mg: MinigameState): void {
    const cSubmitted = Object.prototype.hasOwnProperty.call(mg.scores, mg.challengerId);
    const oSubmitted = Object.prototype.hasOwnProperty.call(mg.scores, mg.opponentId);

    const cEl = this.root.querySelector<HTMLElement>('#mg-spec-c-status');
    const oEl = this.root.querySelector<HTMLElement>('#mg-spec-o-status');
    if (cEl) {
      cEl.textContent = cSubmitted ? '✓ Submitted' : 'Playing...';
      cEl.className = `badge ${cSubmitted ? 'badge-ready' : ''}`;
    }
    if (oEl) {
      oEl.textContent = oSubmitted ? '✓ Submitted' : 'Playing...';
      oEl.className = `badge ${oSubmitted ? 'badge-ready' : ''}`;
    }
    this.updateSpectatorTimer(mg.endsAt);
  }

  private updateSpectatorTimer(endsAt: number): void {
    const timerEl = this.root.querySelector<HTMLElement>('#mg-spec-timer');
    if (!timerEl) return;
    const secs = Math.max(0, (endsAt - Date.now()) / 1000);
    timerEl.textContent = `${secs.toFixed(1)}s`;
  }

  // =========================================================================
  // VS Intro
  // =========================================================================

  private startVsIntro(state: GameState, mg: MinigameState, playerId: string): void {
    const def = getMinigameDefinition(mg.gameId);
    // A late mount can shorten or skip the intro, but never borrow play time.
    const startAt = Math.min(Date.now() + INTRO_DURATION_MS, mg.endsAt - def.durationMs);
    const startGame = () => {
      if (this.activeMinigameId !== mg.id || this.submitted) return;
      this.mode = 'playing';
      this.launchMiniGame(state, mg, def, playerId);
    };
    if (startAt <= Date.now()) {
      startGame();
      return;
    }

    const challenger = state.players.find((p) => p.id === mg.challengerId) ?? null;
    const opponent = state.players.find((p) => p.id === mg.opponentId) ?? null;

    this.root.innerHTML = `
      <div class="modal-backdrop mg-backdrop">
        <div class="modal-card mg-arena-card mg-intro-card" style="--mg-accent: ${def.accentColor};">
          <div class="mg-intro-kicker">⚔️ SHAWARMA SHOWDOWN!</div>
          <div class="mg-stake-pill mg-stake-pill-lg">🏆 Loser pays up to ${CURRENCY_SYMBOL}${mg.stake}</div>

          <div class="mg-vs-split">
            <div class="mg-vs-fighter ${mg.challengerId === playerId ? 'is-me' : ''}">
              <div class="mg-vs-avatar" style="background: ${challenger?.color ?? '#f97316'};">
                ${getPieceEmoji(challenger)}
              </div>
              <div class="mg-vs-name">${escapeHtml(challenger?.name ?? 'Challenger')}</div>
            </div>

            <div class="mg-vs-badge">VS</div>

            <div class="mg-vs-fighter ${mg.opponentId === playerId ? 'is-me' : ''}">
              <div class="mg-vs-avatar" style="background: ${opponent?.color ?? '#0ea5e9'};">
                ${getPieceEmoji(opponent)}
              </div>
              <div class="mg-vs-name">${escapeHtml(opponent?.name ?? 'Opponent')}</div>
            </div>
          </div>

          <div class="mg-intro-game-box">
            <div class="mg-intro-game-title">${def.emoji} ${escapeHtml(def.name)}</div>
            <div class="mg-intro-controls">${escapeHtml(def.instructions)}</div>
          </div>

          <div class="mg-countdown-text" id="mg-intro-countdown"></div>
        </div>
      </div>
    `;

    const cdEl = this.root.querySelector<HTMLElement>('#mg-intro-countdown');
    const updateCountdown = () => {
      const remaining = startAt - Date.now();
      if (remaining <= 0) {
        startGame();
        return;
      }

      const seconds = Math.ceil(remaining / 1000);
      const label = seconds > 3 ? 'GET READY' : String(seconds);
      if (cdEl && cdEl.textContent !== label) {
        cdEl.textContent = label;
        cdEl.classList.remove('is-pop');
        void cdEl.offsetWidth;
        cdEl.classList.add('is-pop');
      }
      this.timers.push(window.setTimeout(updateCountdown, remaining - (seconds - 1) * 1000));
    };
    updateCountdown();
  }

  // =========================================================================
  // Game Dispatcher & Waiting State
  // =========================================================================

  private launchMiniGame(
    state: GameState,
    mg: MinigameState,
    def: MinigameDefinition,
    playerId: string,
  ): void {
    this.cleanupRun();
    const durationMs = Math.min(def.durationMs, mg.endsAt - Date.now());
    if (durationMs <= 0) {
      this.submitScore(state, mg, def, playerId, 0);
      return;
    }

    switch (mg.gameId) {
      case 'spit-carve':
        this.runSpitCarve(state, mg, def, playerId, durationMs);
        break;
      case 'laffa-builder':
        this.runLaffaBuilder(state, mg, def, playerId, durationMs);
        break;
      case 'amba-pour':
        this.runAmbaPour(state, mg, def, playerId, durationMs);
        break;
      case 'bamba-catch':
        this.runBambaCatch(state, mg, def, playerId, durationMs);
        break;
    }
  }

  private submitScore(
    state: GameState,
    mg: MinigameState,
    def: MinigameDefinition,
    playerId: string,
    rawScore: number,
  ): void {
    if (this.submitted || this.activeMinigameId !== mg.id) return;
    this.submitted = true;
    this.cleanupRun();
    const clamped = Math.max(0, Math.min(def.maxScore, Math.round(rawScore)));
    this.finalScore = clamped;
    this.mode = 'submitted';
    this.callbacks.onSubmitScore(mg.id, clamped);
    this.renderWaitingState(state, mg, playerId);
  }

  private renderWaitingState(state: GameState, mg: MinigameState, playerId: string): void {
    const def = getMinigameDefinition(mg.gameId);
    const otherId = mg.challengerId === playerId ? mg.opponentId : mg.challengerId;
    const otherPlayer = state.players.find((p) => p.id === otherId) ?? null;
    const otherSubmitted = Object.prototype.hasOwnProperty.call(mg.scores, otherId);

    this.root.innerHTML = `
      <div class="modal-backdrop mg-backdrop">
        <div class="modal-card mg-arena-card mg-waiting-card" style="--mg-accent: ${def.accentColor};">
          <div class="mg-arena-header">
            <span class="mg-game-pill">${def.emoji} ${escapeHtml(def.name)}</span>
            <span class="mg-stake-pill">🏆 Up to ${CURRENCY_SYMBOL}${mg.stake}</span>
          </div>
          <div class="mg-waiting-score-box">
            <div class="mg-waiting-check">✅</div>
            <div class="mg-waiting-title">Score Submitted: ${this.finalScore} pts</div>
            <div class="mg-waiting-sub" id="mg-waiting-sub">
              ${
                otherSubmitted
                  ? `${escapeHtml(otherPlayer?.name ?? 'Opponent')} finished! Resolving showdown...`
                  : `Waiting for ${escapeHtml(otherPlayer?.name ?? 'Opponent')}...`
              }
            </div>
          </div>
          <div class="mg-waiting-pulse"></div>
        </div>
      </div>
    `;
  }

  private updateSubmittedInPlace(state: GameState, mg: MinigameState, playerId: string): void {
    const otherId = mg.challengerId === playerId ? mg.opponentId : mg.challengerId;
    const otherPlayer = state.players.find((p) => p.id === otherId) ?? null;
    const otherSubmitted = Object.prototype.hasOwnProperty.call(mg.scores, otherId);
    const subEl = this.root.querySelector<HTMLElement>('#mg-waiting-sub');
    if (subEl && otherSubmitted) {
      subEl.textContent = `${otherPlayer?.name ?? 'Opponent'} finished! Resolving showdown...`;
    }
  }

  // =========================================================================
  // Mini-Game 1: Spit Carve Frenzy (7.5s)
  // =========================================================================

  private runSpitCarve(
    state: GameState,
    mg: MinigameState,
    def: MinigameDefinition,
    playerId: string,
    durationMs: number,
  ): void {
    const rng = mulberry32(mg.seed);
    const burntWin1Start = 1200 + rng() * 1400;
    const burntWin2Start = 3900 + rng() * 1400;
    const burntDur = 850;
    const burntWindows: Array<[number, number]> = [
      [burntWin1Start, burntWin1Start + burntDur],
      [burntWin2Start, burntWin2Start + burntDur],
    ];

    this.root.innerHTML = `
      <div class="modal-backdrop mg-backdrop">
        <div class="modal-card mg-arena-card mg-active-card mg-active-spit" id="mg-arena-card" style="--mg-accent: ${def.accentColor};">
          <div class="mg-arena-header">
            <span class="mg-game-pill">${def.emoji} ${escapeHtml(def.name)}</span>
            <span class="mg-score-badge" id="mg-score-badge">🥩 0 pts</span>
            <span class="mg-timer-label" id="mg-timer-label">${(durationMs / 1000).toFixed(1)}s</span>
          </div>
          <div class="mg-timer-track">
            <div class="mg-timer-fill" id="mg-timer-fill" style="width: 100%;"></div>
          </div>

          <div class="mg-spit-stage" id="mg-spit-stage">
            <div class="mg-spit-combo" id="mg-spit-combo">Tap fast · Skip red</div>
            <div class="mg-spit-cone" id="mg-spit-cone">
              <div class="mg-spit-skewer"></div>
              <div class="mg-spit-meat"></div>
              <div class="mg-spit-top-onion">🧅🍅</div>
            </div>
            <div class="mg-burnt-banner is-hidden" id="mg-burnt-banner">
              🔥 BURNT! DON'T SLICE (−2)
            </div>
            <div class="mg-particles-layer" id="mg-particles-layer"></div>
          </div>

          <button type="button" class="btn btn-saffron btn-lg mg-spit-btn" id="mg-spit-btn">
            🔪 SLICE! (SPACE)
          </button>
        </div>
      </div>
    `;

    const cardEl = this.root.querySelector<HTMLElement>('#mg-arena-card');
    const stageEl = this.root.querySelector<HTMLElement>('#mg-spit-stage');
    const coneEl = this.root.querySelector<HTMLElement>('#mg-spit-cone');
    const burntEl = this.root.querySelector<HTMLElement>('#mg-burnt-banner');
    const particlesEl = this.root.querySelector<HTMLElement>('#mg-particles-layer');
    const comboEl = this.root.querySelector<HTMLElement>('#mg-spit-combo');
    const scoreEl = this.root.querySelector<HTMLElement>('#mg-score-badge');
    const timerFill = this.root.querySelector<HTMLElement>('#mg-timer-fill');
    const timerLabel = this.root.querySelector<HTMLElement>('#mg-timer-label');
    const sliceBtn = this.root.querySelector<HTMLButtonElement>('#mg-spit-btn');

    let score = 0;
    let combo = 0;
    let isBurnt = false;
    const startTime = performance.now();

    const spawnChip = (text: string, isPenalty: boolean) => {
      if (!particlesEl) return;
      const chip = document.createElement('div');
      chip.className = `mg-meat-chip ${isPenalty ? 'is-penalty' : ''}`;
      chip.textContent = text;
      const offsetX = (Math.random() - 0.5) * 140;
      chip.style.setProperty('--chip-x', `${offsetX.toFixed(0)}px`);
      particlesEl.appendChild(chip);
      window.setTimeout(() => chip.remove(), 550);
    };

    const handleSlice = () => {
      if (this.submitted) return;
      if (isBurnt) {
        score = Math.max(0, score - 2);
        combo = 0;
        spawnChip('-2 🔥', true);
        if (cardEl) {
          cardEl.classList.remove('is-shake');
          void cardEl.offsetWidth;
          cardEl.classList.add('is-shake');
        }
      } else {
        score = Math.min(def.maxScore, score + 1);
        combo += 1;
        this.callbacks.onTick?.();
        spawnChip(combo >= 10 && combo % 5 === 0 ? `✨ +1 (${combo}x!)` : '🥩 +1', false);
        if (coneEl) {
          coneEl.classList.remove('is-sliced');
          void coneEl.offsetWidth;
          coneEl.classList.add('is-sliced');
        }
      }

      if (scoreEl) scoreEl.textContent = `🥩 ${score} pts`;
      if (comboEl) {
        comboEl.textContent = combo >= 3 ? `🔥 ${combo}x COMBO!` : 'Tap fast · Skip red';
      }
    };

    sliceBtn?.addEventListener('click', handleSlice);
    stageEl?.addEventListener('click', handleSlice);

    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        if (!e.repeat) {
          handleSlice();
        }
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    const frame = (now: number) => {
      if (this.submitted) return;
      const elapsed = now - startTime;
      const remaining = Math.max(0, durationMs - elapsed);
      const pct = Math.max(0, (remaining / durationMs) * 100);

      isBurnt = burntWindows.some(([s, e]) => elapsed >= s && elapsed <= e);
      burntEl?.classList.toggle('is-hidden', !isBurnt);
      stageEl?.classList.toggle('is-burnt', isBurnt);

      if (timerFill) timerFill.style.width = `${pct.toFixed(1)}%`;
      if (timerLabel) timerLabel.textContent = `${(remaining / 1000).toFixed(1)}s`;

      if (remaining <= 0) {
        this.submitScore(state, mg, def, playerId, score);
        return;
      }
      this.rafId = window.requestAnimationFrame(frame);
    };

    this.rafId = window.requestAnimationFrame(frame);
  }

  // =========================================================================
  // Mini-Game 2: Laffa Order Rush (9s)
  // =========================================================================

  private runLaffaBuilder(
    state: GameState,
    mg: MinigameState,
    def: MinigameDefinition,
    playerId: string,
    durationMs: number,
  ): void {
    const rng = mulberry32(mg.seed);
    const orders: number[][] = [];
    for (let o = 0; o < 30; o++) {
      const order: number[] = [];
      for (let s = 0; s < 4; s++) {
        order.push(Math.floor(rng() * TOPPINGS.length));
      }
      orders.push(order);
    }

    this.root.innerHTML = `
      <div class="modal-backdrop mg-backdrop">
        <div class="modal-card mg-arena-card mg-active-card mg-active-laffa" id="mg-arena-card" style="--mg-accent: ${def.accentColor};">
          <div class="mg-arena-header">
            <span class="mg-game-pill">${def.emoji} ${escapeHtml(def.name)}</span>
            <span class="mg-score-badge" id="mg-score-badge">🌯 0 pts</span>
            <span class="mg-timer-label" id="mg-timer-label">${(durationMs / 1000).toFixed(1)}s</span>
          </div>
          <div class="mg-timer-track">
            <div class="mg-timer-fill" id="mg-timer-fill" style="width: 100%;"></div>
          </div>

          <div class="mg-laffa-order-box" id="mg-laffa-order-box">
            <div class="mg-laffa-ticket-head">
              <span>🧾 MATCH ORDER #<span id="mg-order-num">1</span></span>
              <span class="mg-laffa-feedback" id="mg-laffa-feedback">In order · +10 / −2</span>
            </div>
            <div class="mg-laffa-slots" id="mg-laffa-slots"></div>
          </div>

          <div class="mg-laffa-pad" id="mg-laffa-pad">
            ${TOPPINGS.map(
              (t, idx) => `
              <button type="button" class="mg-topping-btn" data-topping-idx="${idx}">
                <span class="mg-topping-key">[${t.key}]</span>
                <span class="mg-topping-emoji">${t.emoji}</span>
                <span class="mg-topping-label">${t.label}</span>
              </button>
            `,
            ).join('')}
          </div>
        </div>
      </div>
    `;

    const cardEl = this.root.querySelector<HTMLElement>('#mg-arena-card');
    const orderNumEl = this.root.querySelector<HTMLElement>('#mg-order-num');
    const slotsEl = this.root.querySelector<HTMLElement>('#mg-laffa-slots');
    const feedbackEl = this.root.querySelector<HTMLElement>('#mg-laffa-feedback');
    const scoreEl = this.root.querySelector<HTMLElement>('#mg-score-badge');
    const timerFill = this.root.querySelector<HTMLElement>('#mg-timer-fill');
    const timerLabel = this.root.querySelector<HTMLElement>('#mg-timer-label');

    let score = 0;
    let orderIdx = 0;
    let stepIdx = 0;
    const startTime = performance.now();

    const renderOrderSlots = () => {
      if (!slotsEl) return;
      const currentOrder = orders[orderIdx % orders.length];
      if (orderNumEl) orderNumEl.textContent = String(orderIdx + 1);
      slotsEl.innerHTML = currentOrder
        .map((topIdx, idx) => {
          const t = TOPPINGS[topIdx];
          const done = idx < stepIdx;
          const active = idx === stepIdx;
          return `
            <div class="mg-laffa-slot ${done ? 'is-done' : ''} ${active ? 'is-current' : ''}">
              <span class="mg-slot-emoji">${t.emoji}</span>
              <span class="mg-slot-name">${t.label}</span>
              ${done ? '<span class="mg-slot-check">✓</span>' : ''}
            </div>
          `;
        })
        .join('');
    };

    const flashFeedback = (text: string, tone: 'good' | 'bad') => {
      if (!feedbackEl) return;
      feedbackEl.textContent = text;
      feedbackEl.className = `mg-laffa-feedback is-${tone}`;
    };

    const pickTopping = (topIdx: number) => {
      if (this.submitted) return;
      const currentOrder = orders[orderIdx % orders.length];
      const expected = currentOrder[stepIdx];

      if (topIdx === expected) {
        this.callbacks.onTick?.();
        stepIdx += 1;
        if (stepIdx >= currentOrder.length) {
          score = Math.min(def.maxScore, score + 10);
          if (scoreEl) scoreEl.textContent = `🌯 ${score} pts`;
          flashFeedback('+10 pts! 🌯', 'good');
          orderIdx += 1;
          stepIdx = 0;
        }
        renderOrderSlots();
      } else {
        score = Math.max(0, score - 2);
        if (scoreEl) scoreEl.textContent = `🌯 ${score} pts`;
        flashFeedback('Wrong topping! -2', 'bad');
        if (cardEl) {
          cardEl.classList.remove('is-shake');
          void cardEl.offsetWidth;
          cardEl.classList.add('is-shake');
        }
      }
    };

    renderOrderSlots();

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-topping-idx]')) {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.toppingIdx);
        if (Number.isFinite(idx)) pickTopping(idx);
      });
    }

    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (e.key >= '1' && e.key <= '6') {
        e.preventDefault();
        pickTopping(Number(e.key) - 1);
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    const frame = (now: number) => {
      if (this.submitted) return;
      const elapsed = now - startTime;
      const remaining = Math.max(0, durationMs - elapsed);
      const pct = Math.max(0, (remaining / durationMs) * 100);

      if (timerFill) timerFill.style.width = `${pct.toFixed(1)}%`;
      if (timerLabel) timerLabel.textContent = `${(remaining / 1000).toFixed(1)}s`;

      if (remaining <= 0) {
        this.submitScore(state, mg, def, playerId, score);
        return;
      }
      this.rafId = window.requestAnimationFrame(frame);
    };

    this.rafId = window.requestAnimationFrame(frame);
  }

  // =========================================================================
  // Mini-Game 3: Precision Amba Pour (3 rounds / 9s)
  // =========================================================================

  private runAmbaPour(
    state: GameState,
    mg: MinigameState,
    def: MinigameDefinition,
    playerId: string,
    durationMs: number,
  ): void {
    const rng = mulberry32(mg.seed);
    const rounds = [0, 1, 2].map((i) => ({
      targetCenter: 20 + rng() * 60, // 20%..80%
      speed: 0.95 + i * 0.42, // speeds up on Pita 2 & Pita 3
    }));

    this.root.innerHTML = `
      <div class="modal-backdrop mg-backdrop">
        <div class="modal-card mg-arena-card mg-active-card mg-active-amba" style="--mg-accent: ${def.accentColor};">
          <div class="mg-arena-header">
            <span class="mg-game-pill">${def.emoji} ${escapeHtml(def.name)}</span>
            <span class="mg-score-badge" id="mg-score-badge">🥭 0 pts</span>
            <span class="mg-timer-label" id="mg-timer-label">${(durationMs / 1000).toFixed(1)}s</span>
          </div>
          <div class="mg-timer-track">
            <div class="mg-timer-fill" id="mg-timer-fill" style="width: 100%;"></div>
          </div>

          <div class="mg-amba-stage">
            <div class="mg-amba-pita-row" id="mg-amba-pita-row">
              <span class="badge badge-host" id="mg-pita-pill-0">🥙 Pita 1</span>
              <span class="badge" id="mg-pita-pill-1">🥙 Pita 2</span>
              <span class="badge" id="mg-pita-pill-2">🥙 Pita 3</span>
            </div>

            <div class="mg-amba-bottle">🥭</div>

            <div class="mg-amba-gauge-track">
              <div class="mg-amba-zone-ok" id="mg-amba-zone-ok"></div>
              <div class="mg-amba-zone-good" id="mg-amba-zone-good"></div>
              <div class="mg-amba-zone-bull" id="mg-amba-zone-bull"></div>
              <div class="mg-amba-needle" id="mg-amba-needle"></div>
            </div>

            <div class="mg-amba-verdict" id="mg-amba-verdict">Stop in the green center!</div>
          </div>

          <button type="button" class="btn btn-gold btn-lg mg-spit-btn" id="mg-pour-stop-btn">
            🛑 STOP POUR! (SPACE)
          </button>
        </div>
      </div>
    `;

    const scoreEl = this.root.querySelector<HTMLElement>('#mg-score-badge');
    const timerFill = this.root.querySelector<HTMLElement>('#mg-timer-fill');
    const timerLabel = this.root.querySelector<HTMLElement>('#mg-timer-label');
    const zoneOk = this.root.querySelector<HTMLElement>('#mg-amba-zone-ok');
    const zoneGood = this.root.querySelector<HTMLElement>('#mg-amba-zone-good');
    const zoneBull = this.root.querySelector<HTMLElement>('#mg-amba-zone-bull');
    const needleEl = this.root.querySelector<HTMLElement>('#mg-amba-needle');
    const verdictEl = this.root.querySelector<HTMLElement>('#mg-amba-verdict');
    const stopBtn = this.root.querySelector<HTMLButtonElement>('#mg-pour-stop-btn');

    let roundIdx = 0;
    let totalScore = 0;
    let locked = false;
    let cursorPct = 50;
    let phaseStart = performance.now();
    const startTime = phaseStart;

    const applyZone = (idx: number) => {
      const { targetCenter } = rounds[idx];
      const setBand = (el: HTMLElement | null, halfW: number) => {
        if (!el) return;
        const left = Math.max(0, targetCenter - halfW);
        const right = Math.min(100, targetCenter + halfW);
        el.style.left = `${left.toFixed(1)}%`;
        el.style.width = `${(right - left).toFixed(1)}%`;
      };
      setBand(zoneOk, 20);
      setBand(zoneGood, 11);
      setBand(zoneBull, 4.5);
      for (let i = 0; i < 3; i++) {
        const pill = this.root.querySelector<HTMLElement>(`#mg-pita-pill-${i}`);
        if (pill && i === idx) {
          pill.className = 'badge badge-host';
        }
      }
    };

    applyZone(0);

    const handleStop = () => {
      if (this.submitted || locked || roundIdx >= rounds.length) return;
      locked = true;
      this.callbacks.onTick?.();

      const { targetCenter } = rounds[roundIdx];
      const dist = Math.abs(cursorPct - targetCenter);
      let pts = 0;
      let label = '💦 OVERFLOW! +0';
      if (dist <= 4.5) {
        pts = 35;
        label = '🎯 BULLSEYE! +35';
      } else if (dist <= 11) {
        pts = 25;
        label = '😋 DELICIOUS! +25';
      } else if (dist <= 20) {
        pts = 12;
        label = '👍 OK +12';
      }

      totalScore = Math.min(def.maxScore, totalScore + pts);
      if (scoreEl) scoreEl.textContent = `🥭 ${totalScore} pts`;
      if (verdictEl) verdictEl.textContent = label;

      const curPill = this.root.querySelector<HTMLElement>(`#mg-pita-pill-${roundIdx}`);
      if (curPill) {
        curPill.className = `badge ${pts > 0 ? 'badge-ready' : 'badge-jail'}`;
        curPill.textContent = `🥙 +${pts}`;
      }

      const nextRound = roundIdx + 1;
      const tid = window.setTimeout(() => {
        if (this.submitted) return;
        if (nextRound >= rounds.length) {
          this.submitScore(state, mg, def, playerId, totalScore);
          return;
        }
        roundIdx = nextRound;
        locked = false;
        phaseStart = performance.now();
        applyZone(roundIdx);
        if (verdictEl) {
          verdictEl.textContent = `Pita ${roundIdx + 1} — Aim for green!`;
        }
      }, 520);
      this.timers.push(tid);
    };

    stopBtn?.addEventListener('click', handleStop);
    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        if (!e.repeat) {
          handleStop();
        }
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    const frame = (now: number) => {
      if (this.submitted) return;
      const elapsed = now - startTime;
      const remaining = Math.max(0, durationMs - elapsed);
      const pct = Math.max(0, (remaining / durationMs) * 100);

      if (timerFill) timerFill.style.width = `${pct.toFixed(1)}%`;
      if (timerLabel) timerLabel.textContent = `${(remaining / 1000).toFixed(1)}s`;

      if (!locked && roundIdx < rounds.length) {
        const roundElapsedSec = (now - phaseStart) / 1000;
        const speed = rounds[roundIdx].speed;
        const triangle = 1 - Math.abs(((roundElapsedSec * speed) % 2) - 1);
        cursorPct = triangle * 100;
        if (needleEl) {
          needleEl.style.left = `${cursorPct.toFixed(1)}%`;
        }
      }

      if (remaining <= 0) {
        this.submitScore(state, mg, def, playerId, totalScore);
        return;
      }
      this.rafId = window.requestAnimationFrame(frame);
    };

    this.rafId = window.requestAnimationFrame(frame);
  }

  // =========================================================================
  // Mini-Game 4: Falling Bamba Catch (8.5s)
  // =========================================================================

  private runBambaCatch(
    state: GameState,
    mg: MinigameState,
    def: MinigameDefinition,
    playerId: string,
    durationMs: number,
  ): void {
    const W = 460;
    const H = 280;
    const BASKET_W = 68;
    const BASKET_H = 26;
    const BASKET_Y = H - 36;

    const rng = mulberry32(mg.seed);
    const schedule: FallingSpawn[] = [];
    let t = 220;
    while (t < durationMs - 650) {
      const roll = rng();
      const kind: FallingKind = roll < 0.6 ? 'bamba' : roll < 0.8 ? 'pita' : 'audit';
      const x = 28 + rng() * (W - 56);
      const baseSpeed = kind === 'pita' ? 165 : kind === 'audit' ? 150 : 135;
      const speed = baseSpeed + rng() * 55;
      schedule.push({
        spawnAtMs: t,
        kind,
        x,
        speed,
        radius: kind === 'pita' ? 19 : 17,
      });
      t += 260 + rng() * 190;
    }

    this.root.innerHTML = `
      <div class="modal-backdrop mg-backdrop">
        <div class="modal-card mg-arena-card mg-active-card mg-active-bamba" id="mg-arena-card" style="--mg-accent: ${def.accentColor};">
          <div class="mg-arena-header">
            <span class="mg-game-pill">${def.emoji} ${escapeHtml(def.name)}</span>
            <span class="mg-score-badge" id="mg-score-badge">🥜 0 pts</span>
            <span class="mg-timer-label" id="mg-timer-label">${(durationMs / 1000).toFixed(1)}s</span>
          </div>
          <div class="mg-timer-track">
            <div class="mg-timer-fill" id="mg-timer-fill" style="width: 100%;"></div>
          </div>

          <div class="mg-canvas-wrap">
            <canvas id="mg-bamba-canvas" class="mg-bamba-canvas" width="${W}" height="${H}"></canvas>
          </div>

          <div class="mg-bamba-legend">
            <span>🥜 Bamba +5</span>
            <span>🥙 Golden Pita +12</span>
            <span>📋 Audit -10</span>
            <span class="mg-bamba-hint">Drag / ← → / A D</span>
          </div>
        </div>
      </div>
    `;

    const canvas = this.root.querySelector<HTMLCanvasElement>('#mg-bamba-canvas');
    const ctx = canvas?.getContext('2d') ?? null;
    const scoreEl = this.root.querySelector<HTMLElement>('#mg-score-badge');
    const timerFill = this.root.querySelector<HTMLElement>('#mg-timer-fill');
    const timerLabel = this.root.querySelector<HTMLElement>('#mg-timer-label');

    let score = 0;
    let basketX = W / 2;
    let moveLeft = false;
    let moveRight = false;
    let spawnCursor = 0;
    let redFlashUntil = 0;
    const activeItems: ActiveFallingItem[] = [];
    const popups: CanvasPopup[] = [];

    const setBasketFromClientX = (clientX: number) => {
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rel = ((clientX - rect.left) / rect.width) * W;
      basketX = Math.max(BASKET_W / 2, Math.min(W - BASKET_W / 2, rel));
    };

    canvas?.addEventListener('pointermove', (e) => {
      setBasketFromClientX(e.clientX);
    });
    canvas?.addEventListener('pointerdown', (e) => {
      setBasketFromClientX(e.clientX);
    });
    canvas?.addEventListener(
      'touchmove',
      (e) => {
        if (e.touches.length > 0) {
          e.preventDefault();
          setBasketFromClientX(e.touches[0].clientX);
        }
      },
      { passive: false },
    );

    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
        moveLeft = true;
      } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
        moveRight = true;
      }
    };
    this.keyupHandler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') {
        moveLeft = false;
      } else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') {
        moveRight = false;
      }
    };
    window.addEventListener('keydown', this.keydownHandler);
    window.addEventListener('keyup', this.keyupHandler);

    const startTime = performance.now();
    let lastTime = startTime;

    const frame = (now: number) => {
      if (this.submitted) return;
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      const elapsed = now - startTime;
      const remaining = Math.max(0, durationMs - elapsed);
      const pct = Math.max(0, (remaining / durationMs) * 100);

      if (timerFill) timerFill.style.width = `${pct.toFixed(1)}%`;
      if (timerLabel) timerLabel.textContent = `${(remaining / 1000).toFixed(1)}s`;

      // Keyboard movement
      const keySpeed = 360;
      if (moveLeft) basketX -= keySpeed * dt;
      if (moveRight) basketX += keySpeed * dt;
      basketX = Math.max(BASKET_W / 2, Math.min(W - BASKET_W / 2, basketX));

      // Spawn scheduled items
      while (spawnCursor < schedule.length && schedule[spawnCursor].spawnAtMs <= elapsed) {
        activeItems.push({ ...schedule[spawnCursor], y: -20, collected: false });
        spawnCursor += 1;
      }

      // Advance & collide
      for (const item of activeItems) {
        if (item.collected) continue;
        item.y += item.speed * dt;
        const hitY =
          item.y + item.radius >= BASKET_Y && item.y - item.radius <= BASKET_Y + BASKET_H;
        const hitX = Math.abs(item.x - basketX) <= BASKET_W / 2 + item.radius * 0.55;
        if (hitY && hitX) {
          item.collected = true;
          if (item.kind === 'bamba') {
            score = Math.min(def.maxScore, score + 5);
            popups.push({ x: item.x, y: BASKET_Y - 12, text: '+5', color: '#15803d', bornAt: now });
            this.callbacks.onTick?.();
          } else if (item.kind === 'pita') {
            score = Math.min(def.maxScore, score + 12);
            popups.push({
              x: item.x,
              y: BASKET_Y - 12,
              text: '+12 ✨',
              color: '#b45309',
              bornAt: now,
            });
            this.callbacks.onTick?.();
          } else {
            score = Math.max(0, score - 10);
            redFlashUntil = now + 260;
            popups.push({
              x: item.x,
              y: BASKET_Y - 12,
              text: '-10 📋',
              color: '#dc2626',
              bornAt: now,
            });
          }
          if (scoreEl) scoreEl.textContent = `🥜 ${score} pts`;
        }
      }

      // Render 60fps scene
      if (ctx) {
        const skyGrad = ctx.createLinearGradient(0, 0, 0, H);
        skyGrad.addColorStop(0, '#38bdf8');
        skyGrad.addColorStop(0.75, '#bae6fd');
        skyGrad.addColorStop(1, '#fde68a');
        ctx.fillStyle = skyGrad;
        ctx.fillRect(0, 0, W, H);

        // Sunny Tel Aviv sun & promenade silhouette
        ctx.fillStyle = '#fde047';
        ctx.beginPath();
        ctx.arc(W - 52, 46, 24, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#f5d090';
        ctx.fillRect(0, H - 18, W, 18);

        // Draw falling items
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const item of activeItems) {
          if (item.collected || item.y > H + 28) continue;
          ctx.beginPath();
          ctx.arc(item.x, item.y, item.radius, 0, Math.PI * 2);
          ctx.fillStyle =
            item.kind === 'pita' ? '#fef08a' : item.kind === 'audit' ? '#fee2e2' : '#fff7ed';
          ctx.fill();
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = item.kind === 'audit' ? '#dc2626' : '#3b1f12';
          ctx.stroke();

          ctx.font = '20px sans-serif';
          const emoji = item.kind === 'bamba' ? '🥜' : item.kind === 'pita' ? '🥙' : '📋';
          ctx.fillText(emoji, item.x, item.y + 1);
        }

        // Draw Pita Basket
        const bx = basketX - BASKET_W / 2;
        ctx.fillStyle = '#f59e0b';
        ctx.strokeStyle = '#3b1f12';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(bx, BASKET_Y, BASKET_W, BASKET_H, [6, 6, 16, 16]);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#3b1f12';
        ctx.font = 'bold 13px sans-serif';
        ctx.fillText('🥙 PITA', basketX, BASKET_Y + BASKET_H / 2 + 1);

        // Floating catch popups
        for (let i = popups.length - 1; i >= 0; i--) {
          const pop = popups[i];
          const age = now - pop.bornAt;
          if (age > 650) {
            popups.splice(i, 1);
            continue;
          }
          ctx.globalAlpha = Math.max(0, 1 - age / 650);
          ctx.font = 'bold 16px sans-serif';
          ctx.fillStyle = pop.color;
          ctx.fillText(pop.text, pop.x, pop.y - age * 0.05);
          ctx.globalAlpha = 1;
        }

        // Red flash overlay on Misrad HaBriut hit
        if (now < redFlashUntil) {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.28)';
          ctx.fillRect(0, 0, W, H);
        }
      }

      if (remaining <= 0) {
        this.submitScore(state, mg, def, playerId, score);
        return;
      }
      this.rafId = window.requestAnimationFrame(frame);
    };

    this.rafId = window.requestAnimationFrame(frame);
  }
}
