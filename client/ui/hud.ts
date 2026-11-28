import { getTile } from '../../shared/boardData';
import { BOON_GODS, RARITY_META } from '../../shared/boons';
import {
  COLOR_GROUP_HEX,
  CURRENCY_SYMBOL,
  HEAT_RENT_STEP,
  JAIL_BAIL,
  MAX_GAME_ROUNDS,
  PIECE_CATALOG,
} from '../../shared/constants';
import { getEffectivePrice } from '../../shared/economy';
import { getMinigameDefinition } from '../../shared/minigames';
import type { GameState, LogEntry, PlayerState } from '../../shared/types';
import type { CameraPreset } from '../three/sceneManager';
import { FullscreenPrompt } from './fullscreen';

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
  onToggleFullscreen(): void;
  onToggleMute(): void;
  onSelectPlayer(playerId: string): void;
  onCopyRoomCode(): void;
  onLeaveRoom(): void;
}

const CAMERA_LABELS: Record<CameraPreset, string> = {
  isometric: 'Iso',
  follow: 'Follow',
  top: 'Top',
  plaza: 'Spit',
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

type HudPanel = 'menu' | 'players' | 'activity' | null;

interface HudElements {
  shell: HTMLElement;
  topbar: HTMLElement;
  playersRail: HTMLElement;
  activityScroll: HTMLElement;
  activityList: HTMLOListElement;
  dock: HTMLElement;
  toastStack: HTMLElement;
}

function actionLabel(desktop: string, compact: string): string {
  return `<span class="hud-action-desktop">${desktop}</span><span class="hud-action-compact hud-mobile-control">${compact}</span>`;
}

export class HudView {
  private root: HTMLElement;
  private callbacks: HudCallbacks;
  private elements: HudElements | null = null;
  private activityFollowsLatest = true;
  private activityResizeObserver: ResizeObserver | null = null;
  private recentToasts = new Map<string, number>();
  private panel: HudPanel = null;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      // Game-driven overlays must be resolved in-panel. Manual modals use #modal-backdrop.
      const liveModal = document.querySelector(
        '#modal-root:not(.is-hidden) .modal-backdrop:not(#modal-backdrop)',
      );
      if (!this.panel && !liveModal) return;
      event.preventDefault();
      event.stopPropagation();
      this.closePanel();
    });
    document.addEventListener('fullscreenchange', () => this.updateFullscreenLabel());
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

    const { shell, topbar, playersRail, activityScroll, activityList, dock } =
      this.ensureContainer();
    const railScrollTop = playersRail.scrollTop;
    const activeElement = document.activeElement;
    const focused = shell.contains(activeElement) ? activeElement : null;

    this.root.classList.remove('is-hidden');
    this.updateActivity(state.logs, activityScroll, activityList);

    const me = state.players.find((p) => p.id === playerId) ?? null;
    const currentTurnPlayerId = state.turnOrder[state.currentTurnIndex];
    const currentPlayer = state.players.find((p) => p.id === currentTurnPlayerId) ?? null;
    const isMyTurn = Boolean(me && !me.bankrupt && currentTurnPlayerId === playerId);
    const inDebt = Boolean(me && state.phase === 'debt' && state.debt?.playerId === playerId);

    const turnBannerInfo = animationStatus
      ? escapeHtml(animationStatus.message)
      : this.getTurnBannerText(state, playerId, currentPlayer, isMyTurn, inDebt);
    const turnClasses = `${isMyTurn ? 'is-my-turn' : ''} ${inDebt ? 'is-debt' : ''}`;
    const mobileTurnInfo = this.getMobileTurnText(
      state,
      playerId,
      currentPlayer,
      isMyTurn,
      animationStatus,
    );

    const diceRolling = animationStatus?.phase === 'rolling' && !animationStatus.diceRevealed;
    const visibleDice = diceRolling ? null : state.lastDice;
    const diceHtml = diceRolling
      ? `<div class="hud-pill hud-dice-pill">
          <span>🎲 Rolling...</span>
        </div>`
      : visibleDice
        ? `<div class="hud-pill hud-dice-pill">
            <span>🎲 ${visibleDice.die1} + ${visibleDice.die2} = ${visibleDice.total}</span>
            ${visibleDice.isDoubles ? '<span class="badge badge-host">DOUBLES!</span>' : ''}
          </div>`
        : '';

    const cash = me ? `${CURRENCY_SYMBOL}${me.cash.toLocaleString()}` : '';
    const mobileCashHtml = !me
      ? ''
      : me.bankrupt
        ? `<span class="hud-mobile-cash" id="hud-mobile-cash">${cash}</span>`
        : `<button type="button" class="btn btn-cream btn-sm hud-mobile-cash" id="hud-mobile-cash" aria-label="Cash: ${cash}. Open empire.">${cash}</button>`;

    const potHtml = state.settings.freeParkingPot
      ? `<div class="hud-pill hud-pot-pill" title="Free Amba &amp; Chips Pot">
          <span>🥭 <span class="hud-pot-label">Amba Pot: </span>${CURRENCY_SYMBOL}${state.freeParkingPot.toLocaleString()}</span>
        </div>`
      : '';

    const heatRentBonusPct = Math.max(
      0,
      Math.round((state.heatLevel - 1) * HEAT_RENT_STEP * 1000) / 10,
    );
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
    const roundProgress = `${state.roundNumber}/${MAX_GAME_ROUNDS}`;
    const mobileMenuInfo = [
      state.settings.freeParkingPot
        ? `Amba pot ${CURRENCY_SYMBOL}${state.freeParkingPot.toLocaleString()}`
        : '',
      state.settings.roguelikeMode ? `Heat ${state.heatLevel}` : '',
    ]
      .filter(Boolean)
      .join(' · ');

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

    const myOwnedCount = me ? (ownedByPlayer.get(me.id)?.length ?? 0) : 0;
    const canManage =
      me &&
      !me.bankrupt &&
      state.status === 'playing' &&
      state.phase !== 'minigame' &&
      !animationStatus;
    const tradeDisabled = state.phase === 'auction' || state.activeTrade !== null;
    const dockTrayHtml = this.buildDockTray(
      state,
      me,
      isMyTurn,
      inDebt,
      myOwnedCount,
      tradeDisabled,
      animationStatus,
    );
    topbar.innerHTML = `
        <div class="hud-mobile-summary hud-mobile-control">
          <span class="hud-mobile-round"><span>Round</span> <span>${roundProgress}</span></span>
          ${mobileCashHtml}
          <span class="hud-mobile-turn ${turnClasses}" role="status"><span>${mobileTurnInfo}</span></span>
          ${visibleDice ? `<span class="hud-mobile-dice" role="img" aria-label="Dice total: ${visibleDice.total}">🎲 ${visibleDice.total}</span>` : ''}
        </div>
        <div class="hud-top-left">
          <span class="hud-pill" title="The last surviving chef or the highest net worth at closing wins">Round ${roundProgress}</span>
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
          <div class="hud-pill hud-turn-banner ${turnClasses}" role="status">
            <span>${turnBannerInfo}</span>
          </div>
          ${diceHtml}
        </div>

        <div class="hud-top-right">
          <button type="button" class="btn btn-cream btn-sm" id="hud-camera" title="Cycle Camera (C)" aria-label="Cycle camera: ${CAMERA_LABELS[cameraPreset]}">
            🎥 ${CAMERA_LABELS[cameraPreset]}
          </button>
          <button type="button" class="btn btn-cream hud-mobile-control" id="hud-menu-toggle" aria-label="Table menu" aria-controls="hud-menu-panel">☰</button>
          <button type="button" class="hud-menu-scrim" id="hud-menu-dismiss" aria-hidden="true" tabindex="-1"></button>
          <div class="hud-menu-panel" id="hud-menu-panel">
            <button type="button" class="btn btn-cream btn-sm hud-mobile-control" id="hud-players" aria-controls="hud-roster-panel">Players</button>
            <button type="button" class="btn btn-cream btn-sm hud-mobile-control" id="hud-activity" aria-controls="hud-activity-panel">Activity</button>
            <button type="button" class="btn btn-cream btn-sm hud-mobile-control" id="hud-radio">Radio</button>
            <button type="button" class="btn btn-cream btn-sm hud-mobile-control" id="hud-mobile-invite" title="Copy invite link">Invite ${escapeHtml(state.roomCode)}</button>
            <button type="button" class="btn btn-cream btn-sm hud-mobile-control" id="hud-mobile-camera">Camera: ${CAMERA_LABELS[cameraPreset]}</button>
            ${
              canManage
                ? `
              <button type="button" class="btn btn-gold btn-sm hud-mobile-control" id="hud-mobile-empire">Empire</button>
              ${state.settings.roguelikeMode ? '<button type="button" class="btn btn-boons btn-sm hud-mobile-control" id="hud-mobile-boons">Boons</button>' : ''}
              <button type="button" class="btn btn-teal btn-sm hud-mobile-control" id="hud-mobile-trade" ${tradeDisabled ? 'disabled' : ''}>Trade</button>
            `
                : ''
            }
            ${FullscreenPrompt.isAvailable() ? '<button type="button" class="btn btn-cream btn-sm hud-mobile-control" id="hud-fullscreen">Fullscreen</button>' : ''}
            <button type="button" class="btn btn-cream btn-sm" id="hud-mute" title="Toggle Sound">
              ${muted ? '🔇 Muted' : '🔊 SFX'}
            </button>
            <button type="button" class="btn btn-gold btn-sm" id="hud-help" title="Rules & Controls" aria-label="Rules and controls">
              ❓<span class="hud-mobile-control"> Rules</span>
            </button>
            <button type="button" class="btn btn-paprika btn-sm" id="hud-leave" title="Leave Room" aria-label="Leave room">
              🚪<span class="hud-mobile-control"> Leave</span>
            </button>
            ${mobileMenuInfo ? `<div class="hud-mobile-menu-info hud-mobile-control">${mobileMenuInfo}</div>` : ''}
          </div>
    `;
    playersRail.innerHTML = playersHtml;
    dock.innerHTML = dockTrayHtml;

    this.setPanel(this.panel);
    this.updateFullscreenLabel();
    this.bindEvents(playerId);
    playersRail.scrollTop = railScrollTop;
    if (focused?.id && !shell.contains(focused)) {
      shell
        .querySelector<HTMLElement>(`#${CSS.escape(focused.id)}`)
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

    const { toastStack } = this.ensureContainer();

    const toast = document.createElement('div');
    toast.className = `hud-toast tone-${tone}`;
    toast.textContent = message;
    toastStack.appendChild(toast);

    while (toastStack.children.length > 4) {
      toastStack.firstElementChild?.remove();
    }

    window.setTimeout(
      () => {
        toast.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(-8px)';
        window.setTimeout(() => toast.remove(), 260);
      },
      tone === 'card' || tone === 'win' || tone === 'danger' ? 8500 : 5200,
    );
  }

  hide(): void {
    this.root.classList.add('is-hidden');
    this.setPanel(null);
    this.activityFollowsLatest = true;
    if (this.elements) {
      const { topbar, playersRail, activityList, dock } = this.elements;
      topbar.replaceChildren();
      playersRail.replaceChildren();
      activityList.replaceChildren();
      dock.replaceChildren();
    }
  }

  private ensureContainer(): HudElements {
    if (this.elements && this.root.contains(this.elements.shell)) return this.elements;

    this.root.innerHTML = `
      <div class="hud-shell">
        <div class="hud-topbar"></div>
        <div class="hud-middle">
          <div class="hud-left-column">
            <div class="hud-roster-panel" id="hud-roster-panel">
              <div class="hud-roster-head hud-mobile-control">
                <strong>At the table</strong>
                <button type="button" class="btn btn-cream" id="hud-players-close" aria-label="Close players">×</button>
              </div>
              <div class="hud-players-rail" role="group" aria-label="Chefs at the table"></div>
            </div>
            <div class="hud-log-feed" id="hud-activity-panel">
              <div class="hud-activity-head">
                <strong id="hud-activity-title">Kitchen activity</strong>
                <button type="button" class="btn btn-cream hud-mobile-control" id="hud-activity-close" aria-label="Close activity">×</button>
              </div>
              <div class="hud-log-scroll" id="hud-activity-history" tabindex="0" role="region" aria-labelledby="hud-activity-title">
                <ol class="hud-log-list" role="list"></ol>
                <p class="hud-log-empty">Kitchen is open! Roll the dice to start grilling.</p>
              </div>
            </div>
          </div>
        </div>
        <div class="hud-bottom-dock"></div>
      </div>
      <div class="hud-toast-stack"></div>
    `;
    const shell = this.root.querySelector<HTMLElement>('.hud-shell')!;
    const activityScroll = shell.querySelector<HTMLElement>('#hud-activity-history')!;
    this.elements = {
      shell,
      topbar: shell.querySelector<HTMLElement>('.hud-topbar')!,
      playersRail: shell.querySelector<HTMLElement>('.hud-players-rail')!,
      activityScroll,
      activityList: activityScroll.querySelector<HTMLOListElement>('.hud-log-list')!,
      dock: shell.querySelector<HTMLElement>('.hud-bottom-dock')!,
      toastStack: this.root.querySelector<HTMLElement>('.hud-toast-stack')!,
    };
    for (const button of shell.querySelectorAll('#hud-players-close, #hud-activity-close')) {
      button.addEventListener('click', () => this.closePanel());
    }
    activityScroll.addEventListener('keydown', (event) => {
      // Keep the browser's scrolling behavior without invoking the global roll shortcut.
      if (event.code === 'Space') event.stopPropagation();
    });
    activityScroll.addEventListener('scroll', () => {
      const height = activityScroll.clientHeight;
      if (height > 0) {
        this.activityFollowsLatest =
          activityScroll.scrollHeight - height - activityScroll.scrollTop <= 1;
      }
    });
    this.activityResizeObserver?.disconnect();
    if (typeof ResizeObserver !== 'undefined') {
      this.activityResizeObserver = new ResizeObserver(() => {
        if (this.activityFollowsLatest && activityScroll.clientHeight > 0) {
          activityScroll.scrollTop = activityScroll.scrollHeight;
        }
      });
      this.activityResizeObserver.observe(activityScroll);
    }
    return this.elements;
  }

  private updateActivity(
    logs: readonly LogEntry[],
    viewport: HTMLElement,
    list: HTMLOListElement,
  ): void {
    const previousCount = list.childElementCount;
    const previousFirst = list.firstElementChild;
    const previousLastId = list.lastElementChild?.getAttribute('data-log-id');
    const firstId = logs[0]?.id;
    if (
      logs.length === previousCount &&
      firstId === previousFirst?.getAttribute('data-log-id') &&
      logs[logs.length - 1]?.id === previousLastId
    ) {
      return;
    }

    const height = viewport.clientHeight;
    let scrollTop = viewport.scrollTop;
    if (height > 0) {
      this.activityFollowsLatest = viewport.scrollHeight - height - scrollTop <= 1;
    }

    // Snapshots append at the tail and may expire entries at the head.
    let next = previousLastId === undefined ? 0 : logs.length;
    while (next > 0 && logs[next - 1].id !== previousLastId) next--;
    const expired = previousCount - next;
    const firstRetained = next > 0 ? list.children.item(expired) : null;
    if (!previousFirst || !firstRetained || firstRetained.getAttribute('data-log-id') !== firstId) {
      list.replaceChildren();
      next = 0;
      this.activityFollowsLatest = true;
    } else if (expired > 0) {
      if (height > 0 && !this.activityFollowsLatest) {
        scrollTop -=
          firstRetained.getBoundingClientRect().top - previousFirst.getBoundingClientRect().top;
      }
      for (let i = 0; i < expired; i++) list.firstElementChild?.remove();
    }

    for (; next < logs.length; next++) {
      const { id, text, tone } = logs[next];
      const row = document.createElement('li');
      row.dataset.logId = id;
      row.className = `log-line tone-${tone}`;
      row.textContent = text;
      list.append(row);
    }
    if (height > 0) {
      if (this.activityFollowsLatest) viewport.scrollTop = viewport.scrollHeight;
      else if (expired > 0) viewport.scrollTop = scrollTop;
    }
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
        : '👑 Shared victory!';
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
          return tile && currentPlayer
            ? `🏪 Buy ${escapeHtml(tile.shortName)} for ${CURRENCY_SYMBOL}${getEffectivePrice(state, currentPlayer, tile.price ?? 0, true)} or Auction?`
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

  private getMobileTurnText(
    state: GameState,
    playerId: string,
    currentPlayer: PlayerState | null,
    isMyTurn: boolean,
    animationStatus?: AnimationHudStatus | null,
  ): string {
    const chef = escapeHtml(currentPlayer?.name ?? 'Chef');
    if (animationStatus) {
      const phase = animationStatus.phase === 'rolling' ? 'Rolling' : 'Moving';
      return isMyTurn ? `You · ${phase}` : `${phase} · ${chef}`;
    }
    if (state.status === 'finished') {
      const winner = state.players.find((p) => p.id === state.winnerId);
      return winner ? `${escapeHtml(winner.name)} wins` : 'Shared victory';
    }
    switch (state.phase) {
      case 'minigame':
        return 'Showdown';
      case 'choosingBoon': {
        if (state.pendingBoon?.playerId === playerId) return 'Choose a boon';
        const chooser = state.players.find((p) => p.id === state.pendingBoon?.playerId);
        return `Choosing boon · ${chooser ? escapeHtml(chooser.name) : chef}`;
      }
      case 'auction':
        return state.auction
          ? `Auction · ${escapeHtml(getTile(state.auction.tileIndex).shortName)}`
          : 'Auction';
      case 'debt': {
        if (!state.debt) break;
        const amount = `${CURRENCY_SYMBOL}${state.debt.amountOwed.toLocaleString()}`;
        if (state.debt.playerId === playerId) return `You owe ${amount}`;
        const debtor = state.players.find((p) => p.id === state.debt?.playerId);
        return `${amount} debt · ${debtor ? escapeHtml(debtor.name) : chef}`;
      }
      case 'preRoll':
        if (!isMyTurn) return `To roll · ${chef}`;
        return currentPlayer?.inJail ? 'Your turn · Audit' : 'Your turn';
      case 'awaitingBuyDecision':
        if (!isMyTurn) return `Property decision · ${chef}`;
        return state.pendingTileIndex === null
          ? 'Buy or auction?'
          : `Buy ${escapeHtml(getTile(state.pendingTileIndex).shortName)}?`;
    }
    return isMyTurn ? 'Your turn' : `${chef}'s turn`;
  }

  private buildDockTray(
    state: GameState,
    me: PlayerState | null,
    isMyTurn: boolean,
    inDebt: boolean,
    myOwnedCount: number,
    tradeDisabled: boolean,
    animationStatus?: AnimationHudStatus | null,
  ): string {
    if (animationStatus) {
      const chipText = animationStatus.phase === 'rolling' ? '🎲 Rolling...' : '👟 Moving...';
      return `<div class="hud-dock-tray"><span class="badge badge-host hud-rolling-chip">${chipText}</span></div>`;
    }

    if (!me || me.bankrupt || state.status === 'finished' || state.phase === 'minigame') {
      return '';
    }

    const buttons: string[] = [];

    if (isMyTurn && state.phase === 'preRoll') {
      buttons.push(`
        <button type="button" class="btn btn-primary btn-lg" id="dock-roll">
          ${actionLabel('🎲 ROLL DICE', 'Roll')}
        </button>
      `);
      if (me.inJail) {
        buttons.push(`
          <button type="button" class="btn btn-saffron" id="dock-bail" ${me.cash >= JAIL_BAIL ? '' : 'disabled'}>
            ${actionLabel(`💸 PAY BAIL (${CURRENCY_SYMBOL}${JAIL_BAIL})`, `Pay bail ${CURRENCY_SYMBOL}${JAIL_BAIL}`)}
          </button>
        `);
        if (me.getOutOfJailCards > 0) {
          buttons.push(`
            <button type="button" class="btn btn-teal" id="dock-jail-card">
              ${actionLabel(`🃏 CLEAN AUDIT PASS (${me.getOutOfJailCards})`, 'Use pass')}
            </button>
          `);
        }
      }
    }

    if (isMyTurn && state.phase === 'awaitingBuyDecision' && state.pendingTileIndex !== null) {
      const tile = getTile(state.pendingTileIndex);
      const price = getEffectivePrice(state, me, tile.price ?? 0, true);
      buttons.push(`
        <button type="button" class="btn btn-primary btn-lg" id="dock-buy" ${me.cash >= price ? '' : 'disabled'}>
          ${actionLabel(`🛒 BUY (${CURRENCY_SYMBOL}${price})`, `Buy ${CURRENCY_SYMBOL}${price}`)}
        </button>
      `);
      buttons.push(`
        <button type="button" class="btn btn-saffron btn-lg" id="dock-auction">
          ${actionLabel('🔨 AUCTION', 'Auction')}
        </button>
      `);
    }

    if (isMyTurn && state.phase === 'postRoll') {
      const hasBonusRoll = Boolean(state.lastDice?.isDoubles) && !me.inJail && me.doublesCount > 0;
      buttons.push(`
        <button type="button" class="btn ${hasBonusRoll ? 'btn-gold' : 'btn-primary'} btn-lg" id="dock-end-turn">
          ${hasBonusRoll ? actionLabel('🎲 ROLL DOUBLES AGAIN!', 'Roll again') : actionLabel('⏭️ END TURN', 'End turn')}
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
          ${actionLabel(`⚡ FATED DASH (${me.rerollTokens})`, `Dash ×${me.rerollTokens}`)}
        </button>
      `);
    }
    const hasTurnActions = buttons.length > 0 || inDebt;

    buttons.push(`
      <button type="button" class="btn btn-gold" id="dock-empire">
        ${actionLabel(`🏪 EMPIRE (${myOwnedCount})`, 'Empire')}
      </button>
    `);

    if (state.settings.roguelikeMode) {
      buttons.push(`
        <button type="button" class="btn btn-boons" id="dock-boons">
          ✨ BOONS (${me.boons.length})
        </button>
      `);
    }

    buttons.push(`
      <button type="button" class="btn btn-teal" id="dock-trade" ${tradeDisabled ? 'disabled' : ''}>
        🤝 TRADE
      </button>
    `);

    if (inDebt) {
      buttons.push(`
        <button type="button" class="btn btn-paprika btn-lg" id="dock-bankrupt">
          ${actionLabel('🏳️ DECLARE BANKRUPTCY', 'Bankruptcy')}
        </button>
      `);
    }

    return `<div class="hud-dock-tray${hasTurnActions ? ' has-turn-actions' : ''}${inDebt ? ' is-debt' : ''}">${buttons.join('')}</div>`;
  }

  private updateFullscreenLabel(): void {
    const button = this.elements?.shell.querySelector('#hud-fullscreen');
    if (button) button.textContent = document.fullscreenElement ? 'Exit fullscreen' : 'Fullscreen';
  }

  private setPanel(panel: HudPanel): void {
    this.panel = panel;
    const shell = this.elements?.shell;
    shell?.classList.toggle('is-menu-open', panel === 'menu');
    shell?.classList.toggle('is-players-open', panel === 'players');
    shell?.classList.toggle('is-activity-open', panel === 'activity');
    shell
      ?.querySelector('#hud-menu-toggle')
      ?.setAttribute('aria-expanded', String(panel === 'menu'));
  }

  private closePanel(): void {
    if (!this.panel) return;
    this.setPanel(null);
    this.elements?.shell
      ?.querySelector<HTMLButtonElement>('#hud-menu-toggle')
      ?.focus({ preventScroll: true });
  }

  private bindEvents(playerId: string): void {
    const shell = this.elements?.shell;
    if (!shell) return;

    const onClick = (selector: string, action: () => void): void => {
      for (const button of shell.querySelectorAll(selector)) {
        button.addEventListener('click', action);
      }
    };
    const onPanelAction = (selector: string, action: () => void): void => {
      onClick(selector, () => {
        this.closePanel();
        action();
      });
    };

    onClick('#hud-menu-toggle', () => {
      if (this.panel === 'menu') this.closePanel();
      else this.setPanel('menu');
    });
    onClick('#hud-menu-dismiss', () => this.closePanel());
    onClick('#hud-players', () => {
      this.setPanel('players');
      shell.querySelector<HTMLButtonElement>('#hud-players-close')?.focus();
    });
    onClick('#hud-activity', () => {
      this.setPanel('activity');
      this.activityFollowsLatest = true;
      const viewport = this.elements?.activityScroll;
      if (viewport) viewport.scrollTop = viewport.scrollHeight;
      shell.querySelector<HTMLButtonElement>('#hud-activity-close')?.focus({ preventScroll: true });
    });
    onPanelAction('#hud-copy-room, #hud-mobile-invite', () => this.callbacks.onCopyRoomCode());
    onPanelAction('#hud-camera, #hud-mobile-camera', () => this.callbacks.onCycleCamera());
    onPanelAction('#hud-radio', () => this.callbacks.onOpenRadio());
    onPanelAction('#hud-fullscreen', () => this.callbacks.onToggleFullscreen());
    onPanelAction('#hud-mute', () => this.callbacks.onToggleMute());
    onPanelAction('#hud-help', () => this.callbacks.onOpenHelp());
    onPanelAction('#hud-leave', () => this.callbacks.onLeaveRoom());

    for (const button of shell.querySelectorAll<HTMLButtonElement>('.player-row[data-player-id]')) {
      button.addEventListener('click', () => {
        const targetId = button.dataset.playerId;
        if (!targetId) return;
        this.closePanel();
        this.callbacks.onSelectPlayer(targetId);
      });
    }

    onClick('#dock-roll', () => this.callbacks.onRollDice());
    onClick('#dock-fated-dash', () => this.callbacks.onRerollDice());
    onClick('#dock-bail', () => this.callbacks.onPayBail());
    onClick('#dock-jail-card', () => this.callbacks.onUseJailCard());
    onClick('#dock-buy', () => this.callbacks.onBuyProperty());
    onClick('#dock-auction', () => this.callbacks.onDeclineProperty());
    onClick('#dock-end-turn', () => this.callbacks.onEndTurn());
    onPanelAction('button#hud-mobile-cash, #hud-mobile-empire, #dock-empire', () =>
      this.callbacks.onOpenPortfolio(),
    );
    onPanelAction('#hud-heat-pill, #hud-mobile-boons, #dock-boons', () =>
      this.callbacks.onOpenBoons(playerId),
    );
    onPanelAction('#hud-mobile-trade, #dock-trade', () => this.callbacks.onOpenTrade());
    onClick('#dock-bankrupt', () => this.callbacks.onDeclareBankruptcy());
  }
}
