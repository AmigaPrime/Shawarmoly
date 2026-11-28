import { getTile } from '../../shared/boardData';
import { BOON_GODS, RARITY_META } from '../../shared/boons';
import {
  COLOR_GROUP_HEX,
  CURRENCY_SYMBOL,
  HEAT_RENT_STEP,
  JAIL_BAIL,
  PIECE_CATALOG,
} from '../../shared/constants';
import { getMinigameDefinition } from '../../shared/minigames';
import type { GameState, PlayerState } from '../../shared/types';
import type { CameraPreset } from '../three/sceneManager';

export interface AnimationHudStatus {
  phase: 'rolling' | 'moving';
  diceRevealed: boolean;
  message: string;
}

export interface HudCallbacks {
  onRollDice(): void;
  onRerollDice(): void;
  onBuyProperty(): void;
  onDeclineProperty(): void;
  onEndTurn(): void;
  onPayBail(): void;
  onUseJailCard(): void;
  onDeclareBankruptcy(): void;
  onOpenPortfolio(): void;
  onOpenTrade(): void;
  onOpenBoons(playerId?: string): void;
  onOpenHelp(): void;
  onOpenRadio(): void;
  onCycleCamera(): void;
  onToggleMute(): void;
  onSelectPlayer(playerId: string): void;
  onCopyRoomCode(): void;
  onLeaveRoom(): void;
}

const CAMERA_LABELS: Record<CameraPreset, string> = {
  isometric: '🎥 Iso',
  follow: '🎥 Follow',
  top: '🎥 Top',
  plaza: '🎥 Spit',
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class HudView {
  private root: HTMLElement;
  private callbacks: HudCallbacks;
  private shellEl: HTMLElement | null = null;
  private toastStackEl: HTMLElement | null = null;
  private recentToasts = new Map<string, number>();
  private menuOpen = false;
  private activityOpen = false;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || (!this.menuOpen && !this.activityOpen)) return;
      event.stopPropagation();
      this.setMenuOpen(false);
      this.setActivityOpen(false);
      this.shellEl?.querySelector<HTMLButtonElement>('#hud-menu-toggle')?.focus();
    });
  }

  render(
    state: GameState,
    playerId: string,
    muted: boolean,
    cameraPreset: CameraPreset,
    animationStatus?: AnimationHudStatus | null,
  ): void {
    if (state.status !== 'playing' && state.status !== 'finished') {
      this.hide();
      return;
    }

    this.ensureContainer();
    if (!this.shellEl) return;

    const oldRail = this.shellEl.querySelector('.hud-players-rail');
    const railScrollLeft = oldRail?.scrollLeft ?? 0;
    const railScrollTop = oldRail?.scrollTop ?? 0;
    const focused = this.shellEl.contains(document.activeElement) ? document.activeElement?.id : '';

    this.root.classList.remove('is-hidden');

    const me = state.players.find((p) => p.id === playerId) ?? null;
    const currentTurnPlayerId = state.turnOrder[state.currentTurnIndex];
    const currentPlayer = state.players.find((p) => p.id === currentTurnPlayerId) ?? null;
    const isMyTurn = Boolean(me && !me.bankrupt && currentTurnPlayerId === playerId);
    const inDebt = Boolean(me && state.phase === 'debt' && state.debt?.playerId === playerId);

    const turnBannerInfo = animationStatus
      ? escapeHtml(animationStatus.message)
      : this.getTurnBannerText(state, playerId, currentPlayer, isMyTurn, inDebt);

    const diceHtml =
      animationStatus && animationStatus.phase === 'rolling' && !animationStatus.diceRevealed
        ? `<div class="hud-pill hud-dice-pill">
            <span>🎲 Rolling...</span>
          </div>`
        : state.lastDice
          ? `<div class="hud-pill hud-dice-pill">
              <span>🎲 ${state.lastDice.die1} + ${state.lastDice.die2} = ${state.lastDice.total}</span>
              ${state.lastDice.isDoubles ? '<span class="badge badge-host">DOUBLES!</span>' : ''}
            </div>`
          : '';

    const potHtml = state.settings.freeParkingPot
      ? `<div class="hud-pill hud-pot-pill" title="Free Amba &amp; Chips Pot">
          <span>🥭 <span class="hud-pot-label">Amba Pot: </span>${CURRENCY_SYMBOL}${state.freeParkingPot.toLocaleString()}</span>
        </div>`
      : '';

    const heatRentBonusPct = Math.max(0, Math.round((state.heatLevel - 1) * HEAT_RENT_STEP * 100));
    const mutatorTooltip = state.activeMutator
      ? `${state.activeMutator.name}: ${state.activeMutator.description} • +${heatRentBonusPct}% global rent`
      : `Hafla Heat Lv.${state.heatLevel} • +${heatRentBonusPct}% global rent`;
    const heatHtml = state.settings.roguelikeMode
      ? `<button type="button" class="hud-heat-pill" id="hud-heat-pill" title="${escapeHtml(mutatorTooltip)}">
          <span class="hud-heat-level">🔥 <span class="hud-heat-label">Heat </span>${state.heatLevel}</span>
          ${
            state.activeMutator
              ? `<span class="hud-mutator-tag" style="border-color: ${state.activeMutator.color};">${state.activeMutator.emoji} ${escapeHtml(state.activeMutator.name)}</span>`
              : ''
          }
        </button>`
      : '';

    // Group owned tiles per player
    const ownedByPlayer = new Map<string, number[]>();
    for (const prop of Object.values(state.properties)) {
      if (!prop.ownerId) continue;
      const list = ownedByPlayer.get(prop.ownerId) ?? [];
      list.push(prop.tileIndex);
      ownedByPlayer.set(prop.ownerId, list);
    }

    const playersHtml = state.players
      .map((p) => {
        const pieceDef = PIECE_CATALOG.find((x) => x.id === p.piece) ?? PIECE_CATALOG[0];
        const isActive = state.status === 'playing' && p.id === currentTurnPlayerId && !p.bankrupt;
        const isMe = p.id === playerId;
        const ownedIndices = ownedByPlayer.get(p.id) ?? [];
        const dotsHtml = ownedIndices
          .slice(0, 14)
          .map((idx) => {
            const tile = getTile(idx);
            const dotColor = tile.colorGroup
              ? COLOR_GROUP_HEX[tile.colorGroup]
              : tile.type === 'hub'
                ? '#0ea5e9'
                : '#84cc16';
            return `<span class="prop-dot" style="background: ${dotColor};" title="${escapeHtml(tile.shortName)}"></span>`;
          })
          .join('');
        const extraDots =
          ownedIndices.length > 14
            ? `<span style="font-size:0.68rem;font-weight:800;">+${ownedIndices.length - 14}</span>`
            : '';

        const boonsHtml =
          p.boons.length > 0
            ? `<span class="player-boon-chips">
                ${p.boons
                  .slice(0, 4)
                  .map((b) => {
                    const god = BOON_GODS[b.godId];
                    const tip = `${b.name} (${RARITY_META[b.rarity].label}): ${b.description}`;
                    return `<span class="boon-mini-chip" style="background: ${god.color};" title="${escapeHtml(tip)}">${god.emoji}</span>`;
                  })
                  .join('')}
                ${p.boons.length > 4 ? `<span class="boon-chip-more">+${p.boons.length - 4}</span>` : ''}
              </span>`
            : '';

        const dashHtml =
          p.rerollTokens > 0
            ? `<span class="badge badge-dash" title="Fated Dash Reroll Tokens">⚡${p.rerollTokens}</span>`
            : '';

        return `
          <button
            type="button"
            class="player-row ${isActive ? 'is-active' : ''} ${p.bankrupt ? 'is-bankrupt' : ''}"
            data-player-id="${escapeHtml(p.id)}"
          >
            <span class="player-row-swatch" style="background: ${p.color};">
              ${pieceDef.emoji}
            </span>
            <div class="player-row-info">
              <div class="player-row-head">
                <span class="player-row-name">${escapeHtml(p.name)}${isMe ? ' ★' : ''}</span>
                <span class="player-row-cash">${p.bankrupt ? 'OUT' : `${CURRENCY_SYMBOL}${p.cash.toLocaleString()}`}</span>
              </div>
              <div class="player-row-meta">
                ${p.isBot ? '<span class="badge badge-bot">Bot</span>' : ''}
                ${!p.connected && !p.isBot ? '<span class="badge badge-offline">Off</span>' : ''}
                ${p.inJail ? '<span class="badge badge-jail">🚨 Audit</span>' : ''}
                ${p.bankrupt ? '<span class="badge badge-bankrupt">Bankrupt</span>' : ''}
                ${p.getOutOfJailCards > 0 ? `<span class="badge">🃏×${p.getOutOfJailCards}</span>` : ''}
                ${dashHtml}
                ${boonsHtml}
                <span class="prop-dots">${dotsHtml}${extraDots}</span>
              </div>
            </div>
          </button>
        `;
      })
      .join('');

    const recentLogs = state.logs.slice(-5);
    const logsHtml =
      recentLogs.length > 0
        ? recentLogs
            .map(
              (entry) => `<div class="log-line tone-${entry.tone}">${escapeHtml(entry.text)}</div>`,
            )
            .join('')
        : `<div class="log-line">Kitchen is open! Roll the dice to start grilling.</div>`;

    const myOwnedCount = me ? (ownedByPlayer.get(me.id)?.length ?? 0) : 0;
    const dockButtonsHtml = this.buildDockButtons(
      state,
      me,
      isMyTurn,
      inDebt,
      myOwnedCount,
      animationStatus,
    );
    this.shellEl.classList.toggle('is-menu-open', this.menuOpen);
    this.shellEl.classList.toggle('is-activity-open', this.activityOpen);
    this.shellEl.innerHTML = `
      <div class="hud-topbar">
        <div class="hud-top-left">
          <button type="button" class="btn btn-cream btn-sm" id="hud-copy-room" title="Copy Room Code / Invite Link">
            <span class="hud-room-icon" aria-hidden="true">🏷️</span>
            <span class="hud-room-label" aria-hidden="true">ROOM</span>
            ${escapeHtml(state.roomCode)}
            <span class="hud-room-icon" aria-hidden="true">📋</span>
          </button>
          ${potHtml}
          ${heatHtml}
        </div>

        <div class="hud-top-center">
          <div class="hud-pill hud-turn-banner ${isMyTurn ? 'is-my-turn' : ''} ${inDebt ? 'is-debt' : ''}" role="status">
            <span>${turnBannerInfo}</span>
          </div>
          ${diceHtml}
        </div>

        <div class="hud-top-right">
          <button type="button" class="btn btn-cream btn-sm" id="hud-camera" title="Cycle Camera (C)" aria-label="Cycle camera: ${CAMERA_LABELS[cameraPreset]}">
            ${CAMERA_LABELS[cameraPreset]}
          </button>
          <button type="button" class="btn btn-cream hud-mobile-control" id="hud-menu-toggle" aria-label="Table menu" aria-controls="hud-menu-panel" aria-expanded="${this.menuOpen}">☰</button>
          <button type="button" class="hud-menu-scrim" id="hud-menu-dismiss" aria-hidden="true" tabindex="-1"></button>
          <div class="hud-menu-panel" id="hud-menu-panel">
            <button type="button" class="btn btn-cream btn-sm hud-mobile-control" id="hud-activity">🧾 Activity</button>
            <button type="button" class="btn btn-cream btn-sm hud-mobile-control" id="hud-radio">📻 Radio</button>
            <button type="button" class="btn btn-cream btn-sm" id="hud-mute" title="Toggle Sound">
              ${muted ? '🔇 Muted' : '🔊 SFX'}
            </button>
            <button type="button" class="btn btn-gold btn-sm" id="hud-help" title="Rules & Controls" aria-label="Rules and controls">
              ❓<span class="hud-mobile-control"> Rules &amp; Controls</span>
            </button>
            <button type="button" class="btn btn-paprika btn-sm" id="hud-leave" title="Leave Room" aria-label="Leave room">
              🚪<span class="hud-mobile-control"> Leave Room</span>
            </button>
          </div>
        </div>
      </div>

      <div class="hud-middle">
        <div class="hud-left-column">
          <span class="hud-rail-title">At the table</span>
          <div class="hud-players-rail" role="group" aria-label="Chefs at the table">${playersHtml}</div>
          <div class="hud-log-feed">
            <div class="hud-activity-head">
              <strong>Kitchen activity</strong>
              <button type="button" class="btn btn-cream" id="hud-activity-close" aria-label="Close activity">×</button>
            </div>
            ${logsHtml}
          </div>
        </div>
      </div>

      <div class="hud-bottom-dock">
        ${dockButtonsHtml ? `<div class="hud-dock-tray">${dockButtonsHtml}</div>` : ''}
      </div>
    `;

    this.bindEvents(playerId);
    this.shellEl.querySelector('.hud-players-rail')?.scrollTo(railScrollLeft, railScrollTop);
    if (focused) {
      this.shellEl
        .querySelector<HTMLElement>(`#${CSS.escape(focused)}`)
        ?.focus({ preventScroll: true });
    }
  }

  showToast(message: string, tone: 'info' | 'money' | 'danger' | 'card' | 'win' = 'info'): void {
    const key = `${tone}:${message}`;
    const now = Date.now();
    if (now - (this.recentToasts.get(key) ?? 0) < 1500) {
      return;
    }
    this.recentToasts.set(key, now);
    if (this.recentToasts.size > 20) {
      for (const [entryKey, timestamp] of this.recentToasts.entries()) {
        if (now - timestamp > 5000) {
          this.recentToasts.delete(entryKey);
        }
      }
    }

    this.ensureContainer();
    if (!this.toastStackEl) return;

    const toast = document.createElement('div');
    toast.className = `hud-toast tone-${tone}`;
    toast.textContent = message;
    this.toastStackEl.appendChild(toast);

    while (this.toastStackEl.children.length > 4) {
      this.toastStackEl.firstElementChild?.remove();
    }

    window.setTimeout(() => {
      toast.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-8px)';
      window.setTimeout(() => toast.remove(), 260);
    }, 3200);
  }

  hide(): void {
    this.root.classList.add('is-hidden');
    this.menuOpen = false;
    this.activityOpen = false;
    if (this.shellEl) {
      this.shellEl.innerHTML = '';
    }
  }

  private ensureContainer(): void {
    if (this.shellEl && this.toastStackEl && this.root.contains(this.shellEl)) {
      return;
    }
    this.root.innerHTML = `
      <div class="hud-shell"></div>
      <div class="hud-toast-stack"></div>
    `;
    this.shellEl = this.root.querySelector('.hud-shell');
    this.toastStackEl = this.root.querySelector('.hud-toast-stack');
  }

  private getTurnBannerText(
    state: GameState,
    playerId: string,
    currentPlayer: PlayerState | null,
    isMyTurn: boolean,
    inDebt: boolean,
  ): string {
    if (state.status === 'finished') {
      const winner = state.players.find((p) => p.id === state.winnerId);
      return winner
        ? `👑 ${escapeHtml(winner.name)} rules the Shawarma Empire!`
        : '👑 Match Finished!';
    }
    if (state.phase === 'minigame' && state.minigame) {
      const challenger = state.players.find((p) => p.id === state.minigame?.challengerId);
      const opponent = state.players.find((p) => p.id === state.minigame?.opponentId);
      const game = getMinigameDefinition(state.minigame.gameId);
      const cName = escapeHtml(challenger?.name ?? 'Chef A');
      const oName = escapeHtml(opponent?.name ?? 'Chef B');
      return `⚔️ SHAWARMA SHOWDOWN! ${cName} vs ${oName} — ${escapeHtml(game.name)}!`;
    }
    if (state.phase === 'choosingBoon' && state.pendingBoon) {
      if (state.pendingBoon.playerId === playerId) {
        return '⚡ Choose your Shawarma God Boon!';
      }
      const chooser = state.players.find((p) => p.id === state.pendingBoon?.playerId);
      return `⚡ ${escapeHtml(chooser?.name ?? currentPlayer?.name ?? 'Chef')} is receiving a Shawarma Blessing...`;
    }
    if (inDebt && state.debt) {
      return `💸 You owe ${CURRENCY_SYMBOL}${state.debt.amountOwed.toLocaleString()}! Sell/mortgage or declare bankruptcy`;
    }
    if (state.phase === 'auction' && state.auction) {
      const tile = getTile(state.auction.tileIndex);
      return `🔨 Live Auction: ${escapeHtml(tile.shortName)} (${CURRENCY_SYMBOL}${state.auction.highestBid})`;
    }
    if (state.phase === 'debt' && state.debt) {
      const debtor = state.players.find((p) => p.id === state.debt?.playerId);
      return `⏳ ${escapeHtml(debtor?.name ?? 'A chef')} is settling ${CURRENCY_SYMBOL}${state.debt.amountOwed} debt...`;
    }
    if (isMyTurn) {
      switch (state.phase) {
        case 'preRoll':
          return currentPlayer?.inJail
            ? '🚨 In Misrad HaBriut (Audit)! Roll doubles, pay bail, or use pass'
            : '🎯 Your Turn! Roll the dice!';
        case 'awaitingBuyDecision': {
          const tile = state.pendingTileIndex !== null ? getTile(state.pendingTileIndex) : null;
          return tile
            ? `🏪 Buy ${escapeHtml(tile.shortName)} for ${CURRENCY_SYMBOL}${tile.price ?? 0} or Auction?`
            : '🏪 Decide whether to Buy or Auction!';
        }
        case 'postRoll':
          return state.lastDice?.isDoubles &&
            !currentPlayer?.inJail &&
            (currentPlayer?.doublesCount ?? 0) > 0
            ? '✨ Doubles! Manage empire or click Roll Again!'
            : '✅ Manage your Shawarma Empire or End Turn!';
        default:
          return '🎯 Your Turn!';
      }
    }
    const name = escapeHtml(currentPlayer?.name ?? 'Chef');
    if (state.phase === 'awaitingBuyDecision') {
      return `🤔 ${name} is eyeing a property...`;
    }
    if (state.phase === 'preRoll') {
      return `🎲 ${name} is about to roll...`;
    }
    return `🍳 ${name}'s turn (Turn #${state.turnNumber})`;
  }

  private buildDockButtons(
    state: GameState,
    me: PlayerState | null,
    isMyTurn: boolean,
    inDebt: boolean,
    myOwnedCount: number,
    animationStatus?: AnimationHudStatus | null,
  ): string {
    if (animationStatus) {
      const chipText = animationStatus.phase === 'rolling' ? '🎲 Rolling...' : '👟 Moving...';
      return `<span class="badge badge-host hud-rolling-chip">${chipText}</span>`;
    }

    if (!me || me.bankrupt || state.status === 'finished' || state.phase === 'minigame') {
      return '';
    }

    const buttons: string[] = [];

    if (isMyTurn && state.phase === 'preRoll') {
      buttons.push(`
        <button type="button" class="btn btn-primary btn-lg" id="dock-roll">
          🎲 ROLL DICE
        </button>
      `);
      if (me.inJail) {
        buttons.push(`
          <button type="button" class="btn btn-saffron" id="dock-bail" ${me.cash >= JAIL_BAIL ? '' : 'disabled'}>
            💸 PAY BAIL (${CURRENCY_SYMBOL}${JAIL_BAIL})
          </button>
        `);
        if (me.getOutOfJailCards > 0) {
          buttons.push(`
            <button type="button" class="btn btn-teal" id="dock-jail-card">
              🃏 CLEAN AUDIT PASS (${me.getOutOfJailCards})
            </button>
          `);
        }
      }
    }

    if (isMyTurn && state.phase === 'awaitingBuyDecision' && state.pendingTileIndex !== null) {
      const tile = getTile(state.pendingTileIndex);
      const price = tile.price ?? 0;
      buttons.push(`
        <button type="button" class="btn btn-primary btn-lg" id="dock-buy" ${me.cash >= price ? '' : 'disabled'}>
          🛒 BUY (${CURRENCY_SYMBOL}${price})
        </button>
      `);
      buttons.push(`
        <button type="button" class="btn btn-saffron btn-lg" id="dock-auction">
          🔨 AUCTION
        </button>
      `);
    }

    if (isMyTurn && state.phase === 'postRoll') {
      const hasBonusRoll = Boolean(state.lastDice?.isDoubles) && !me.inJail && me.doublesCount > 0;
      buttons.push(`
        <button type="button" class="btn ${hasBonusRoll ? 'btn-gold' : 'btn-primary'} btn-lg" id="dock-end-turn">
          ${hasBonusRoll ? '🎲 ROLL DOUBLES AGAIN!' : '⏭️ END TURN'}
        </button>
      `);
    }

    if (
      isMyTurn &&
      state.settings.roguelikeMode &&
      !me.inJail &&
      me.rerollTokens > 0 &&
      (state.phase === 'postRoll' || state.phase === 'awaitingBuyDecision')
    ) {
      buttons.push(`
        <button type="button" class="btn btn-fated-dash btn-lg" id="dock-fated-dash" title="Spend 1 Fated Dash to reroll your dice!">
          ⚡ FATED DASH (${me.rerollTokens})
        </button>
      `);
    }

    buttons.push(`
      <button type="button" class="btn btn-gold" id="dock-empire">
        🏪 EMPIRE (${myOwnedCount})
      </button>
    `);

    if (state.settings.roguelikeMode) {
      buttons.push(`
        <button type="button" class="btn btn-boons" id="dock-boons">
          ✨ BOONS (${me.boons.length})
        </button>
      `);
    }

    const canTrade = state.phase !== 'auction' && state.activeTrade === null;
    buttons.push(`
      <button type="button" class="btn btn-teal" id="dock-trade" ${canTrade ? '' : 'disabled'}>
        🤝 TRADE
      </button>
    `);

    if (inDebt) {
      buttons.push(`
        <button type="button" class="btn btn-paprika btn-lg" id="dock-bankrupt">
          🏳️ DECLARE BANKRUPTCY
        </button>
      `);
    }

    return buttons.join('');
  }

  private setMenuOpen(open: boolean): void {
    this.menuOpen = open;
    this.shellEl?.classList.toggle('is-menu-open', open);
    this.shellEl?.querySelector('#hud-menu-toggle')?.setAttribute('aria-expanded', String(open));
    if (open) this.setActivityOpen(false);
  }

  private setActivityOpen(open: boolean): void {
    this.activityOpen = open;
    this.shellEl?.classList.toggle('is-activity-open', open);
  }

  private bindEvents(playerId: string): void {
    if (!this.shellEl) return;

    this.shellEl.querySelector('#hud-copy-room')?.addEventListener('click', () => {
      this.callbacks.onCopyRoomCode();
    });
    this.shellEl.querySelector('#hud-heat-pill')?.addEventListener('click', () => {
      this.callbacks.onOpenBoons(playerId);
    });
    this.shellEl.querySelector('#hud-camera')?.addEventListener('click', () => {
      this.callbacks.onCycleCamera();
    });
    this.shellEl.querySelector('#hud-menu-toggle')?.addEventListener('click', () => {
      this.setMenuOpen(!this.menuOpen);
    });
    this.shellEl.querySelector('#hud-menu-dismiss')?.addEventListener('click', () => {
      this.setMenuOpen(false);
    });
    this.shellEl.querySelector('#hud-activity')?.addEventListener('click', () => {
      this.setMenuOpen(false);
      this.setActivityOpen(true);
      this.shellEl?.querySelector<HTMLButtonElement>('#hud-activity-close')?.focus();
    });
    this.shellEl.querySelector('#hud-activity-close')?.addEventListener('click', () => {
      this.setActivityOpen(false);
      this.shellEl?.querySelector<HTMLButtonElement>('#hud-menu-toggle')?.focus();
    });
    this.shellEl.querySelector('#hud-radio')?.addEventListener('click', () => {
      this.setMenuOpen(false);
      this.callbacks.onOpenRadio();
    });
    this.shellEl.querySelector('#hud-mute')?.addEventListener('click', () => {
      this.setMenuOpen(false);
      this.callbacks.onToggleMute();
    });
    this.shellEl.querySelector('#hud-help')?.addEventListener('click', () => {
      this.setMenuOpen(false);
      this.callbacks.onOpenHelp();
    });
    this.shellEl.querySelector('#hud-leave')?.addEventListener('click', () => {
      this.callbacks.onLeaveRoom();
    });

    for (const btn of this.shellEl.querySelectorAll<HTMLButtonElement>(
      '.player-row[data-player-id]',
    )) {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.playerId;
        if (pid) this.callbacks.onSelectPlayer(pid);
      });
    }

    this.shellEl.querySelector('#dock-roll')?.addEventListener('click', () => {
      this.callbacks.onRollDice();
    });
    this.shellEl.querySelector('#dock-fated-dash')?.addEventListener('click', () => {
      this.callbacks.onRerollDice();
    });
    this.shellEl.querySelector('#dock-bail')?.addEventListener('click', () => {
      this.callbacks.onPayBail();
    });
    this.shellEl.querySelector('#dock-jail-card')?.addEventListener('click', () => {
      this.callbacks.onUseJailCard();
    });
    this.shellEl.querySelector('#dock-buy')?.addEventListener('click', () => {
      this.callbacks.onBuyProperty();
    });
    this.shellEl.querySelector('#dock-auction')?.addEventListener('click', () => {
      this.callbacks.onDeclineProperty();
    });
    this.shellEl.querySelector('#dock-end-turn')?.addEventListener('click', () => {
      this.callbacks.onEndTurn();
    });
    this.shellEl.querySelector('#dock-empire')?.addEventListener('click', () => {
      this.callbacks.onOpenPortfolio();
    });
    this.shellEl.querySelector('#dock-boons')?.addEventListener('click', () => {
      this.callbacks.onOpenBoons(playerId);
    });
    this.shellEl.querySelector('#dock-trade')?.addEventListener('click', () => {
      this.callbacks.onOpenTrade();
    });
    this.shellEl.querySelector('#dock-bankrupt')?.addEventListener('click', () => {
      this.callbacks.onDeclareBankruptcy();
    });
  }
}
