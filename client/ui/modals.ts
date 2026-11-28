import { getGroupTiles, getTile, isOwnableTile } from '../../shared/boardData';
import { BOON_GODS, RARITY_META } from '../../shared/boons';
import {
  AUCTION_DURATION_MS,
  COLOR_GROUP_HEX,
  COLOR_GROUP_NAMES,
  CURRENCY_SYMBOL,
  FREE_PARKING_POT_CAP,
  HEAT_RENT_STEP,
  JAIL_BAIL,
  MATCH_DURATION_MS,
  MAX_GAME_ROUNDS,
  PIECE_CATALOG,
} from '../../shared/constants';
import {
  balanceRent,
  getEffectivePrice,
  getUnmortgageCost,
  mortgagePrincipal,
  propertyEquity,
} from '../../shared/economy';
import type {
  BoardTile,
  BoonGodId,
  BoonInstance,
  ColorGroup,
  GameState,
  PlayerState,
  TradeOffer,
} from '../../shared/types';
import { MinigameArena, renderMinigameResultModal } from './minigames';

const HEAT_PERCENT_FORMAT = new Intl.NumberFormat(undefined, {
  style: 'percent',
  maximumFractionDigits: 1,
});

const FINISH_SUMMARIES = {
  lastChef: 'The last chef standing wins immediately.',
  roundLimit: `${MAX_GAME_ROUNDS} rounds complete. Highest net worth wins.`,
  deadline: `The ${MATCH_DURATION_MS / 60_000}-minute match timer expired. Highest net worth wins.`,
};

export interface ModalCallbacks {
  onBuyProperty(): void;
  onDeclineProperty(): void;
  onBuildUpgrade(tileIndex: number): void;
  onSellUpgrade(tileIndex: number): void;
  onMortgage(tileIndex: number): void;
  onUnmortgage(tileIndex: number): void;
  onPlaceBid(amount: number): void;
  onPassAuction(): void;
  onProposeTrade(offer: Omit<TradeOffer, 'id' | 'fromPlayerId' | 'createdAt'>): void;
  onRespondTrade(tradeId: string, accept: boolean): void;
  onCancelTrade(tradeId: string): void;
  onChooseBoon(boonId: string): void;
  onRerollBoons(): void;
  onSubmitMinigameScore(minigameId: string, score: number): void;
  onMinigameTick?: () => void;
  onBackToLobby(): void;
  onCloseTile(): void;
}

type ActiveModal =
  | { kind: 'none' }
  | { kind: 'tile'; tileIndex: number }
  | { kind: 'portfolio' }
  | { kind: 'trade' }
  | { kind: 'boons'; targetPlayerId: string }
  | { kind: 'help' };

interface TradeDraft {
  toPlayerId: string;
  offeredCash: number;
  requestedCash: number;
  offeredProperties: Set<number>;
  requestedProperties: Set<number>;
  offeredJailCards: number;
  requestedJailCards: number;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isLightColor(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 175;
}

export class ModalManager {
  private root: HTMLElement;
  private callbacks: ModalCallbacks;

  private state: GameState | null = null;
  private playerId: string | null = null;
  private manualModal: ActiveModal = { kind: 'none' };
  private modalKey: string | null = null;
  private modalCard: HTMLElement | null = null;

  private lastAutoBuyKey: string | null = null;
  private dismissedCardAt: number | null = null;
  private lastFlippedCardAt: number | null = null;
  private dismissedMinigameResultId: string | null = null;
  private auctionTickTimer: number | null = null;
  private lastAuctionRenderKey: string | null = null;
  private animationHeld = false;
  private minigameArena: MinigameArena;

  private tradeDraft: TradeDraft | null = null;

  constructor(root: HTMLElement, callbacks: ModalCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.minigameArena = new MinigameArena(this.root, {
      onSubmitScore: (minigameId, score) => {
        this.callbacks.onSubmitMinigameScore(minigameId, score);
      },
      onTick: () => {
        this.callbacks.onMinigameTick?.();
      },
    });
  }

  setAnimationHold(held: boolean): void {
    this.animationHeld = held;
    if (held) {
      if (this.manualModal.kind === 'tile') {
        this.manualModal = { kind: 'none' };
      }
      this.render();
      return;
    }
    if (this.state && this.playerId) {
      this.syncState(this.state, this.playerId);
    } else {
      this.render();
    }
  }

  prepareSnapshot(state: GameState): void {
    this.animationHeld = false;
    this.lastAutoBuyKey = null;
    this.dismissedCardAt = state.lastCard?.drawnAt ?? null;
    this.dismissedMinigameResultId = state.lastMinigameResult?.id ?? null;
  }

  syncState(state: GameState, playerId: string): void {
    if (this.state && this.state.roomCode !== state.roomCode) this.closeAll();
    this.state = state;
    this.playerId = playerId;

    if (state.status === 'lobby') {
      this.closeAll();
      return;
    }

    // Auto-open Deed Card once per turn/tile when awaiting buy decision on our turn
    if (!this.animationHeld) {
      const currentTurnPlayerId = state.turnOrder[state.currentTurnIndex];
      if (
        state.status === 'playing' &&
        state.phase === 'awaitingBuyDecision' &&
        currentTurnPlayerId === playerId &&
        state.pendingTileIndex !== null
      ) {
        const key = `${state.turnNumber}:${state.pendingTileIndex}`;
        if (this.lastAutoBuyKey !== key) {
          this.lastAutoBuyKey = key;
          this.manualModal = { kind: 'tile', tileIndex: state.pendingTileIndex };
        }
      } else if (state.phase !== 'awaitingBuyDecision') {
        this.lastAutoBuyKey = null;
      }
    }

    // Close tile modal automatically if auction starts on it? Let auction overlay take priority!
    this.render();
  }

  openTileInspector(tileIndex: number): void {
    this.manualModal = { kind: 'tile', tileIndex };
    this.render();
  }

  openPortfolio(): void {
    this.manualModal = { kind: 'portfolio' };
    this.render();
  }

  openTradeComposer(targetPlayerId?: string): void {
    if (!this.state || !this.playerId) return;
    const candidates = this.state.players.filter((p) => p.id !== this.playerId && !p.bankrupt);
    if (candidates.length === 0) return;

    const chosenTarget =
      targetPlayerId && candidates.some((c) => c.id === targetPlayerId)
        ? targetPlayerId
        : candidates[0].id;

    this.tradeDraft = {
      toPlayerId: chosenTarget,
      offeredCash: 0,
      requestedCash: 0,
      offeredProperties: new Set<number>(),
      requestedProperties: new Set<number>(),
      offeredJailCards: 0,
      requestedJailCards: 0,
    };
    this.manualModal = { kind: 'trade' };
    this.render();
  }

  openHelp(): void {
    this.manualModal = { kind: 'help' };
    this.render();
  }

  openBoonsInspector(targetPlayerId?: string): void {
    if (!this.state || !this.playerId) return;
    const chosenId =
      targetPlayerId && this.state.players.some((p) => p.id === targetPlayerId)
        ? targetPlayerId
        : this.playerId;
    this.manualModal = { kind: 'boons', targetPlayerId: chosenId };
    this.render();
  }

  closeAll(): void {
    this.stopAuctionTicker();
    this.minigameArena.unmount();
    this.lastAuctionRenderKey = null;
    this.manualModal = { kind: 'none' };
    this.tradeDraft = null;
    this.lastFlippedCardAt = null;
    this.hideModal();
  }

  private dismissManualModal(): void {
    const wasTile = this.manualModal.kind === 'tile';
    this.manualModal = { kind: 'none' };
    this.tradeDraft = null;
    if (wasTile) {
      this.callbacks.onCloseTile();
    }
    this.render();
  }

  private render(): void {
    const state = this.state;
    const playerId = this.playerId;

    if (!state || !playerId || state.status === 'lobby') {
      this.closeAll();
      return;
    }

    if (!this.animationHeld) {
      // Priority 1: Victory Modal
      if (state.status === 'finished') {
        this.stopAuctionTicker();
        this.minigameArena.unmount();
        this.lastAuctionRenderKey = null;
        this.root.classList.remove('is-hidden');
        this.renderVictoryModal(state);
        return;
      }

      // Priority 1.5: Live Mario Party Shawarma Showdown Mini-Game
      if (state.phase === 'minigame' && state.minigame) {
        this.stopAuctionTicker();
        this.lastAuctionRenderKey = null;
        this.modalKey = null;
        this.modalCard = null;
        this.root.classList.remove('is-hidden');
        this.minigameArena.mountOrUpdate(state, playerId);
        return;
      }
      this.minigameArena.unmount();

      // Priority 2: Live Auction Overlay
      if (state.phase === 'auction' && state.auction) {
        this.root.classList.remove('is-hidden');
        this.renderAuctionModal(state, playerId);
        return;
      }
      this.stopAuctionTicker();
      this.lastAuctionRenderKey = null;

      // Priority 2.5: Hades-style Shawarma God Boon Selection (only for the choosing player)
      if (
        state.phase === 'choosingBoon' &&
        state.pendingBoon &&
        state.pendingBoon.playerId === playerId
      ) {
        this.root.classList.remove('is-hidden');
        this.renderBoonSelectionModal(state, playerId);
        return;
      }

      // Priority 3: Incoming / Active Trade involving player
      if (
        state.activeTrade &&
        (state.activeTrade.toPlayerId === playerId || state.activeTrade.fromPlayerId === playerId)
      ) {
        this.root.classList.remove('is-hidden');
        this.renderActiveTradeModal(state, playerId, state.activeTrade);
        return;
      }

      // Priority 3.5: Unseen Showdown Result Banner
      if (
        state.lastMinigameResult &&
        state.lastMinigameResult.id !== this.dismissedMinigameResultId &&
        (state.lastMinigameResult.challengerId === playerId ||
          state.lastMinigameResult.opponentId === playerId)
      ) {
        const result = state.lastMinigameResult;
        this.root.classList.remove('is-hidden');
        const key = `minigame-result:${result.id}`;
        if (this.modalKey === key) return;
        this.modalKey = key;
        this.modalCard = null;
        renderMinigameResultModal(this.root, result, state, () => {
          this.dismissedMinigameResultId = result.id;
          this.render();
        });
        this.root.querySelector('.modal-card')?.classList.add('is-entering');
        return;
      }

      // Priority 4: Unseen Amba Rush / Savta's Secret Card Reveal
      if (state.lastCard && state.lastCard.drawnAt !== this.dismissedCardAt) {
        this.root.classList.remove('is-hidden');
        this.renderCardRevealModal(state);
        return;
      }
    } else {
      this.stopAuctionTicker();
      this.minigameArena.unmount();
      this.lastAuctionRenderKey = null;
    }

    // Priority 5: Manual modals
    if (this.manualModal.kind === 'tile') {
      this.root.classList.remove('is-hidden');
      this.renderTileModal(state, playerId, this.manualModal.tileIndex);
      return;
    }
    if (this.manualModal.kind === 'portfolio') {
      this.root.classList.remove('is-hidden');
      this.renderPortfolioModal(state, playerId);
      return;
    }
    if (this.manualModal.kind === 'trade') {
      this.root.classList.remove('is-hidden');
      const activeId =
        document.activeElement instanceof HTMLInputElement &&
        this.root.contains(document.activeElement)
          ? document.activeElement.id
          : null;
      this.renderTradeComposerModal(state, playerId);
      if (activeId) {
        const restored = this.root.querySelector<HTMLInputElement>(`#${activeId}`);
        if (restored) {
          restored.focus();
          const len = restored.value.length;
          try {
            restored.setSelectionRange(len, len);
          } catch {
            // type="number" doesn't support setSelectionRange in all browsers
          }
        }
      }
      return;
    }
    if (this.manualModal.kind === 'boons') {
      this.root.classList.remove('is-hidden');
      this.renderBoonsInspectorModal(state, playerId, this.manualModal.targetPlayerId);
      return;
    }
    if (this.manualModal.kind === 'help') {
      this.root.classList.remove('is-hidden');
      this.renderHelpModal();
      return;
    }

    // Nothing to show
    this.hideModal();
  }

  private hideModal(): void {
    this.modalKey = null;
    this.modalCard = null;
    this.root.replaceChildren();
    this.root.classList.add('is-hidden');
  }

  // Keep the animated shell in place while a presentation's live content changes.
  private setModalContent(
    key: string,
    className: string,
    content: string,
    options?: { backdropId?: string; cardStyle?: string; animate?: boolean },
  ): void {
    if (this.modalKey === key && this.modalCard) {
      const scrollTop = this.modalCard.scrollTop;
      this.modalCard.innerHTML = content;
      if (scrollTop) this.modalCard.scrollTop = scrollTop;
      return;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    if (options?.backdropId) backdrop.id = options.backdropId;

    const card = document.createElement('div');
    card.className = className;
    if (options?.animate !== false) card.classList.add('is-entering');
    if (options?.cardStyle) card.style.cssText = options.cardStyle;
    card.innerHTML = content;
    backdrop.append(card);
    this.root.replaceChildren(backdrop);
    this.modalKey = key;
    this.modalCard = card;
  }

  // =========================================================================
  // Rule Helpers
  // =========================================================================

  private ownsFullGroup(state: GameState, ownerId: string, group: ColorGroup): boolean {
    return getGroupTiles(group).every((t) => state.properties[t.index]?.ownerId === ownerId);
  }

  private canBuild(
    state: GameState,
    playerId: string,
    tile: BoardTile,
  ): { ok: boolean; reason?: string } {
    if (tile.type !== 'property' || !tile.colorGroup || !tile.houseCost) {
      return { ok: false, reason: 'Only street districts can add Pita Bastas.' };
    }
    const isMyTurn = state.turnOrder[state.currentTurnIndex] === playerId;
    if (!isMyTurn || (state.phase !== 'preRoll' && state.phase !== 'postRoll')) {
      return { ok: false, reason: 'Build on your turn before or after rolling.' };
    }
    const prop = state.properties[tile.index];
    const me = state.players.find((p) => p.id === playerId);
    if (!prop || !me || prop.ownerId !== playerId) {
      return { ok: false, reason: 'You do not own this tile.' };
    }
    if (!this.ownsFullGroup(state, playerId, tile.colorGroup)) {
      return { ok: false, reason: 'Own the full district to build Pita Bastas.' };
    }
    const groupTiles = getGroupTiles(tile.colorGroup);
    if (groupTiles.some((t) => state.properties[t.index]?.mortgaged)) {
      return { ok: false, reason: 'Unmortgage all tiles in this district first.' };
    }
    if (prop.level >= 5) {
      return { ok: false, reason: 'Maxed out at Shipudiya Palace!' };
    }
    const minLevel = Math.min(...groupTiles.map((t) => state.properties[t.index]?.level ?? 0));
    if (prop.level > minLevel) {
      return { ok: false, reason: 'Build evenly across the district!' };
    }
    const cost = getEffectivePrice(state, me, tile.houseCost);
    if (me.cash < cost) {
      return { ok: false, reason: `Need ${CURRENCY_SYMBOL}${cost} to upgrade.` };
    }
    return { ok: true };
  }

  private canSell(
    state: GameState,
    playerId: string,
    tile: BoardTile,
  ): { ok: boolean; reason?: string } {
    if (tile.type !== 'property' || !tile.colorGroup || !tile.houseCost) {
      return { ok: false };
    }
    const isMyTurn = state.turnOrder[state.currentTurnIndex] === playerId;
    const inDebt = state.phase === 'debt' && state.debt?.playerId === playerId;
    if (!inDebt && (!isMyTurn || (state.phase !== 'preRoll' && state.phase !== 'postRoll'))) {
      return { ok: false };
    }
    const prop = state.properties[tile.index];
    if (!prop || prop.ownerId !== playerId || prop.level <= 0) {
      return { ok: false };
    }
    const groupTiles = getGroupTiles(tile.colorGroup);
    const maxLevel = Math.max(...groupTiles.map((t) => state.properties[t.index]?.level ?? 0));
    if (prop.level < maxLevel) {
      return { ok: false, reason: 'Sell evenly from the tallest Pita Basta first!' };
    }
    return { ok: true };
  }

  private canMortgage(
    state: GameState,
    playerId: string,
    tile: BoardTile,
  ): { ok: boolean; reason?: string } {
    if (!isOwnableTile(tile) || !tile.mortgageValue) return { ok: false };
    const isMyTurn = state.turnOrder[state.currentTurnIndex] === playerId;
    const inDebt = state.phase === 'debt' && state.debt?.playerId === playerId;
    if (!inDebt && (!isMyTurn || (state.phase !== 'preRoll' && state.phase !== 'postRoll'))) {
      return { ok: false };
    }
    const prop = state.properties[tile.index];
    if (!prop || prop.ownerId !== playerId || prop.mortgaged) return { ok: false };
    if (tile.colorGroup) {
      const hasBuildings = getGroupTiles(tile.colorGroup).some(
        (t) => (state.properties[t.index]?.level ?? 0) > 0,
      );
      if (hasBuildings) {
        return { ok: false, reason: 'Sell all Pita Bastas in this district before mortgaging.' };
      }
    }
    return { ok: true };
  }

  private canUnmortgage(
    state: GameState,
    playerId: string,
    tile: BoardTile,
  ): { ok: boolean; reason?: string } {
    if (!isOwnableTile(tile) || !tile.mortgageValue) return { ok: false };
    const isMyTurn = state.turnOrder[state.currentTurnIndex] === playerId;
    if (!isMyTurn || (state.phase !== 'preRoll' && state.phase !== 'postRoll'))
      return { ok: false };
    const prop = state.properties[tile.index];
    const me = state.players.find((p) => p.id === playerId);
    if (!prop || !me || prop.ownerId !== playerId || !prop.mortgaged) return { ok: false };
    const cost = getUnmortgageCost(state, me, tile);
    if (me.cash < cost)
      return { ok: false, reason: `Need ${CURRENCY_SYMBOL}${cost} to unmortgage.` };
    return { ok: true };
  }

  private isTradableProperty(state: GameState, tileIndex: number): boolean {
    const tile = getTile(tileIndex);
    if (!isOwnableTile(tile)) return false;
    if (!tile.colorGroup) return true;
    return getGroupTiles(tile.colorGroup).every(
      (t) => (state.properties[t.index]?.level ?? 0) === 0,
    );
  }

  // =========================================================================
  // 1. Tile / Deed Card Modal
  // =========================================================================

  private renderTileModal(state: GameState, playerId: string, tileIndex: number): void {
    const tile = getTile(tileIndex);
    const prop = state.properties[tileIndex];
    const owner = prop?.ownerId ? (state.players.find((p) => p.id === prop.ownerId) ?? null) : null;
    const isMyTurn = state.turnOrder[state.currentTurnIndex] === playerId;
    const me = state.players.find((p) => p.id === playerId) ?? null;
    const key = `tile:${tileIndex}`;

    if (!isOwnableTile(tile)) {
      const specialInfo = this.getSpecialTileDescription(state, tile);
      this.setModalContent(
        key,
        'modal-card deed-card',
        `
            <button type="button" class="modal-close-btn" id="modal-close">✕</button>
            <div class="deed-header" style="background: #fef3c7;">
              <div class="deed-district">${escapeHtml(tile.type.toUpperCase())}</div>
              <h2 class="deed-title">${escapeHtml(tile.name)}</h2>
            </div>
            <p style="font-weight: 800; text-align: center; line-height: 1.45; margin: 10px 0 16px;">
              ${escapeHtml(specialInfo)}
            </p>
            <div class="deed-actions">
              <button type="button" class="btn btn-gold" id="modal-ok-btn">Got It!</button>
            </div>
      `,
        { backdropId: 'modal-backdrop' },
      );
      this.bindBackdropClose();
      this.root
        .querySelector('#modal-ok-btn')
        ?.addEventListener('click', () => this.dismissManualModal());
      return;
    }

    const headerBg = tile.colorGroup
      ? COLOR_GROUP_HEX[tile.colorGroup]
      : tile.type === 'hub'
        ? '#0ea5e9'
        : '#84cc16';
    const headerFg = isLightColor(headerBg) ? '#3b1f12' : '#ffffff';
    const districtLabel = tile.colorGroup
      ? COLOR_GROUP_NAMES[tile.colorGroup]
      : tile.type === 'hub'
        ? 'Delivery Hub'
        : 'Kitchen Utility';

    const level = prop?.level ?? 0;
    const hasMonopoly = Boolean(
      owner && tile.colorGroup && this.ownsFullGroup(state, owner.id, tile.colorGroup),
    );
    const startingCash = state.settings.startingCash;

    let rentTableHtml = '';
    if (tile.type === 'property' && tile.rent) {
      const rows = [
        {
          label: 'Base Rent',
          val: `${CURRENCY_SYMBOL}${balanceRent(startingCash, tile.rent[0])}`,
          active: level === 0 && !hasMonopoly,
        },
        {
          label: 'Full District (2×)',
          val: `${CURRENCY_SYMBOL}${balanceRent(startingCash, tile.rent[0] * 2)}`,
          active: level === 0 && hasMonopoly,
        },
        {
          label: '🥙 1 Pita Basta',
          val: `${CURRENCY_SYMBOL}${balanceRent(startingCash, tile.rent[1])}`,
          active: level === 1,
        },
        {
          label: '🥙🥙 2 Pita Bastas',
          val: `${CURRENCY_SYMBOL}${balanceRent(startingCash, tile.rent[2])}`,
          active: level === 2,
        },
        {
          label: '🥙🥙🥙 3 Pita Bastas',
          val: `${CURRENCY_SYMBOL}${balanceRent(startingCash, tile.rent[3])}`,
          active: level === 3,
        },
        {
          label: '🥙🥙🥙🥙 4 Pita Bastas',
          val: `${CURRENCY_SYMBOL}${balanceRent(startingCash, tile.rent[4])}`,
          active: level === 4,
        },
        {
          label: '👑 Shipudiya Palace',
          val: `${CURRENCY_SYMBOL}${balanceRent(startingCash, tile.rent[5])}`,
          active: level === 5,
        },
      ];
      rentTableHtml = `
        <table class="deed-rent-table">
          ${rows
            .map(
              (r) => `<tr class="${r.active && owner && !prop?.mortgaged ? 'is-current-rent' : ''}">
                <td>${r.label}</td>
                <td>${r.val}</td>
              </tr>`,
            )
            .join('')}
        </table>
      `;
    } else if (tile.type === 'hub') {
      const ownedHubs = owner
        ? Object.values(state.properties).filter(
            (p) => p.ownerId === owner.id && getTile(p.tileIndex).type === 'hub',
          ).length
        : 0;
      rentTableHtml = `
        <table class="deed-rent-table">
          ${[1, 2, 3, 4]
            .map(
              (n) => `<tr class="${ownedHubs === n && !prop?.mortgaged ? 'is-current-rent' : ''}">
                <td>🛵 ${n} Transit/Delivery Hub${n > 1 ? 's' : ''} Owned</td>
                <td>${CURRENCY_SYMBOL}${balanceRent(startingCash, 25 * 2 ** (n - 1))}</td>
              </tr>`,
            )
            .join('')}
        </table>
      `;
    } else if (tile.type === 'utility') {
      rentTableHtml = `
        <table class="deed-rent-table">
          <tr><td>⚡ 1 Kitchen Utility Owned</td><td>4 × Dice Roll</td></tr>
          <tr><td>⚡⚡ Both Utilities Owned</td><td>10 × Dice Roll</td></tr>
        </table>
      `;
    }

    const levelIcons =
      level === 5
        ? '👑 Shipudiya Palace'
        : level > 0
          ? `${'🥙'.repeat(level)} (${level} Pita Basta${level > 1 ? 's' : ''})`
          : 'No Pita Bastas yet';

    const ownerBanner = owner
      ? `<div style="display:flex;align-items:center;justify-content:space-between;padding:7px 10px;border-radius:12px;background:#fef3c7;border:2px solid var(--espresso);margin-bottom:10px;font-weight:800;font-size:0.86rem;">
          <span>Owner: ${escapeHtml(owner.name)}</span>
          <span>${prop?.mortgaged ? '🔒 MORTGAGED' : levelIcons}</span>
        </div>`
      : `<div style="text-align:center;padding:6px;border-radius:12px;background:#dcfce7;border:2px solid var(--espresso);margin-bottom:10px;font-weight:800;font-size:0.86rem;">
          ✨ Available For Purchase!
        </div>`;

    const actionButtons: string[] = [];

    if (
      isMyTurn &&
      state.phase === 'awaitingBuyDecision' &&
      state.pendingTileIndex === tileIndex &&
      me
    ) {
      const price = getEffectivePrice(state, me, tile.price ?? 0, true);
      actionButtons.push(`
        <button type="button" class="btn btn-primary" id="deed-buy" ${me.cash >= price ? '' : 'disabled'}>
          🛒 Buy (${CURRENCY_SYMBOL}${price})
        </button>
        <button type="button" class="btn btn-saffron" id="deed-auction">
          🔨 Auction
        </button>
      `);
    }

    if (owner?.id === playerId) {
      const buildCheck = this.canBuild(state, playerId, tile);
      const sellCheck = this.canSell(state, playerId, tile);
      const mortCheck = this.canMortgage(state, playerId, tile);
      const unmortCheck = this.canUnmortgage(state, playerId, tile);

      if (tile.type === 'property' && tile.houseCost) {
        actionButtons.push(`
          <button type="button" class="btn btn-primary btn-sm" id="deed-build" ${buildCheck.ok ? '' : `disabled title="${escapeHtml(buildCheck.reason ?? '')}"`}>
            🏗 Build (${CURRENCY_SYMBOL}${getEffectivePrice(state, owner, tile.houseCost)})
          </button>
        `);
        if (level > 0) {
          actionButtons.push(`
            <button type="button" class="btn btn-gold btn-sm" id="deed-sell" ${sellCheck.ok ? '' : `disabled title="${escapeHtml(sellCheck.reason ?? '')}"`}>
              💰 Sell Basta (+${CURRENCY_SYMBOL}${Math.floor(tile.houseCost / 2)})
            </button>
          `);
        }
      }
      if (!prop?.mortgaged) {
        actionButtons.push(`
          <button type="button" class="btn btn-paprika btn-sm" id="deed-mortgage" ${mortCheck.ok ? '' : `disabled title="${escapeHtml(mortCheck.reason ?? '')}"`}>
            🏦 Mortgage (+${CURRENCY_SYMBOL}${mortgagePrincipal(tile)})
          </button>
        `);
      } else {
        const unmortCost = getUnmortgageCost(state, owner, tile);
        actionButtons.push(`
          <button type="button" class="btn btn-teal btn-sm" id="deed-unmortgage" ${unmortCheck.ok ? '' : `disabled title="${escapeHtml(unmortCheck.reason ?? '')}"`}>
            🔓 Unmortgage (-${CURRENCY_SYMBOL}${unmortCost})
          </button>
        `);
      }
    }

    this.setModalContent(
      key,
      'modal-card deed-card',
      `
          <button type="button" class="modal-close-btn" id="modal-close">✕</button>
          <div class="deed-header" style="background: ${headerBg}; color: ${headerFg};">
            <div class="deed-district">${escapeHtml(districtLabel)}</div>
            <h2 class="deed-title">${escapeHtml(tile.name)}</h2>
          </div>

          ${ownerBanner}

          <div class="deed-price-row">
            <span>🏷 List price: ${CURRENCY_SYMBOL}${tile.price ?? 0}</span>
            ${tile.houseCost ? `<span>🏗️ Basta: ${CURRENCY_SYMBOL}${tile.houseCost}</span>` : ''}
            <span>🏦 Mortgage: ${CURRENCY_SYMBOL}${tile.mortgageValue ?? 0}</span>
          </div>

          ${rentTableHtml}
          <p style="font-size:0.78rem;">Standard rent. Boons, Heat and cards may modify it; high charges are reduced.</p>

          <div class="deed-actions">
            ${actionButtons.join('')}
          </div>
    `,
      { backdropId: 'modal-backdrop' },
    );

    this.bindBackdropClose();
    this.root.querySelector('#deed-buy')?.addEventListener('click', () => {
      this.manualModal = { kind: 'none' };
      this.callbacks.onBuyProperty();
    });
    this.root.querySelector('#deed-auction')?.addEventListener('click', () => {
      this.manualModal = { kind: 'none' };
      this.callbacks.onDeclineProperty();
    });
    this.root.querySelector('#deed-build')?.addEventListener('click', () => {
      this.callbacks.onBuildUpgrade(tileIndex);
    });
    this.root.querySelector('#deed-sell')?.addEventListener('click', () => {
      this.callbacks.onSellUpgrade(tileIndex);
    });
    this.root.querySelector('#deed-mortgage')?.addEventListener('click', () => {
      this.callbacks.onMortgage(tileIndex);
    });
    this.root.querySelector('#deed-unmortgage')?.addEventListener('click', () => {
      this.callbacks.onUnmortgage(tileIndex);
    });
  }

  private getSpecialTileDescription(state: GameState, tile: BoardTile): string {
    switch (tile.type) {
      case 'go':
        return state.settings.doubleGoBonus
          ? `Collect ${CURRENCY_SYMBOL}200 passing Tahana Merkazit (GO) — or ${CURRENCY_SYMBOL}400 if you land right on it!`
          : `Collect ${CURRENCY_SYMBOL}200 every time your chef passes or lands on Tahana Merkazit (GO)!`;
      case 'jail':
        return `Just visiting Misrad HaBriut — unless you failed an audit! Pay ${CURRENCY_SYMBOL}${JAIL_BAIL} bail, use a Clean Audit Pass, or roll doubles.`;
      case 'freeParking':
        return state.settings.freeParkingPot
          ? `Free Amba & Chips! Current Amba Pot waiting here: ${CURRENCY_SYMBOL}${state.freeParkingPot.toLocaleString()}.`
          : 'Take a breather, dip your chips in fresh Amba, and watch the grill!';
      case 'goToJail':
        return `Misrad HaBriut Inspector caught your grill! Go straight to Audit without collecting ${CURRENCY_SYMBOL}200 at Tahana Merkazit.`;
      case 'tax':
        return `Base kitchen fee: ${CURRENCY_SYMBOL}${tile.taxAmount ?? 0}${state.settings.freeParkingPot ? ' (paid taxes fund the capped Amba Pot)' : ''}.`;
      case 'chance':
        return 'Draw a spicy Amba Rush card when you land here!';
      case 'community':
        return "Draw a nostalgic Savta's Secret card when you land here!";
      default:
        return tile.subtitle ?? tile.name;
    }
  }

  // =========================================================================
  // 2. Live Multi-Player Auction Panel (with 200ms countdown bar ticker)
  // =========================================================================

  private renderAuctionModal(state: GameState, playerId: string): void {
    const auction = state.auction;
    if (!auction) return;
    const key = `auction:${state.turnNumber}:${auction.tileIndex}`;

    const renderKey = [
      auction.tileIndex,
      auction.highestBid,
      auction.highestBidderId ?? 'none',
      auction.passedPlayerIds.join(','),
      auction.endsAt,
    ].join('|');

    if (this.modalKey === key && this.lastAuctionRenderKey === renderKey) {
      this.updateAuctionTimerUI(auction.endsAt);
      this.ensureAuctionTicker();
      return;
    }
    this.lastAuctionRenderKey = renderKey;

    const tile = getTile(auction.tileIndex);
    const me = state.players.find((p) => p.id === playerId) ?? null;
    const highestBidder = auction.highestBidderId
      ? (state.players.find((p) => p.id === auction.highestBidderId) ?? null)
      : null;

    const hasPassed = auction.passedPlayerIds.includes(playerId);
    const isHighestBidder = auction.highestBidderId === playerId;
    const isBankrupt = Boolean(me?.bankrupt);
    const canAct = Boolean(me && !isBankrupt && !hasPassed && !isHighestBidder);

    const headerBg = tile.colorGroup
      ? COLOR_GROUP_HEX[tile.colorGroup]
      : tile.type === 'hub'
        ? '#0ea5e9'
        : '#84cc16';
    const headerFg = isLightColor(headerBg) ? '#3b1f12' : '#ffffff';

    const minNextBid = auction.highestBid + 1;
    const quickAmounts = [10, 50, 100].map((inc) => auction.highestBid + inc);

    const participantsHtml = state.players
      .filter((p) => !p.bankrupt)
      .map((p) => {
        const pieceDef = PIECE_CATALOG.find((x) => x.id === p.piece) ?? PIECE_CATALOG[0];
        const passed = auction.passedPlayerIds.includes(p.id);
        const leading = auction.highestBidderId === p.id;
        return `
          <span class="badge ${leading ? 'badge-host' : passed ? 'badge-bankrupt' : ''}">
            ${pieceDef.emoji} ${escapeHtml(p.name)} ${leading ? '👑' : passed ? 'Passed' : ''}
          </span>
        `;
      })
      .join('');

    this.setModalContent(
      key,
      'modal-card auction-card',
      `
          <div class="deed-header" style="background: ${headerBg}; color: ${headerFg}; padding: 12px 16px;">
            <div class="deed-district">🔨 LIVE KITCHEN AUCTION</div>
            <h2 class="deed-title">${escapeHtml(tile.name)} (List ${CURRENCY_SYMBOL}${tile.price ?? 0})</h2>
          </div>

          <div class="auction-time" style="display:flex;justify-content:space-between;align-items:center;font-weight:800;font-size:0.86rem;">
            <span>Time Remaining</span>
            <span id="auction-seconds-label">--s</span>
          </div>
          <div class="auction-timer-track">
            <div class="auction-timer-fill" id="auction-timer-fill" style="width: 100%;"></div>
          </div>

          <div class="auction-overview">
          <div class="auction-bid-box">
            <div>
              <div style="font-size:0.76rem;font-weight:800;text-transform:uppercase;color:var(--espresso-soft);">
                Current Highest Bid
              </div>
              <div style="font-family:var(--font-display);font-size:1.7rem;font-weight:900;color:var(--mint-dark);">
                ${CURRENCY_SYMBOL}${auction.highestBid.toLocaleString()}
              </div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:0.76rem;font-weight:800;text-transform:uppercase;color:var(--espresso-soft);">
                Leading Chef
              </div>
              <div style="font-weight:900;font-size:1rem;">
                ${highestBidder ? escapeHtml(highestBidder.name) : 'No bids yet'}
              </div>
            </div>
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:12px;">
            ${participantsHtml}
          </div>

          ${
            me
              ? `<div style="font-size:0.84rem;font-weight:800;margin-bottom:8px;text-align:center;">
                  Your Cash: ${CURRENCY_SYMBOL}${me.cash.toLocaleString()}
                  ${isHighestBidder ? ' · 👑 You hold the highest bid!' : hasPassed ? ' · ✋ You passed' : ''}
                </div>`
              : ''
          }
          </div>

          <div class="auction-controls">
          <div class="auction-quick-bids">
            ${quickAmounts
              .map((amt, idx) => {
                const inc = [10, 50, 100][idx];
                const disabled = !canAct || !me || me.cash < amt;
                return `<button type="button" class="btn btn-primary" data-quick-bid="${amt}" ${disabled ? 'disabled' : ''}>
                  +${CURRENCY_SYMBOL}${inc} (${CURRENCY_SYMBOL}${amt})
                </button>`;
              })
              .join('')}
          </div>

          <div class="auction-custom-row">
            <input
              type="number"
              id="auction-custom-input"
              class="cartoon-input"
              min="${minNextBid}"
              max="${me?.cash ?? 0}"
              value="${Math.min(me?.cash ?? minNextBid, Math.max(minNextBid, auction.highestBid + 25))}"
              ${canAct ? '' : 'disabled'}
            />
            <button type="button" class="btn btn-gold" id="auction-custom-btn" ${canAct ? '' : 'disabled'}>
              Bid
            </button>
          </div>

          <button
            type="button"
            class="btn btn-paprika"
            style="width:100%;"
            id="auction-pass-btn"
            ${canAct ? '' : 'disabled'}
          >
            ✋ PASS AUCTION
          </button>
          </div>
    `,
    );

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-quick-bid]')) {
      btn.addEventListener('click', () => {
        const amt = Number(btn.dataset.quickBid);
        if (Number.isFinite(amt)) this.callbacks.onPlaceBid(amt);
      });
    }

    const customInput = this.root.querySelector<HTMLInputElement>('#auction-custom-input');
    this.root.querySelector('#auction-custom-btn')?.addEventListener('click', () => {
      const val = Math.floor(Number(customInput?.value ?? 0));
      if (Number.isFinite(val) && val > auction.highestBid) {
        this.callbacks.onPlaceBid(val);
      }
    });

    this.root.querySelector('#auction-pass-btn')?.addEventListener('click', () => {
      this.callbacks.onPassAuction();
    });

    this.updateAuctionTimerUI(auction.endsAt);
    this.ensureAuctionTicker();
  }

  private ensureAuctionTicker(): void {
    if (this.auctionTickTimer !== null) return;
    this.auctionTickTimer = window.setInterval(() => {
      if (!this.state || this.state.phase !== 'auction' || !this.state.auction) {
        this.stopAuctionTicker();
        return;
      }
      this.updateAuctionTimerUI(this.state.auction.endsAt);
    }, 200);
  }

  private stopAuctionTicker(): void {
    if (this.auctionTickTimer !== null) {
      window.clearInterval(this.auctionTickTimer);
      this.auctionTickTimer = null;
    }
  }

  private updateAuctionTimerUI(endsAt: number): void {
    const remainingMs = Math.max(0, endsAt - Date.now());
    const pct = Math.min(100, Math.max(0, (remainingMs / AUCTION_DURATION_MS) * 100));
    const fill = this.root.querySelector<HTMLElement>('#auction-timer-fill');
    const label = this.root.querySelector<HTMLElement>('#auction-seconds-label');
    if (fill) fill.style.width = `${pct.toFixed(1)}%`;
    if (label) label.textContent = `${(remainingMs / 1000).toFixed(1)}s`;
  }

  // =========================================================================
  // 2.5 Hades-Style Shawarma God Boon Selection & Active Builds Inspector
  // =========================================================================

  private renderBoonSelectionModal(state: GameState, playerId: string): void {
    const pending = state.pendingBoon;
    if (!pending) return;

    const me = state.players.find((p) => p.id === playerId) ?? null;
    const ownedByEffect = new Map<string, BoonInstance>();
    for (const b of me?.boons ?? []) {
      ownedByEffect.set(b.effectId, b);
    }

    const heatRentBonusPct = HEAT_PERCENT_FORMAT.format(
      Math.max(0, state.heatLevel - 1) * HEAT_RENT_STEP,
    );
    const cardsHtml = pending.choices
      .map((boon) => {
        const god = BOON_GODS[boon.godId];
        const rarityMeta = RARITY_META[boon.rarity];
        const existing = ownedByEffect.get(boon.effectId);
        const upgradeBadge = existing
          ? `<span class="boon-upgrade-tag">⬆️ Upgrade (${RARITY_META[existing.rarity].label})</span>`
          : '';

        return `
          <button
            type="button"
            class="boon-card rarity-${boon.rarity}"
            data-boon-id="${escapeHtml(boon.id)}"
            style="--god-color: ${god.color};"
          >
            <div>
              <div class="boon-card-banner">
                <div class="boon-god-emoji">${god.emoji}</div>
                <div class="boon-god-meta">
                  <div class="boon-god-name">${escapeHtml(god.name)}</div>
                  <div class="boon-god-title">${escapeHtml(god.title)}</div>
                </div>
                <span
                  class="boon-rarity-pill"
                  style="color: ${rarityMeta.color}; background: ${rarityMeta.bg};"
                >
                  ${escapeHtml(rarityMeta.label)}
                </span>
              </div>

              <div class="boon-card-body">
                <div class="boon-card-name-row">
                  <h3 class="boon-card-name">${escapeHtml(boon.name)}</h3>
                  ${upgradeBadge}
                </div>
                <p class="boon-card-desc">${escapeHtml(boon.description)}</p>
                <p class="boon-card-quote">“${escapeHtml(god.quote)}”</p>
              </div>
            </div>

            <div class="boon-card-footer">
              <span class="boon-claim-cta">⚡ CLAIM BLESSING</span>
            </div>
          </button>
        `;
      })
      .join('');

    const key = `boon-selection:${state.turnNumber}:${pending.playerId}:${pending.reason}`;
    this.setModalContent(
      key,
      'modal-card modal-card-boons',
      `
          <div class="boon-modal-header">
            <div class="boon-modal-kicker">⚡ OLYMPUS OF THE SHUK • CHOOSE 1 OF 3 BOONS</div>
            <h2 class="boon-modal-title">CHOOSE YOUR SHAWARMA BLESSING</h2>
            <div class="boon-modal-meta">
              <span class="boon-reason-pill">✨ ${escapeHtml(pending.reason)}</span>
              <span
                class="boon-heat-badge"
                title="+${heatRentBonusPct} global rent from Hafla Heat"
              >
                🔥 Heat Lv.${state.heatLevel} (+${heatRentBonusPct} Rent)
              </span>
              ${
                state.activeMutator
                  ? `<span class="boon-reason-pill" style="border-color: ${state.activeMutator.color};">
                      ${state.activeMutator.emoji} ${escapeHtml(state.activeMutator.name)}
                    </span>`
                  : ''
              }
            </div>
          </div>

          <div class="boon-cards-grid">${cardsHtml}</div>

          <div class="boon-modal-footer">
            <span class="boon-footer-hint">
              Click any blessing card to forge your build!
            </span>
            <button
              type="button"
              class="btn btn-teal"
              id="btn-reroll-boons"
              ${pending.rerollsLeft > 0 ? '' : 'disabled'}
            >
              🎲 Reroll Boons (${pending.rerollsLeft} left)
            </button>
          </div>
    `,
    );

    for (const cardBtn of this.root.querySelectorAll<HTMLButtonElement>('[data-boon-id]')) {
      cardBtn.addEventListener('click', () => {
        const boonId = cardBtn.dataset.boonId;
        if (boonId) this.callbacks.onChooseBoon(boonId);
      });
    }

    this.root.querySelector('#btn-reroll-boons')?.addEventListener('click', () => {
      this.callbacks.onRerollBoons();
    });
  }

  private renderBoonsInspectorModal(
    state: GameState,
    playerId: string,
    requestedTargetId: string,
  ): void {
    const target =
      state.players.find((p) => p.id === requestedTargetId) ??
      state.players.find((p) => p.id === playerId) ??
      state.players[0];
    if (!target) return;

    const heatRentBonusPct = HEAT_PERCENT_FORMAT.format(
      Math.max(0, state.heatLevel - 1) * HEAT_RENT_STEP,
    );
    const playerTabsHtml = state.players
      .map((p) => {
        const piece = PIECE_CATALOG.find((x) => x.id === p.piece) ?? PIECE_CATALOG[0];
        return `
          <button
            type="button"
            class="pill-choice ${p.id === target.id ? 'is-active' : ''}"
            data-boon-tab="${escapeHtml(p.id)}"
          >
            ${piece.emoji} ${escapeHtml(p.name)} (${p.boons.length})
          </button>
        `;
      })
      .join('');

    const godCounts = new Map<BoonGodId, number>();
    for (const b of target.boons) {
      godCounts.set(b.godId, (godCounts.get(b.godId) ?? 0) + 1);
    }

    const synergiesHtml =
      godCounts.size > 0
        ? Array.from(godCounts.entries())
            .map(([godId, count]) => {
              const god = BOON_GODS[godId];
              return `<span class="badge" style="background: ${god.color}; color: ${isLightColor(god.color) ? '#3b1f12' : '#fff'};">
                ${god.emoji} ${escapeHtml(god.name)} ×${count}
              </span>`;
            })
            .join('')
        : '';

    const boonsListHtml =
      target.boons.length === 0
        ? `<div style="text-align:center;padding:24px;font-weight:800;color:var(--espresso-soft);">
            ${escapeHtml(target.name)} hasn't claimed any Shawarma God Boons yet!
          </div>`
        : `<div class="boons-list-grid">
            ${target.boons
              .map((boon) => {
                const god = BOON_GODS[boon.godId];
                const rarityMeta = RARITY_META[boon.rarity];
                return `
                  <div class="boon-owned-card" style="--god-color: ${god.color};">
                    <div class="boon-owned-head">
                      <span style="font-weight:900;font-size:0.82rem;color:var(--espresso-soft);">
                        ${god.emoji} ${escapeHtml(god.name)}
                      </span>
                      <span
                        class="badge"
                        style="color: ${rarityMeta.color}; background: ${rarityMeta.bg}; border-color: ${rarityMeta.color};"
                      >
                        ${escapeHtml(rarityMeta.label)}
                      </span>
                    </div>
                    <div style="font-family:var(--font-display);font-weight:900;font-size:1.05rem;">
                      ${escapeHtml(boon.name)}
                    </div>
                    <div style="font-size:0.84rem;font-weight:700;line-height:1.38;color:var(--espresso-soft);">
                      ${escapeHtml(boon.description)}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`;

    const mutatorBannerHtml = state.settings.roguelikeMode
      ? `<div class="boons-mutator-banner">
          <div>
            <div style="font-family:var(--font-display);font-weight:900;font-size:1rem;color:#fde047;">
              🔥 Hafla Heat Lv.${state.heatLevel} (+${heatRentBonusPct} Global Rent)
            </div>
            ${
              state.activeMutator
                ? `<div style="font-size:0.86rem;font-weight:700;margin-top:2px;">
                    ${state.activeMutator.emoji} <strong>${escapeHtml(state.activeMutator.name)}:</strong>
                    ${escapeHtml(state.activeMutator.description)}
                  </div>`
                : `<div style="font-size:0.84rem;opacity:0.85;">No active Hafla Mutator yet.</div>`
            }
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <span class="badge badge-dash">⚡ Dashes: ${target.rerollTokens}</span>
            <span class="badge">🏁 Laps: ${target.lapsCompleted}</span>
          </div>
        </div>`
      : '';

    this.setModalContent(
      'boons-inspector',
      'modal-card modal-card-wide boons-inspector-card',
      `
          <button type="button" class="modal-close-btn" id="modal-close">✕</button>
          <h2 style="font-family:var(--font-display);margin:0 0 6px;">
            ✨ Olympus Builds &amp; Hafla Heat
          </h2>
          ${mutatorBannerHtml}
          <div class="boons-player-tabs">${playerTabsHtml}</div>
          ${synergiesHtml ? `<div class="boons-synergy-row">${synergiesHtml}</div>` : ''}
          ${boonsListHtml}
    `,
      { backdropId: 'modal-backdrop' },
    );

    this.bindBackdropClose();
    for (const tabBtn of this.root.querySelectorAll<HTMLButtonElement>('[data-boon-tab]')) {
      tabBtn.addEventListener('click', () => {
        const pid = tabBtn.dataset.boonTab;
        if (pid) {
          this.manualModal = { kind: 'boons', targetPlayerId: pid };
          this.render();
        }
      });
    }
  }

  // =========================================================================
  // 3. Amba Rush / Savta's Secret Card Reveal Modal
  // =========================================================================

  private renderCardRevealModal(state: GameState): void {
    const activeCard = state.lastCard;
    if (!activeCard) return;
    const key = `card:${activeCard.drawnAt}`;
    if (this.modalKey === key) return;

    const drawer = state.players.find((p) => p.id === activeCard.playerId);
    const isChance = activeCard.card.deck === 'chance';

    const deckClass = isChance ? 'deck-chance' : 'deck-community';
    this.setModalContent(
      key,
      `modal-card card-reveal ${deckClass}`,
      `
          <div class="card-deck-banner" style="background: ${isChance ? '#f59e0b' : '#0ea5e9'}; color: #fff;">
            ${isChance ? '🥭 AMBA RUSH' : "👵 SAVTA'S SECRET"}
          </div>
          <div style="font-size: 0.85rem; font-weight: 800; color: var(--espresso-soft); margin-bottom: 8px;">
            Drawn by ${escapeHtml(drawer?.name ?? 'Chef')}
          </div>
          <h2 style="font-family: var(--font-display); margin: 0 0 10px; font-size: 1.45rem;">
            ${escapeHtml(activeCard.card.title)}
          </h2>
          <p style="font-weight: 800; font-size: 1.02rem; line-height: 1.45; margin: 0 0 18px;">
            ${escapeHtml(activeCard.card.description)}
          </p>
          <button type="button" class="btn btn-gold btn-lg" id="btn-dismiss-card">
            ✨ Got It!
          </button>
    `,
      { backdropId: 'card-backdrop', animate: this.lastFlippedCardAt !== activeCard.drawnAt },
    );
    this.lastFlippedCardAt = activeCard.drawnAt;

    const dismiss = () => {
      this.dismissedCardAt = activeCard.drawnAt;
      this.render();
    };
    this.root.querySelector('#btn-dismiss-card')?.addEventListener('click', dismiss);
    this.root.querySelector('#card-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) dismiss();
    });
  }

  // =========================================================================
  // 4. Trade Composer & Active Trade Offer Modal
  // =========================================================================

  private renderActiveTradeModal(state: GameState, playerId: string, trade: TradeOffer): void {
    const fromPlayer = state.players.find((p) => p.id === trade.fromPlayerId);
    const toPlayer = state.players.find((p) => p.id === trade.toPlayerId);
    const isRecipient = trade.toPlayerId === playerId;

    const renderPropChips = (indices: number[]) =>
      indices.length === 0
        ? '<div style="font-size:0.84rem;opacity:0.7;font-weight:700;">None</div>'
        : indices
            .map((idx) => {
              const t = getTile(idx);
              const color = t.colorGroup ? COLOR_GROUP_HEX[t.colorGroup] : '#0ea5e9';
              return `<span class="badge" style="background:${color};color:${isLightColor(color) ? '#3b1f12' : '#fff'};margin:2px;">
                ${escapeHtml(t.shortName)}
              </span>`;
            })
            .join('');

    this.setModalContent(
      `trade-offer:${trade.id}`,
      'modal-card modal-card-wide',
      `
          <h2 style="font-family:var(--font-display);margin:0 0 4px;text-align:center;">
            🤝 Kitchen Trade Proposal
          </h2>
          <p style="margin:0 0 12px;text-align:center;font-weight:800;color:var(--espresso-soft);">
            ${escapeHtml(fromPlayer?.name ?? 'Chef')} ⇄ ${escapeHtml(toPlayer?.name ?? 'Chef')}
          </p>

          <div class="trade-columns">
            <div class="trade-side">
              <div style="font-weight:900;margin-bottom:6px;">
                ${escapeHtml(fromPlayer?.name ?? 'Sender')} Offers:
              </div>
              <div style="font-weight:800;margin-bottom:6px;">💵 Cash: ${CURRENCY_SYMBOL}${trade.offeredCash}</div>
              <div style="font-weight:800;margin-bottom:6px;">🃏 Clean Audit Passes: ${trade.offeredJailCards}</div>
              <div>${renderPropChips(trade.offeredProperties)}</div>
            </div>
            <div class="trade-side">
              <div style="font-weight:900;margin-bottom:6px;">
                ${escapeHtml(toPlayer?.name ?? 'Recipient')} Gives:
              </div>
              <div style="font-weight:800;margin-bottom:6px;">💵 Cash: ${CURRENCY_SYMBOL}${trade.requestedCash}</div>
              <div style="font-weight:800;margin-bottom:6px;">🃏 Clean Audit Passes: ${trade.requestedJailCards}</div>
              <div>${renderPropChips(trade.requestedProperties)}</div>
            </div>
          </div>

          <div class="deed-actions" style="margin-top: 16px;">
            ${
              isRecipient
                ? `<button type="button" class="btn btn-primary btn-lg" id="trade-accept">✅ Accept Trade</button>
                   <button type="button" class="btn btn-paprika btn-lg" id="trade-decline">❌ Decline</button>`
                : `<button type="button" class="btn btn-paprika" id="trade-cancel">❌ Cancel Offer</button>`
            }
          </div>
    `,
      { cardStyle: 'max-width: 580px;' },
    );

    this.root.querySelector('#trade-accept')?.addEventListener('click', () => {
      this.callbacks.onRespondTrade(trade.id, true);
    });
    this.root.querySelector('#trade-decline')?.addEventListener('click', () => {
      this.callbacks.onRespondTrade(trade.id, false);
    });
    this.root.querySelector('#trade-cancel')?.addEventListener('click', () => {
      this.callbacks.onCancelTrade(trade.id);
    });
  }

  private renderTradeComposerModal(state: GameState, playerId: string): void {
    const me = state.players.find((p) => p.id === playerId);
    const others = state.players.filter((p) => p.id !== playerId && !p.bankrupt);

    if (!me || others.length === 0) {
      this.manualModal = { kind: 'none' };
      this.render();
      return;
    }

    if (!this.tradeDraft || !others.some((o) => o.id === this.tradeDraft?.toPlayerId)) {
      this.tradeDraft = {
        toPlayerId: others[0].id,
        offeredCash: 0,
        requestedCash: 0,
        offeredProperties: new Set(),
        requestedProperties: new Set(),
        offeredJailCards: 0,
        requestedJailCards: 0,
      };
    }

    const draft = this.tradeDraft;
    const partner = others.find((o) => o.id === draft.toPlayerId) ?? others[0];

    const renderPropList = (
      ownerId: string,
      selectedSet: Set<number>,
      side: 'offer' | 'request',
    ) => {
      const owned = Object.values(state.properties)
        .filter((p) => p.ownerId === ownerId)
        .sort((a, b) => a.tileIndex - b.tileIndex);

      if (owned.length === 0) {
        return '<div style="font-size:0.84rem;opacity:0.7;font-weight:700;padding:8px 0;">No properties owned.</div>';
      }

      return owned
        .map((p) => {
          const t = getTile(p.tileIndex);
          const tradable = this.isTradableProperty(state, p.tileIndex);
          const checked = selectedSet.has(p.tileIndex);
          const color = t.colorGroup ? COLOR_GROUP_HEX[t.colorGroup] : '#0ea5e9';
          return `
            <label class="trade-prop-item ${checked ? 'is-checked' : ''} ${tradable ? '' : 'is-locked'}">
              <input
                type="checkbox"
                data-trade-side="${side}"
                data-tile-index="${p.tileIndex}"
                ${checked ? 'checked' : ''}
                ${tradable ? '' : 'disabled'}
              />
              <span style="width:12px;height:12px;border-radius:4px;border:1.5px solid var(--espresso);background:${color};flex-shrink:0;"></span>
              <span style="flex:1;">${escapeHtml(t.shortName)}${p.mortgaged ? ' (M)' : ''}</span>
              <span style="font-size:0.76rem;opacity:0.8;">${CURRENCY_SYMBOL}${t.price ?? 0}</span>
            </label>
          `;
        })
        .join('');
    };

    this.setModalContent(
      'trade-composer',
      'modal-card modal-card-wide',
      `
          <button type="button" class="modal-close-btn" id="modal-close">✕</button>
          <h2 style="font-family:var(--font-display);margin:0 0 10px;">🤝 Propose Kitchen Trade</h2>

          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="field-label" style="margin:0;">Trade With:</span>
            ${others
              .map((o) => {
                const piece = PIECE_CATALOG.find((x) => x.id === o.piece) ?? PIECE_CATALOG[0];
                return `<button type="button" class="pill-choice ${o.id === partner.id ? 'is-active' : ''}" data-trade-partner="${escapeHtml(o.id)}">
                  ${piece.emoji} ${escapeHtml(o.name)} (${CURRENCY_SYMBOL}${o.cash})
                </button>`;
              })
              .join('')}
          </div>

          <div class="trade-columns">
            <div class="trade-side">
              <div style="font-weight:900;margin-bottom:8px;">You Give (${escapeHtml(me.name)})</div>
              <label class="field-label">Cash (${CURRENCY_SYMBOL}0 – ${CURRENCY_SYMBOL}${me.cash})</label>
              <input type="number" id="trade-offer-cash" class="cartoon-input" min="0" max="${me.cash}" value="${draft.offeredCash}" />
              ${
                me.getOutOfJailCards > 0
                  ? `<div style="margin-top:8px;">
                      <label class="field-label">Clean Audit Passes (max ${me.getOutOfJailCards})</label>
                      <input type="number" id="trade-offer-jail" class="cartoon-input" min="0" max="${me.getOutOfJailCards}" value="${draft.offeredJailCards}" />
                    </div>`
                  : ''
              }
              <div class="trade-prop-list">${renderPropList(me.id, draft.offeredProperties, 'offer')}</div>
            </div>

            <div class="trade-side">
              <div style="font-weight:900;margin-bottom:8px;">You Receive (${escapeHtml(partner.name)})</div>
              <label class="field-label">Cash (${CURRENCY_SYMBOL}0 – ${CURRENCY_SYMBOL}${partner.cash})</label>
              <input type="number" id="trade-req-cash" class="cartoon-input" min="0" max="${partner.cash}" value="${draft.requestedCash}" />
              ${
                partner.getOutOfJailCards > 0
                  ? `<div style="margin-top:8px;">
                      <label class="field-label">Clean Audit Passes (max ${partner.getOutOfJailCards})</label>
                      <input type="number" id="trade-req-jail" class="cartoon-input" min="0" max="${partner.getOutOfJailCards}" value="${draft.requestedJailCards}" />
                    </div>`
                  : ''
              }
              <div class="trade-prop-list">${renderPropList(partner.id, draft.requestedProperties, 'request')}</div>
            </div>
          </div>

          <div style="font-size:0.78rem;font-weight:700;color:var(--espresso-soft);margin-top:8px;">
            Note: Properties in districts with Pita Bastas built cannot be traded until Bastas are sold.
          </div>

          <div class="deed-actions" style="margin-top: 14px;">
            <button type="button" class="btn btn-primary btn-lg" id="btn-send-trade">
              📨 Send Trade Offer
            </button>
            <button type="button" class="btn btn-cream" id="btn-cancel-compose">Cancel</button>
          </div>
    `,
      { backdropId: 'modal-backdrop' },
    );

    this.bindBackdropClose();
    this.root.querySelector('#btn-cancel-compose')?.addEventListener('click', () => {
      this.dismissManualModal();
    });

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>('[data-trade-partner]')) {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.tradePartner;
        if (pid && this.tradeDraft) {
          this.tradeDraft.toPlayerId = pid;
          this.tradeDraft.requestedProperties.clear();
          this.tradeDraft.requestedCash = 0;
          this.tradeDraft.requestedJailCards = 0;
          this.renderTradeComposerModal(state, playerId);
        }
      });
    }

    this.root
      .querySelector<HTMLInputElement>('#trade-offer-cash')
      ?.addEventListener('input', (e) => {
        if (this.tradeDraft) {
          this.tradeDraft.offeredCash = Math.max(
            0,
            Math.min(me.cash, Math.floor(Number((e.target as HTMLInputElement).value) || 0)),
          );
        }
      });
    this.root.querySelector<HTMLInputElement>('#trade-req-cash')?.addEventListener('input', (e) => {
      if (this.tradeDraft) {
        this.tradeDraft.requestedCash = Math.max(
          0,
          Math.min(partner.cash, Math.floor(Number((e.target as HTMLInputElement).value) || 0)),
        );
      }
    });
    this.root
      .querySelector<HTMLInputElement>('#trade-offer-jail')
      ?.addEventListener('input', (e) => {
        if (this.tradeDraft) {
          this.tradeDraft.offeredJailCards = Math.max(
            0,
            Math.min(
              me.getOutOfJailCards,
              Math.floor(Number((e.target as HTMLInputElement).value) || 0),
            ),
          );
        }
      });
    this.root.querySelector<HTMLInputElement>('#trade-req-jail')?.addEventListener('input', (e) => {
      if (this.tradeDraft) {
        this.tradeDraft.requestedJailCards = Math.max(
          0,
          Math.min(
            partner.getOutOfJailCards,
            Math.floor(Number((e.target as HTMLInputElement).value) || 0),
          ),
        );
      }
    });

    for (const chk of this.root.querySelectorAll<HTMLInputElement>('[data-trade-side]')) {
      chk.addEventListener('change', () => {
        if (!this.tradeDraft) return;
        const side = chk.dataset.tradeSide;
        const idx = Number(chk.dataset.tileIndex);
        const set =
          side === 'offer'
            ? this.tradeDraft.offeredProperties
            : this.tradeDraft.requestedProperties;
        if (chk.checked) set.add(idx);
        else set.delete(idx);
        chk.closest('.trade-prop-item')?.classList.toggle('is-checked', chk.checked);
      });
    }

    this.root.querySelector('#btn-send-trade')?.addEventListener('click', () => {
      if (!this.tradeDraft) return;
      const offer: Omit<TradeOffer, 'id' | 'fromPlayerId' | 'createdAt'> = {
        toPlayerId: this.tradeDraft.toPlayerId,
        offeredCash: this.tradeDraft.offeredCash,
        requestedCash: this.tradeDraft.requestedCash,
        offeredProperties: Array.from(this.tradeDraft.offeredProperties),
        requestedProperties: Array.from(this.tradeDraft.requestedProperties),
        offeredJailCards: this.tradeDraft.offeredJailCards,
        requestedJailCards: this.tradeDraft.requestedJailCards,
      };
      this.manualModal = { kind: 'none' };
      this.tradeDraft = null;
      this.callbacks.onProposeTrade(offer);
      this.render();
    });
  }

  // =========================================================================
  // 5. Empire Portfolio Manager Modal
  // =========================================================================

  private renderPortfolioModal(state: GameState, playerId: string): void {
    const me = state.players.find((player) => player.id === playerId)!;
    const owned = Object.values(state.properties)
      .filter((p) => p.ownerId === playerId)
      .sort((a, b) => a.tileIndex - b.tileIndex);

    const cardsHtml =
      owned.length === 0
        ? `<div style="text-align:center;padding:24px;font-weight:800;color:var(--espresso-soft);">
            You don't own any Shawarma properties yet! Land on unowned tiles and buy them up.
          </div>`
        : `<div class="portfolio-grid">
            ${owned
              .map((prop) => {
                const tile = getTile(prop.tileIndex);
                const stripColor = tile.colorGroup
                  ? COLOR_GROUP_HEX[tile.colorGroup]
                  : tile.type === 'hub'
                    ? '#0ea5e9'
                    : '#84cc16';
                const buildCheck = this.canBuild(state, playerId, tile);
                const sellCheck = this.canSell(state, playerId, tile);
                const mortCheck = this.canMortgage(state, playerId, tile);
                const unmortCheck = this.canUnmortgage(state, playerId, tile);

                const levelText = prop.mortgaged
                  ? '🔒 Mortgaged'
                  : prop.level === 5
                    ? '👑 Shipudiya Palace'
                    : prop.level > 0
                      ? `${'🥙'.repeat(prop.level)} (${prop.level})`
                      : 'Base Lot';

                return `
                  <div class="portfolio-item">
                    <div>
                      <div class="portfolio-strip" style="background:${stripColor};"></div>
                      <div style="font-weight:900;font-size:0.94rem;margin-top:7px;">
                        ${escapeHtml(tile.name)}
                      </div>
                      <div style="font-size:0.78rem;font-weight:800;color:var(--espresso-soft);margin-top:2px;">
                        ${levelText} · Equity ${CURRENCY_SYMBOL}${propertyEquity(tile, prop)}
                      </div>
                    </div>
                    <div style="display:flex;flex-wrap:wrap;gap:5px;">
                      <button type="button" class="btn btn-cream btn-sm" data-port-inspect="${tile.index}">🔍</button>
                      ${
                        tile.type === 'property' && tile.houseCost
                          ? `<button type="button" class="btn btn-primary btn-sm" data-port-build="${tile.index}" ${buildCheck.ok ? '' : 'disabled'}>${CURRENCY_SYMBOL}${getEffectivePrice(state, me, tile.houseCost)} 🏗</button>
                             ${prop.level > 0 ? `<button type="button" class="btn btn-gold btn-sm" data-port-sell="${tile.index}" ${sellCheck.ok ? '' : 'disabled'}>Sell</button>` : ''}`
                          : ''
                      }
                      ${
                        !prop.mortgaged
                          ? `<button type="button" class="btn btn-paprika btn-sm" data-port-mort="${tile.index}" ${mortCheck.ok ? '' : 'disabled'}>Mort +${CURRENCY_SYMBOL}${mortgagePrincipal(tile)}</button>`
                          : `<button type="button" class="btn btn-teal btn-sm" data-port-unmort="${tile.index}" ${unmortCheck.ok ? '' : 'disabled'}>Unmort −${CURRENCY_SYMBOL}${getUnmortgageCost(state, me, tile)}</button>`
                      }
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`;

    this.setModalContent(
      'portfolio',
      'modal-card modal-card-wide',
      `
          <button type="button" class="modal-close-btn" id="modal-close">✕</button>
          <h2 style="font-family:var(--font-display);margin:0 0 4px;">🏪 Your Shawarma Empire (${owned.length})</h2>
          <p style="margin:0;font-size:0.86rem;font-weight:800;color:var(--espresso-soft);">
            Own every tile in a color district to double base rent and build Pita Bastas up to a Shipudiya Palace!
          </p>
          ${cardsHtml}
    `,
      { backdropId: 'modal-backdrop' },
    );

    this.bindBackdropClose();
    const portfolioActions: Array<[string, keyof DOMStringMap, (idx: number) => void]> = [
      ['[data-port-inspect]', 'portInspect', (idx) => this.openTileInspector(idx)],
      ['[data-port-build]', 'portBuild', (idx) => this.callbacks.onBuildUpgrade(idx)],
      ['[data-port-sell]', 'portSell', (idx) => this.callbacks.onSellUpgrade(idx)],
      ['[data-port-mort]', 'portMort', (idx) => this.callbacks.onMortgage(idx)],
      ['[data-port-unmort]', 'portUnmort', (idx) => this.callbacks.onUnmortgage(idx)],
    ];
    for (const [selector, dataKey, handler] of portfolioActions) {
      for (const btn of this.root.querySelectorAll<HTMLButtonElement>(selector)) {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset[dataKey]);
          if (Number.isFinite(idx)) handler(idx);
        });
      }
    }
  }

  // =========================================================================
  // 6. Victory Celebration Overlay
  // =========================================================================

  private renderVictoryModal(state: GameState): void {
    const rows: string[] = [];
    const winners: string[] = [];
    const renderRow = (player: PlayerState, rank: number | null, netWorth: number | null) => {
      const piece = PIECE_CATALOG.find((x) => x.id === player.piece) ?? PIECE_CATALOG[0];
      return `
        <div class="victory-row ${rank === 1 ? 'is-winner' : ''}">
          <div style="display:flex;align-items:center;gap:8px;">
            <span>${rank === null ? '—' : `#${rank}`}</span>
            <span>${piece.emoji}</span>
            <span>${escapeHtml(player.name)}</span>
          </div>
          <span>${netWorth === null ? 'Bankrupt' : `${CURRENCY_SYMBOL}${netWorth.toLocaleString()}`}</span>
        </div>
      `;
    };
    let rank = 0;
    let previousNetWorth: number | null = null;
    for (const [index, { playerId, netWorth }] of (state.finalStandings ?? []).entries()) {
      if (netWorth !== previousNetWorth) rank = index + 1;
      previousNetWorth = netWorth;
      const player = state.players.find((p) => p.id === playerId);
      if (!player) continue;
      if (rank === 1) winners.push(escapeHtml(player.name));
      rows.push(renderRow(player, rank, netWorth));
    }
    for (const player of state.players) {
      if (player.bankrupt) rows.push(renderRow(player, null, null));
    }
    const title = winners.length > 1 ? 'SHAWARMA WARS CO-CHAMPIONS!' : 'SHAWARMA WARS CHAMPION!';
    const winnerSummary =
      winners.length === 1
        ? `${winners[0]} conquers Israel's Shawarma Empire!`
        : `${winners.join(' &amp; ')} share the Shawarmoly title!`;

    this.setModalContent(
      'victory',
      'modal-card',
      `
          <div class="victory-crown">👑</div>
          <h2 style="font-family:var(--font-display);font-size:1.75rem;margin:6px 0 4px;">
            ${winners.length ? title : 'GAME COMPLETE!'}
          </h2>
          ${winners.length ? `<p style="margin:0 0 8px;font-weight:900;font-size:1.08rem;color:var(--saffron-dark);">${winnerSummary}</p>` : ''}
          ${state.finishReason ? `<p style="margin:0;font-weight:800;">${FINISH_SUMMARIES[state.finishReason]}</p>` : ''}
          <div class="victory-board">${rows.join('')}</div>

          <button type="button" class="btn btn-primary btn-lg" id="btn-victory-lobby" style="width: 100%;">
            🏠 Back to Kitchen Lobby
          </button>
    `,
      { cardStyle: 'text-align: center; max-width: 500px;' },
    );

    this.root.querySelector('#btn-victory-lobby')?.addEventListener('click', () => {
      this.callbacks.onBackToLobby();
    });
  }

  // =========================================================================
  // 7. Quick Rules & Controls Help Modal
  // =========================================================================

  private renderHelpModal(): void {
    if (this.modalKey === 'help') return;
    this.setModalContent(
      'help',
      'modal-card',
      `
          <button type="button" class="modal-close-btn" id="modal-close">✕</button>
          <h2 style="font-family:var(--font-display);margin:0 0 10px;">📖 Shawarmoly: Israel 90s Chef Guide</h2>
          <div style="display:flex;flex-direction:column;gap:9px;font-size:0.9rem;font-weight:700;line-height:1.4;">
            <div>🥙 <strong>Goal:</strong> Buy iconic Israeli Shawarma spots, build Pita Bastas (1–4) and Shipudiya Palaces (5), and collect ${CURRENCY_SYMBOL}200 passing Tahana Merkazit (GO).</div>
            <div>🏆 <strong>Winning:</strong> The last chef standing wins immediately. Otherwise, the match ends after ${MAX_GAME_ROUNDS} rounds or ${MATCH_DURATION_MS / 60_000} minutes, whichever comes first. Highest net worth wins: cash + property values + half the cost of upgrades − mortgage principal − unpaid debt. Exact ties share victory.</div>
            <div>🥭 <strong>Amba Rush &amp; Savta's Secret:</strong> Land on special spaces for 90s Israel nostalgia twists, windfalls, or surprise kitchen fees.</div>
            <div>🔨 <strong>Auctions:</strong> Decline to buy any unowned tile and it goes straight to a live multiplayer auction!</div>
            <div>🎲 <strong>Doubles &amp; Misrad HaBriut:</strong> Roll doubles for a bonus roll—but 3 doubles in a row sends you straight to Misrad HaBriut (Audit)!</div>
            <div>🤝 <strong>Trading &amp; Mortgaging:</strong> Trade tiles, ${CURRENCY_SYMBOL} cash, and Clean Audit Passes anytime, or mortgage unimproved tiles if cash runs low.</div>
            <div>🍟 <strong>Free Amba &amp; Chips Pot:</strong> When enabled, paid kitchen taxes fill the Amba Pot up to ${CURRENCY_SYMBOL}${FREE_PARKING_POT_CAP}. Land on Free Amba &amp; Chips to scoop it.</div>
            <div>⚔ <strong>Showdowns:</strong> A passing or landing encounter can pause the board for a duel. The loser pays up to the shown stake, limited by cash on hand. No cash is exchanged on a tie.</div>
            <div>⚡ <strong>Hades Roguelike Mode:</strong> Claim Shawarma God Boons at start &amp; every lap, spend <strong>Fated Dashes</strong> to reroll dice, and adapt to escalating <strong>Hafla Heat</strong> mutators!</div>
            <div style="padding:10px;border-radius:14px;background:var(--toum);border:2px solid var(--espresso);">
              <strong>Controls:</strong><br/>
              • Drag to orbit · Right-drag to pan · Scroll to zoom<br/>
              • Click any 3D board tile to inspect/upgrade<br/>
              • <code>Space</code> = Roll Dice · <code>C</code> = Cycle Camera
              <div class="help-touch-controls">
                <strong>Touch controls:</strong><br/>
                • Tap a board tile to inspect it<br/>
                • Drag with one finger to orbit, drag with two to pan, or pinch to zoom<br/>
                • Use the board’s + / − buttons to zoom and Center to reset the view
              </div>
            </div>
          </div>
          <div class="deed-actions" style="margin-top:14px;">
            <button type="button" class="btn btn-gold" id="help-ok">Back to Kitchen</button>
          </div>
    `,
      { backdropId: 'modal-backdrop' },
    );
    this.bindBackdropClose();
    this.root.querySelector('#help-ok')?.addEventListener('click', () => this.dismissManualModal());
  }

  private bindBackdropClose(): void {
    this.root.querySelector('#modal-close')?.addEventListener('click', () => {
      this.dismissManualModal();
    });
    const backdrop = this.root.querySelector<HTMLElement>('#modal-backdrop');
    if (backdrop) {
      backdrop.onclick = (e) => {
        if (e.target === e.currentTarget) this.dismissManualModal();
      };
    }
  }
}
