import {
  BOARD_TILES,
  CHANCE_CARDS,
  COMMUNITY_CARDS,
  getGroupTiles,
  getTile,
  isOwnableTile,
} from '../shared/boardData.js';
import {
  BOON_GODS,
  RARITY_ORDER,
  generateBoonChoices,
  getBoonValue,
  hasBoon,
  pickHaflaMutator,
} from '../shared/boons.js';
import {
  AUCTION_DURATION_MS,
  AUCTION_EXTEND_MS,
  BOARD_SIZE,
  BOON_REROLLS_PER_OFFER,
  DEFAULT_STARTING_CASH,
  FREE_PARKING_POT_CAP,
  HAFLA_VALUES,
  HEAT_RENT_STEP,
  JAIL_BAIL,
  JAIL_TILE_INDEX,
  MATCH_DURATION_MS,
  MAX_GAME_ROUNDS,
  MAX_JAIL_TURNS,
  MAX_PASSIVE_INCOME,
  MAX_PLAYERS,
  MAX_REROLL_TOKENS,
  MINIGAME_BASE_STAKE,
  MINIGAME_HEAT_STAKE_STEP,
  MINIGAME_MAX_STAKE,
  MINIGAME_SERVER_GRACE_MS,
  MINIGAME_START_BUFFER_MS,
  MIN_PLAYERS,
  PASS_GO_BONUS,
  PIECE_CATALOG,
  STARTING_REROLL_TOKENS,
} from '../shared/constants.js';
import {
  balanceRent,
  getEffectivePrice,
  getUnmortgageCost,
  mortgagePrincipal,
  propertyEquity,
} from '../shared/economy.js';
import {
  clampMinigameScore,
  generateBotMinigameScore,
  getMinigameDefinition,
  pickRandomMinigame,
} from '../shared/minigames.js';
import type {
  ClientMessage,
  ColorGroup,
  GameCard,
  GameEvent,
  GameSettings,
  GameState,
  LogEntry,
  MinigameResult,
  MinigameState,
  PendingBoonChoice,
  PieceId,
  PlayerState,
  PropertyState,
  TradeOffer,
} from '../shared/types.js';

export interface EngineResult {
  state: GameState;
  events: GameEvent[];
  error?: string;
}

const MAX_LOGS = 500;

function cloneState(state: GameState): GameState {
  return structuredClone(state);
}

function errorResult(state: GameState, error: string): EngineResult {
  return { state, events: [], error };
}

function pushLog(state: GameState, text: string, tone: LogEntry['tone'] = 'info'): void {
  state.logs.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(),
    text,
    tone,
  });
  if (state.logs.length > MAX_LOGS) {
    state.logs.splice(0, state.logs.length - MAX_LOGS);
  }
}

function findPlayer(state: GameState, playerId: string): PlayerState | undefined {
  return state.players.find((p) => p.id === playerId);
}

export function createInitialGameState(
  roomCode: string,
  hostId: string,
  settings?: Partial<GameSettings>,
): GameState {
  const properties: Record<number, PropertyState> = {};
  for (const tile of BOARD_TILES) {
    if (isOwnableTile(tile)) {
      properties[tile.index] = {
        tileIndex: tile.index,
        ownerId: null,
        level: 0,
        mortgaged: false,
      };
    }
  }

  return {
    roomCode,
    status: 'lobby',
    hostId,
    settings: {
      startingCash: settings?.startingCash ?? DEFAULT_STARTING_CASH,
      freeParkingPot: settings?.freeParkingPot ?? true,
      doubleGoBonus: settings?.doubleGoBonus ?? false,
      roguelikeMode: settings?.roguelikeMode ?? true,
      minigamesEnabled: settings?.minigamesEnabled ?? true,
    },
    players: [],
    turnOrder: [],
    currentTurnIndex: 0,
    turnNumber: 0,
    roundNumber: 0,
    matchEndsAt: null,
    phase: 'preRoll',
    properties,
    lastDice: null,
    pendingTileIndex: null,
    auction: null,
    activeTrade: null,
    lastCard: null,
    debt: null,
    freeParkingPot: 0,
    winnerId: null,
    finishReason: null,
    finalStandings: null,
    logs: [],
    heatLevel: 1,
    activeMutator: null,
    pendingBoon: null,
    minigame: null,
    lastMinigameResult: null,
  };
}

export function createPlayer(
  id: string,
  name: string,
  piece: PieceId,
  isBot: boolean,
): PlayerState {
  const catalogEntry = PIECE_CATALOG.find((p) => p.id === piece);
  return {
    id,
    name,
    piece,
    color: catalogEntry?.color ?? '#ef4444',
    isBot,
    connected: true,
    ready: isBot,
    cash: DEFAULT_STARTING_CASH,
    position: 0,
    inJail: false,
    jailTurns: 0,
    getOutOfJailCards: 0,
    bankrupt: false,
    doublesCount: 0,
    boons: [],
    rerollTokens: STARTING_REROLL_TOKENS,
    lapsCompleted: 0,
  };
}

export function seatHumanPlayer(state: GameState, id: string, name: string, piece: PieceId): void {
  const player = createPlayer(id, name, piece, false);
  player.cash = state.settings.startingCash;
  state.players.push(player);

  if (state.status === 'playing') {
    player.rerollTokens = state.settings.roguelikeMode ? STARTING_REROLL_TOKENS : 0;
    state.turnOrder.push(id);
    // Keep the same bidders and deadline for an auction already in progress.
    state.auction?.passedPlayerIds.push(id);
    pushLog(
      state,
      `${player.name} received ₪${player.cash} from the bank as a late-join allowance.`,
      'money',
    );
  }
}

export function getCurrentPlayer(state: GameState): PlayerState | undefined {
  if (state.turnOrder.length === 0) return undefined;
  const currentId = state.turnOrder[state.currentTurnIndex];
  return currentId ? state.players.find((p) => p.id === currentId) : undefined;
}

export function getPlayerNetWorth(state: GameState, playerId: string): number {
  const player = findPlayer(state, playerId);
  if (!player || player.bankrupt) return 0;

  let total = player.cash - (state.debt?.playerId === playerId ? state.debt.amountOwed : 0);
  for (const prop of Object.values(state.properties)) {
    if (prop.ownerId !== playerId) continue;
    total += propertyEquity(getTile(prop.tileIndex), prop);
  }
  return total;
}

export function ownsFullGroup(state: GameState, playerId: string, group: ColorGroup): boolean {
  const groupTiles = getGroupTiles(group);
  return groupTiles.every((t) => state.properties[t.index]?.ownerId === playerId);
}

export function canBuildUpgrade(
  state: GameState,
  playerId: string,
  tileIndex: number,
): { ok: boolean; reason?: string } {
  if (state.status !== 'playing') {
    return { ok: false, reason: 'Game is not in progress' };
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return { ok: false, reason: 'Only the active player can build upgrades' };
  }
  if (state.phase !== 'preRoll' && state.phase !== 'postRoll') {
    return { ok: false, reason: 'Cannot build during this phase' };
  }
  const player = findPlayer(state, playerId);
  if (!player || player.bankrupt) {
    return { ok: false, reason: 'Player is not active' };
  }
  const tile = getTile(tileIndex);
  if (tile.type !== 'property' || !tile.colorGroup || !tile.houseCost) {
    return { ok: false, reason: 'Tile cannot be upgraded' };
  }
  const prop = state.properties[tileIndex];
  if (!prop || prop.ownerId !== playerId) {
    return { ok: false, reason: 'You do not own this property' };
  }
  if (!ownsFullGroup(state, playerId, tile.colorGroup)) {
    return { ok: false, reason: 'Must own the entire district to build' };
  }
  const groupTiles = getGroupTiles(tile.colorGroup);
  if (groupTiles.some((t) => state.properties[t.index]?.mortgaged)) {
    return { ok: false, reason: 'Cannot build while a property in this district is mortgaged' };
  }
  if (prop.level >= 5) {
    return { ok: false, reason: 'Already upgraded to a Shipudiya Palace' };
  }
  const minLevel = Math.min(...groupTiles.map((t) => state.properties[t.index]?.level ?? 0));
  if (prop.level > minLevel) {
    return { ok: false, reason: 'Must build evenly across the district' };
  }
  const buildCost = getEffectivePrice(state, player, tile.houseCost, false);
  if (player.cash < buildCost) {
    return { ok: false, reason: `Need ₪${buildCost} to upgrade` };
  }
  return { ok: true };
}

export function canSellUpgrade(
  state: GameState,
  playerId: string,
  tileIndex: number,
): { ok: boolean; reason?: string } {
  if (state.status !== 'playing') {
    return { ok: false, reason: 'Game is not in progress' };
  }
  const current = getCurrentPlayer(state);
  const inDebt = state.phase === 'debt' && state.debt?.playerId === playerId;
  const onOwnTurn =
    current?.id === playerId && (state.phase === 'preRoll' || state.phase === 'postRoll');
  if (!inDebt && !onOwnTurn) {
    return { ok: false, reason: 'Can only sell upgrades on your turn or while settling debt' };
  }
  const player = findPlayer(state, playerId);
  if (!player || player.bankrupt) {
    return { ok: false, reason: 'Player is not active' };
  }
  const tile = getTile(tileIndex);
  if (tile.type !== 'property' || !tile.colorGroup || !tile.houseCost) {
    return { ok: false, reason: 'Tile has no upgrades' };
  }
  const prop = state.properties[tileIndex];
  if (!prop || prop.ownerId !== playerId) {
    return { ok: false, reason: 'You do not own this property' };
  }
  if (prop.level <= 0) {
    return { ok: false, reason: 'No upgrades to sell on this property' };
  }
  const groupTiles = getGroupTiles(tile.colorGroup);
  const maxLevel = Math.max(...groupTiles.map((t) => state.properties[t.index]?.level ?? 0));
  if (prop.level < maxLevel) {
    return { ok: false, reason: 'Must sell evenly across the district' };
  }
  return { ok: true };
}

export function canMortgage(
  state: GameState,
  playerId: string,
  tileIndex: number,
): { ok: boolean; reason?: string } {
  if (state.status !== 'playing') {
    return { ok: false, reason: 'Game is not in progress' };
  }
  const current = getCurrentPlayer(state);
  const inDebt = state.phase === 'debt' && state.debt?.playerId === playerId;
  const onOwnTurn =
    current?.id === playerId && (state.phase === 'preRoll' || state.phase === 'postRoll');
  if (!inDebt && !onOwnTurn) {
    return { ok: false, reason: 'Can only mortgage on your turn or while settling debt' };
  }
  const player = findPlayer(state, playerId);
  if (!player || player.bankrupt) {
    return { ok: false, reason: 'Player is not active' };
  }
  const tile = getTile(tileIndex);
  const prop = state.properties[tileIndex];
  if (!prop || prop.ownerId !== playerId) {
    return { ok: false, reason: 'You do not own this property' };
  }
  if (prop.mortgaged) {
    return { ok: false, reason: 'Property is already mortgaged' };
  }
  if (tile.type === 'property' && tile.colorGroup) {
    const groupTiles = getGroupTiles(tile.colorGroup);
    if (groupTiles.some((t) => (state.properties[t.index]?.level ?? 0) > 0)) {
      return { ok: false, reason: 'Sell all upgrades in this district before mortgaging' };
    }
  }
  return { ok: true };
}

export function canUnmortgage(
  state: GameState,
  playerId: string,
  tileIndex: number,
): { ok: boolean; reason?: string } {
  if (state.status !== 'playing') {
    return { ok: false, reason: 'Game is not in progress' };
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return { ok: false, reason: 'Only the active player can unmortgage' };
  }
  if (state.phase !== 'preRoll' && state.phase !== 'postRoll') {
    return { ok: false, reason: 'Cannot unmortgage during this phase' };
  }
  const player = findPlayer(state, playerId);
  if (!player || player.bankrupt) {
    return { ok: false, reason: 'Player is not active' };
  }
  const tile = getTile(tileIndex);
  const prop = state.properties[tileIndex];
  if (!prop || prop.ownerId !== playerId) {
    return { ok: false, reason: 'You do not own this property' };
  }
  if (!prop.mortgaged) {
    return { ok: false, reason: 'Property is not mortgaged' };
  }
  const cost = getUnmortgageCost(state, player, tile);
  if (player.cash < cost) {
    return { ok: false, reason: `Need ₪${cost} to unmortgage` };
  }
  return { ok: true };
}

function calculateNominalRent(
  state: GameState,
  tileIndex: number,
  diceTotal: number,
  rentMultiplier?: number,
): number {
  const prop = state.properties[tileIndex];
  if (!prop || !prop.ownerId || prop.mortgaged) return 0;

  const tile = getTile(tileIndex);
  let base = 0;

  if (tile.type === 'property') {
    const rentTable = tile.rent!;
    base =
      prop.level === 0 && tile.colorGroup && ownsFullGroup(state, prop.ownerId, tile.colorGroup)
        ? rentTable[0] * 2
        : rentTable[prop.level];
    base *= rentMultiplier ?? 1;
  } else if (tile.type === 'hub') {
    const ownedHubs = BOARD_TILES.filter(
      (t) => t.type === 'hub' && state.properties[t.index]?.ownerId === prop.ownerId,
    ).length;
    base = 25 * 2 ** (ownedHubs - 1) * (rentMultiplier ?? 1);
  } else {
    const ownedUtilities = BOARD_TILES.filter(
      (t) => t.type === 'utility' && state.properties[t.index]?.ownerId === prop.ownerId,
    ).length;
    const mult = rentMultiplier ?? (ownedUtilities >= 2 ? 10 : 4);
    base = mult * diceTotal;
  }

  if (!state.settings.roguelikeMode) {
    return base;
  }

  let rent = base * (1 + Math.max(0, state.heatLevel - 1) * HEAT_RENT_STEP);
  if (state.activeMutator?.id === 'rushHour') {
    rent *= 1 + HAFLA_VALUES.rushHour / 100;
  }
  if (state.activeMutator?.id === 'sherutStrike' && tile.type === 'hub') {
    rent *= 1 + HAFLA_VALUES.sherutStrike / 100;
  }

  const owner = findPlayer(state, prop.ownerId);
  if (owner) {
    const rentBoost = getBoonValue(owner.boons, 'rentBoost');
    if (rentBoost > 0) {
      rent *= 1 + rentBoost / 100;
    }
    if (prop.level > 0) {
      const upgradedBoost = getBoonValue(owner.boons, 'upgradedBoost');
      if (upgradedBoost > 0) {
        rent *= 1 + upgradedBoost / 100;
      }
    }
    if (tile.type === 'hub' || tile.type === 'utility') {
      const hubMaster = getBoonValue(owner.boons, 'hubMaster');
      if (hubMaster > 0) {
        rent *= 1 + hubMaster / 100;
      }
    }
    const surcharge = getBoonValue(owner.boons, 'pitaSurcharge');
    if (surcharge > 0) {
      rent += surcharge;
    }
  }

  return rent;
}

export function calculateRent(
  state: GameState,
  tileIndex: number,
  diceTotal: number,
  rentMultiplier?: number,
): number {
  return balanceRent(
    state.settings.startingCash,
    calculateNominalRent(state, tileIndex, diceTotal, rentMultiplier),
  );
}

function shuffle<T>(items: T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function finishMatch(
  state: GameState,
  reason: NonNullable<GameState['finishReason']>,
  events: GameEvent[],
): void {
  const standings = state.players
    .filter((player) => !player.bankrupt)
    .map((player) => ({ playerId: player.id, netWorth: getPlayerNetWorth(state, player.id) }))
    .sort((a, b) => b.netWorth - a.netWorth);
  const leaders = standings.filter((entry) => entry.netWorth === standings[0]?.netWorth);
  const names = leaders.map(({ playerId }) => findPlayer(state, playerId)!.name).join(' & ');

  state.status = 'finished';
  state.winnerId = leaders.length === 1 ? leaders[0]!.playerId : null;
  state.finishReason = reason;
  state.finalStandings = standings;
  state.phase = 'postRoll';
  state.pendingTileIndex = null;
  state.auction = null;
  state.activeTrade = null;
  state.debt = null;
  state.pendingBoon = null;
  state.minigame = null;

  const message = state.winnerId
    ? `${names} wins SHAWARMOLY!`
    : `${names} share the SHAWARMOLY title!`;
  events.push({ type: 'gameWon', playerId: state.winnerId ?? undefined, message });
  pushLog(state, message, 'win');
}

export function resolveExpiredMatch(state: GameState, now = Date.now()): EngineResult | null {
  if (state.status !== 'playing' || state.matchEndsAt === null || now < state.matchEndsAt)
    return null;
  const next = cloneState(state);
  const events: GameEvent[] = [];
  finishMatch(next, 'deadline', events);
  return { state: next, events };
}

function advanceToNextPlayer(state: GameState, events: GameEvent[], rng?: () => number): void {
  const total = state.turnOrder.length;
  let nextIdx = state.currentTurnIndex;
  for (let offset = 1; offset <= total; offset++) {
    const idx = (state.currentTurnIndex + offset) % total;
    const candidate = findPlayer(state, state.turnOrder[idx]!);
    if (candidate && !candidate.bankrupt) {
      nextIdx = idx;
      break;
    }
  }
  const roundComplete = nextIdx <= state.currentTurnIndex;
  if (roundComplete) {
    if (state.roundNumber >= MAX_GAME_ROUNDS) {
      finishMatch(state, 'roundLimit', events);
      return;
    }
    state.roundNumber += 1;
  }

  state.currentTurnIndex = nextIdx;
  state.turnNumber += 1;
  state.phase = 'preRoll';
  const player = getCurrentPlayer(state)!;
  pushLog(state, `Turn ${state.turnNumber}: ${player.name}'s turn.`, 'info');

  if (!state.settings.roguelikeMode) return;
  if (roundComplete) {
    state.heatLevel += 1;
    state.activeMutator = pickHaflaMutator(state.heatLevel, rng);
    const message = `🔥 Hafla Heat Level ${state.heatLevel}! Mutator: ${state.activeMutator.emoji} ${state.activeMutator.name} — ${state.activeMutator.description}`;
    events.push({ type: 'haflaHeatUp', amount: state.heatLevel, message });
    pushLog(state, message, 'card');
  }

  const passivePerProp = getBoonValue(player.boons, 'passiveIncome');
  if (passivePerProp > 0) {
    const ownedCount = Object.values(state.properties).filter(
      (prop) => prop.ownerId === player.id && !prop.mortgaged,
    ).length;
    const payout = Math.min(MAX_PASSIVE_INCOME, ownedCount * passivePerProp);
    if (payout > 0) {
      player.cash += payout;
      const message = `${player.name} received ₪${payout} from the bank in Royal Spit Royalties.`;
      events.push({ type: 'toast', playerId: player.id, amount: payout, message });
      pushLog(state, message, 'money');
    }
  }

  if (hasBoon(player.boons, 'turboReroll') && player.rerollTokens < 1) {
    player.rerollTokens = 1;
  }
  if (player.boons.length === 0 && player.lapsCompleted === 0) {
    offerBoonChoice(state, player, 'Starting Blessing', 'preRoll', events, rng);
  }
}

function sendToJail(
  state: GameState,
  player: PlayerState,
  events: GameEvent[],
  reason: string,
): void {
  player.position = JAIL_TILE_INDEX;
  player.inJail = true;
  player.jailTurns = 0;
  player.doublesCount = 0;
  state.phase = 'postRoll';
  events.push({
    type: 'jailed',
    playerId: player.id,
    tileIndex: JAIL_TILE_INDEX,
    message: `${player.name} was sent to Misrad HaBriut (${reason})!`,
  });
  pushLog(state, `${player.name} sent to Misrad HaBriut (${reason})!`, 'danger');
}

function distributeTax(
  state: GameState,
  payer: PlayerState,
  amount: number,
  events: GameEvent[],
): string {
  const allocations: string[] = [];
  let distributed = 0;
  if (state.settings.roguelikeMode) {
    const siphoners = state.players
      .filter((other) => other.id !== payer.id && !other.bankrupt)
      .map((player) => ({ player, limit: getBoonValue(player.boons, 'taxSiphon') }))
      .filter(({ limit }) => limit > 0);
    const share = Math.floor(amount / (4 * Math.max(1, siphoners.length)));
    for (const { player, limit } of siphoners) {
      const payout = Math.min(limit, share);
      if (payout === 0) continue;
      player.cash += payout;
      distributed += payout;
      const message = `${player.name} siphoned ₪${payout} from ${payer.name}'s tax!`;
      events.push({ type: 'toast', playerId: player.id, amount: payout, message });
      allocations.push(`₪${payout} to ${player.name} (Amba Siphon)`);
    }
  }
  const previousPot = state.freeParkingPot;
  if (state.settings.freeParkingPot) {
    state.freeParkingPot = Math.min(
      FREE_PARKING_POT_CAP,
      state.freeParkingPot + amount - distributed,
    );
  }
  const deposited = state.freeParkingPot - previousPot;
  const bankRemainder = amount - distributed - deposited;
  allocations.push(
    deposited > 0
      ? `₪${deposited} deposited in the Free Amba & Chips Pot`
      : 'nothing added to the Free Amba & Chips Pot',
    bankRemainder > 0 ? `₪${bankRemainder} kept by the bank` : 'nothing kept by the bank',
  );
  return allocations.join('; ');
}

function applyPayment(
  state: GameState,
  player: PlayerState,
  amount: number,
  creditorId: string | null,
  reason: string,
  events: GameEvent[],
  isTax: boolean,
  settlingDebt = false,
): void {
  player.cash -= amount;
  const payment = `${player.name} ${settlingDebt ? 'settled a debt of' : 'paid'} ₪${amount}`;
  if (creditorId) {
    const creditor = findPlayer(state, creditorId);
    if (creditor && !creditor.bankrupt) {
      creditor.cash += amount;
      pushLog(state, `${payment} to ${creditor.name} (${reason}).`, 'money');
    } else {
      pushLog(
        state,
        `₪${amount} was deducted from ${player.name} (${reason}${settlingDebt ? '; debt settled' : ''}), but ${creditor?.name ?? 'the creditor'} was unavailable, so the cash was removed from play.`,
        'money',
      );
    }
    events.push({
      type: 'rentPaid',
      playerId: player.id,
      targetPlayerId: creditorId,
      tileIndex: player.position,
      amount,
      message: settlingDebt
        ? `${player.name} settled ₪${amount} debt to ${creditor?.name ?? 'creditor'}`
        : `${player.name} paid ₪${amount} to ${creditor?.name ?? 'owner'}`,
    });
  } else if (isTax) {
    const allocations = distributeTax(state, player, amount, events);
    pushLog(state, `${payment} in tax (${reason}): ${allocations}.`, 'money');
  } else {
    pushLog(state, `${payment} to the bank (${reason}).`, 'money');
  }
}

function chargePlayer(
  state: GameState,
  player: PlayerState,
  amount: number,
  creditorId: string | null,
  reason: string,
  events: GameEvent[],
  isTax = false,
): boolean {
  if (amount <= 0) return true;

  if (player.cash >= amount) {
    applyPayment(state, player, amount, creditorId, reason, events, isTax);
    return true;
  }

  state.debt = {
    playerId: player.id,
    amountOwed: amount,
    creditorId,
    reason,
    isTax,
  };
  state.phase = 'debt';
  const creditor = creditorId
    ? (findPlayer(state, creditorId)?.name ?? 'the property owner')
    : 'the bank';
  pushLog(
    state,
    `${player.name} owes ₪${amount} to ${creditor} (${reason}). No cash paid yet; funds must be raised.`,
    'danger',
  );
  return false;
}

export function trySettleDebt(state: GameState, events: GameEvent[]): boolean {
  if (state.phase !== 'debt' || !state.debt) return false;

  const debtor = findPlayer(state, state.debt.playerId);
  if (!debtor || debtor.bankrupt || debtor.cash < state.debt.amountOwed) {
    return false;
  }

  const { amountOwed, creditorId, reason, isTax = false } = state.debt;
  applyPayment(state, debtor, amountOwed, creditorId, reason, events, isTax, true);

  state.debt = null;
  state.phase = 'postRoll';
  return true;
}

function offerBoonChoice(
  state: GameState,
  player: PlayerState,
  reason: string,
  resumePhase: PendingBoonChoice['resumePhase'],
  events: GameEvent[],
  rng?: () => number,
): void {
  const choices = generateBoonChoices(player.boons, state.heatLevel, rng);
  state.pendingBoon = {
    playerId: player.id,
    reason,
    choices,
    rerollsLeft: BOON_REROLLS_PER_OFFER,
    resumePhase,
  };
  state.phase = 'choosingBoon';
  events.push({
    type: 'boonOffered',
    playerId: player.id,
    message: `${player.name}: ${reason} — choose a Shawarma God Boon!`,
  });
  pushLog(state, `${player.name} received a Boon offer (${reason})!`, 'card');
}

function awardPassGo(state: GameState, player: PlayerState, landedExactGo: boolean): number {
  const doubleGoReward = landedExactGo && state.settings.doubleGoBonus;
  let bonus = doubleGoReward ? PASS_GO_BONUS * 2 : PASS_GO_BONUS;
  let breakdown = doubleGoReward ? `₪${bonus} double-GO reward` : `₪${bonus} GO reward`;
  if (state.settings.roguelikeMode) {
    const encore = getBoonValue(player.boons, 'goBonus');
    bonus += encore;
    if (encore > 0) {
      breakdown += ` + ₪${encore} Tahana Encore`;
    }
    if (state.activeMutator?.id === 'ambaFlood') {
      bonus += HAFLA_VALUES.ambaFlood;
      breakdown += ` + ₪${HAFLA_VALUES.ambaFlood} Amba Flood`;
    }
    player.lapsCompleted += 1;
    player.rerollTokens = Math.min(MAX_REROLL_TOKENS, player.rerollTokens + 1);
  }
  player.cash += bonus;
  pushLog(
    state,
    `${player.name} ${landedExactGo ? 'landed on' : 'passed'} Tahana Merkazit (GO) and collected ₪${bonus} from the bank (${breakdown}).`,
    'money',
  );
  return bonus;
}

function continueMovement(
  state: GameState,
  player: PlayerState,
  movement: MinigameState['movement'],
  events: GameEvent[],
  now: number,
  rng?: () => number,
): void {
  const fromTile = player.position;
  const { steps } = movement;
  let movedSteps = steps;
  let rival: PlayerState | undefined;
  if (state.settings.minigamesEnabled) {
    const direction = Math.sign(steps);
    for (let distance = 1; distance <= Math.abs(steps); distance++) {
      const tileIndex = (fromTile + distance * direction + BOARD_SIZE) % BOARD_SIZE;
      rival = state.players.find(
        (other) =>
          other.position === tileIndex &&
          other.id !== player.id &&
          !other.bankrupt &&
          !other.inJail,
      );
      if (rival) {
        movedSteps = distance * direction;
        break;
      }
    }
  }

  const rawNext = fromTile + movedSteps;
  const toTile = (rawNext + BOARD_SIZE) % BOARD_SIZE;
  const remaining = steps - movedSteps;
  const passedSteps = movedSteps - (remaining === 0 ? 1 : 0);
  if (state.settings.roguelikeMode && movement.stealOnPass && passedSteps > 0) {
    const stealAmt = getBoonValue(player.boons, 'passSteal');
    if (stealAmt > 0) {
      for (const other of state.players) {
        if (other.id === player.id || other.bankrupt || other.inJail) continue;
        const distance = (other.position - fromTile + BOARD_SIZE) % BOARD_SIZE;
        if (distance > 0 && distance <= passedSteps) {
          const stolen = Math.min(other.cash, stealAmt);
          if (stolen > 0) {
            other.cash -= stolen;
            player.cash += stolen;
            const stealMsg = `${player.name} took ₪${stolen} from ${other.name} (Mangal Drive-By).`;
            events.push({
              type: 'toast',
              playerId: player.id,
              targetPlayerId: other.id,
              amount: stolen,
              message: stealMsg,
            });
            pushLog(state, stealMsg, 'money');
          }
        }
      }
    }
  }

  if (movedSteps !== 0) {
    const goBonus =
      movement.collectGo && movedSteps > 0 && rawNext >= BOARD_SIZE
        ? awardPassGo(state, player, toTile === 0 && remaining === 0)
        : undefined;
    player.position = toTile;
    events.push({
      type: 'playerMoved',
      playerId: player.id,
      fromTile,
      toTile,
      steps: movedSteps,
      amount: goBonus,
    });
  }

  if (rival) {
    startMinigame(state, player, rival, { ...movement, steps: remaining }, events, now, rng);
    return;
  }

  resolveLandedTile(state, player, movement, events, now, rng);
  if (state.phase !== 'minigame') {
    maybeTriggerLapBoon(state, player, movement.lapsBefore, events, rng);
  }
}

function resolveCard(
  state: GameState,
  player: PlayerState,
  card: GameCard,
  movement: MinigameState['movement'],
  events: GameEvent[],
  now: number,
  rng?: () => number,
): void {
  state.lastCard = {
    card,
    playerId: player.id,
    drawnAt: Date.now(),
  };
  events.push({
    type: 'cardDrawn',
    playerId: player.id,
    tileIndex: player.position,
    message: `${card.title}: ${card.description}`,
  });
  pushLog(state, `${player.name} drew "${card.title}" — ${card.description}`, 'card');

  if (state.settings.roguelikeMode) {
    const bonus = getBoonValue(player.boons, 'cardBonus');
    if (bonus > 0) {
      player.cash += bonus;
      pushLog(
        state,
        `${player.name} received ₪${bonus} from the bank (Golden Pickle Jar for drawing "${card.title}").`,
        'money',
      );
    }
  }

  const effect = card.effect;
  switch (effect.kind) {
    case 'money': {
      if (effect.amount >= 0) {
        player.cash += effect.amount;
        if (effect.amount > 0) {
          pushLog(
            state,
            `${player.name} received ₪${effect.amount} from the bank ("${card.title}").`,
            'money',
          );
        }
        state.phase = 'postRoll';
      } else {
        const paid = chargePlayer(
          state,
          player,
          Math.abs(effect.amount),
          null,
          card.title,
          events,
          false,
        );
        if (paid) state.phase = 'postRoll';
      }
      return;
    }
    case 'moveTo': {
      const steps = (effect.tileIndex - player.position + BOARD_SIZE) % BOARD_SIZE;
      continueMovement(
        state,
        player,
        {
          steps,
          diceTotal: movement.diceTotal,
          lapsBefore: movement.lapsBefore,
          collectGo: effect.passGo ?? true,
          stealOnPass: false,
        },
        events,
        now,
        rng,
      );
      return;
    }
    case 'moveRelative': {
      continueMovement(
        state,
        player,
        {
          steps: effect.delta,
          diceTotal: movement.diceTotal,
          lapsBefore: movement.lapsBefore,
          collectGo: effect.delta > 0,
          stealOnPass: true,
        },
        events,
        now,
        rng,
      );
      return;
    }
    case 'nearest': {
      let steps = 0;
      for (let step = 1; step <= BOARD_SIZE; step++) {
        const idx = (player.position + step) % BOARD_SIZE;
        if (getTile(idx).type === effect.targetType) {
          steps = step;
          break;
        }
      }
      continueMovement(
        state,
        player,
        {
          steps,
          diceTotal: movement.diceTotal,
          lapsBefore: movement.lapsBefore,
          collectGo: true,
          stealOnPass: false,
          rentMultiplier: effect.rentMultiplier,
        },
        events,
        now,
        rng,
      );
      return;
    }
    case 'goToJail': {
      sendToJail(state, player, events, card.title);
      return;
    }
    case 'getOutOfJailFree': {
      player.getOutOfJailCards += 1;
      state.phase = 'postRoll';
      return;
    }
    case 'repairs': {
      let totalRepair = 0;
      for (const prop of Object.values(state.properties)) {
        if (prop.ownerId !== player.id || prop.level <= 0) continue;
        if (prop.level === 5) {
          totalRepair += effect.perFlagship;
        } else {
          totalRepair += prop.level * effect.perStand;
        }
      }
      if (totalRepair === 0) {
        state.phase = 'postRoll';
      } else {
        const paid = chargePlayer(
          state,
          player,
          totalRepair,
          null,
          `Repairs: "${card.title}"`,
          events,
        );
        if (paid) state.phase = 'postRoll';
      }
      return;
    }
    case 'payEachPlayer': {
      const others = state.players.filter((p) => !p.bankrupt && p.id !== player.id);
      const total = effect.amount * others.length;
      if (player.cash >= total) {
        player.cash -= total;
        for (const other of others) {
          other.cash += effect.amount;
        }
        if (total > 0) {
          const recipients = others.map((other) => other.name).join(', ');
          pushLog(
            state,
            `${player.name} paid ₪${effect.amount} each to ${recipients} (₪${total} total for "${card.title}").`,
            'money',
          );
        }
        state.phase = 'postRoll';
      } else {
        const paid = chargePlayer(state, player, total, null, card.title, events, false);
        if (paid) state.phase = 'postRoll';
      }
      return;
    }
    case 'collectFromEachPlayer': {
      const others = state.players.filter((p) => !p.bankrupt && p.id !== player.id);
      let collected = 0;
      const payments: string[] = [];
      for (const other of others) {
        const payment = Math.min(other.cash, effect.amount);
        other.cash -= payment;
        collected += payment;
        if (payment > 0) payments.push(`₪${payment} from ${other.name}`);
      }
      player.cash += collected;
      if (collected > 0) {
        pushLog(
          state,
          `${player.name} collected ₪${collected} total for "${card.title}": ${payments.join('; ')}.`,
          'money',
        );
      } else {
        pushLog(state, `${player.name} collected no cash for "${card.title}".`, 'info');
      }
      state.phase = 'postRoll';
      break;
    }
  }
}

function resolveLandedTile(
  state: GameState,
  player: PlayerState,
  movement: MinigameState['movement'],
  events: GameEvent[],
  now: number,
  rng?: () => number,
): void {
  const tile = getTile(player.position);
  const { forcedCard, diceTotal, rentMultiplier } = movement;
  switch (tile.type) {
    case 'go':
    case 'jail': {
      state.phase = 'postRoll';
      return;
    }
    case 'goToJail': {
      sendToJail(state, player, events, 'Landed on Failed Health Audit');
      return;
    }
    case 'freeParking': {
      if (state.settings.freeParkingPot && state.freeParkingPot > 0) {
        const pot = state.freeParkingPot;
        player.cash += pot;
        state.freeParkingPot = 0;
        events.push({
          type: 'toast',
          playerId: player.id,
          tileIndex: tile.index,
          amount: pot,
          message: `${player.name} scooped ₪${pot} from the Free Amba & Chips Pot!`,
        });
        pushLog(state, `${player.name} scooped ₪${pot} from the Free Amba & Chips Pot!`, 'money');
      }
      state.phase = 'postRoll';
      return;
    }
    case 'tax': {
      let amount = tile.taxAmount ?? 100;
      const modifiers: string[] = [];
      if (state.settings.roguelikeMode) {
        if (state.activeMutator?.id === 'auditBlitz') {
          amount = Math.round(amount * (1 + HAFLA_VALUES.auditBlitz / 100));
          modifiers.push('Audit Blitz');
        }
        const immunity = getBoonValue(player.boons, 'auditImmunity');
        if (immunity > 0) {
          amount = Math.max(0, Math.round(amount * (1 - immunity / 100)));
          modifiers.push('Burekas Bribe');
        }
      }
      const reason = modifiers.length > 0 ? `${tile.name}; ${modifiers.join(', ')}` : tile.name;
      const paid = chargePlayer(state, player, amount, null, reason, events, true);
      if (paid) state.phase = 'postRoll';
      return;
    }
    case 'chance': {
      const card =
        forcedCard && forcedCard.deck === 'chance'
          ? forcedCard
          : CHANCE_CARDS[Math.floor(Math.random() * CHANCE_CARDS.length)]!;
      resolveCard(state, player, card, movement, events, now, rng);
      return;
    }
    case 'community': {
      const card =
        forcedCard && forcedCard.deck === 'community'
          ? forcedCard
          : COMMUNITY_CARDS[Math.floor(Math.random() * COMMUNITY_CARDS.length)]!;
      resolveCard(state, player, card, movement, events, now, rng);
      return;
    }
    case 'property':
    case 'hub':
    case 'utility': {
      const prop = state.properties[tile.index];
      if (prop.ownerId === null) {
        state.pendingTileIndex = tile.index;
        state.phase = 'awaitingBuyDecision';
        return;
      }
      if (prop.ownerId === player.id || prop.mortgaged) {
        state.phase = 'postRoll';
        return;
      }
      let rent = calculateNominalRent(state, tile.index, diceTotal, rentMultiplier);
      let isCrit = false;
      const owner = findPlayer(state, prop.ownerId);
      if (state.settings.roguelikeMode) {
        const critChance = owner ? getBoonValue(owner.boons, 'skhugCrit') : 0;
        if (critChance > 0 && (rng ?? Math.random)() * 100 < critChance) {
          rent *= 1.5;
          isCrit = true;
        }
        const shield = getBoonValue(player.boons, 'rentShield');
        if (shield > 0) {
          rent *= 1 - shield / 100;
        }
      }
      rent = balanceRent(state.settings.startingCash, rent);
      if (isCrit) {
        const critMsg = `${owner!.name}'s Yemenite Critical Heat boosted rent on ${tile.name} to ₪${rent}!`;
        events.push({
          type: 'critRent',
          playerId: player.id,
          targetPlayerId: prop.ownerId,
          tileIndex: tile.index,
          amount: rent,
          message: critMsg,
        });
      }
      const reason = `Rent for ${tile.name}${isCrit ? ' with Yemenite Critical Heat' : ''}`;
      const paid = chargePlayer(state, player, rent, prop.ownerId, reason, events);
      if (paid) state.phase = 'postRoll';
      break;
    }
  }
}

function finalizeAuction(state: GameState, events: GameEvent[]): void {
  const auction = state.auction!;
  const tile = getTile(auction.tileIndex);
  if (auction.highestBidderId && auction.highestBid > 0) {
    const winner = findPlayer(state, auction.highestBidderId);
    const prop = state.properties[auction.tileIndex];
    if (winner && !winner.bankrupt && prop && winner.cash >= auction.highestBid) {
      winner.cash -= auction.highestBid;
      prop.ownerId = winner.id;
      events.push({
        type: 'auctionWon',
        playerId: winner.id,
        tileIndex: auction.tileIndex,
        amount: auction.highestBid,
        message: `${winner.name} won ${tile.name} at auction for ₪${auction.highestBid}!`,
      });
      pushLog(
        state,
        `${winner.name} paid ₪${auction.highestBid} to the bank to buy ${tile.name} at auction.`,
        'money',
      );
      if (state.settings.roguelikeMode) {
        const percent = getBoonValue(winner.boons, 'auctionRebate');
        const rebate = Math.floor((auction.highestBid * percent) / 100);
        if (rebate > 0) {
          winner.cash += rebate;
          pushLog(
            state,
            `${winner.name} received ₪${rebate} from the bank (Hafla Hype Cashback for ${tile.name}).`,
            'money',
          );
        }
      }
    } else {
      pushLog(
        state,
        `Auction for ${tile.name} ended without a sale. The winning bid of ₪${auction.highestBid} was not charged.`,
        'info',
      );
    }
  } else {
    events.push({
      type: 'toast',
      tileIndex: auction.tileIndex,
      message: `No bids for ${tile.name} — remains unowned.`,
    });
    pushLog(state, `No bids for ${tile.name}; it remains unowned.`, 'info');
  }

  state.auction = null;
  state.pendingTileIndex = null;
  state.phase = 'postRoll';
}

export function startGame(
  state: GameState,
  requesterId: string,
  rng?: () => number,
  now = Date.now(),
): EngineResult {
  if (state.status !== 'lobby') {
    return errorResult(state, 'Game has already started');
  }
  if (state.hostId !== requesterId) {
    return errorResult(state, 'Only the host can start the game');
  }
  if (state.players.length < MIN_PLAYERS) {
    return errorResult(state, `Need at least ${MIN_PLAYERS} players to start`);
  }
  if (state.players.length > MAX_PLAYERS) {
    return errorResult(state, `Maximum ${MAX_PLAYERS} players allowed`);
  }

  const next = cloneState(state);
  for (const player of next.players) {
    player.cash = next.settings.startingCash;
    player.position = 0;
    player.inJail = false;
    player.jailTurns = 0;
    player.getOutOfJailCards = 0;
    player.bankrupt = false;
    player.doublesCount = 0;
    player.boons = [];
    player.lapsCompleted = 0;
    player.rerollTokens = next.settings.roguelikeMode ? STARTING_REROLL_TOKENS : 0;
  }

  next.turnOrder = shuffle(next.players.map((p) => p.id));
  next.currentTurnIndex = 0;
  next.turnNumber = 1;
  next.roundNumber = 1;
  next.matchEndsAt = now + MATCH_DURATION_MS;
  next.status = 'playing';
  next.phase = 'preRoll';
  next.lastDice = null;
  next.pendingTileIndex = null;
  next.auction = null;
  next.activeTrade = null;
  next.lastCard = null;
  next.debt = null;
  next.freeParkingPot = 0;
  next.winnerId = null;
  next.heatLevel = 1;
  next.pendingBoon = null;
  next.minigame = null;
  next.lastMinigameResult = null;

  const firstPlayer = getCurrentPlayer(next)!;
  const events: GameEvent[] = [
    {
      type: 'toast',
      playerId: firstPlayer.id,
      message: `Game started! ${firstPlayer.name} rolls first.`,
    },
  ];
  pushLog(
    next,
    `The kitchen is open! ${next.players.length} chefs compete. ${firstPlayer.name} goes first!`,
    'info',
  );
  const chefNames = next.players.map((player) => player.name).join(', ');
  pushLog(
    next,
    `The bank gave ₪${next.settings.startingCash} each in opening cash to ${chefNames}.`,
    'money',
  );

  if (next.settings.roguelikeMode) {
    next.activeMutator = pickHaflaMutator(1, rng);
    offerBoonChoice(next, firstPlayer, 'Starting Blessing', 'preRoll', events, rng);
  } else {
    next.activeMutator = null;
  }

  return { state: next, events };
}

export function chooseBoon(state: GameState, playerId: string, boonId: string): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  if (state.phase !== 'choosingBoon' || !state.pendingBoon) {
    return errorResult(state, 'No boon selection in progress');
  }
  if (state.pendingBoon.playerId !== playerId) {
    return errorResult(state, 'Another chef is choosing a boon');
  }
  const chosen = state.pendingBoon.choices.find((b) => b.id === boonId);
  if (!chosen) {
    return errorResult(state, 'Invalid boon choice');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  const existingIdx = player.boons.findIndex((b) => b.effectId === chosen.effectId);
  if (existingIdx >= 0) {
    player.boons[existingIdx] = chosen;
  } else {
    player.boons.push(chosen);
  }

  if (chosen.effectId === 'turboReroll' && player.rerollTokens < 1) {
    player.rerollTokens = 1;
  }

  next.phase = next.pendingBoon!.resumePhase;
  next.pendingBoon = null;

  const god = BOON_GODS[chosen.godId];
  const msg = `${player.name} claimed ${god.emoji} ${chosen.name} (${chosen.rarity.toUpperCase()})!`;
  pushLog(next, msg, 'win');

  return {
    state: next,
    events: [{ type: 'boonChosen', playerId, message: msg }],
  };
}

export function rerollBoons(state: GameState, playerId: string, rng?: () => number): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  if (state.phase !== 'choosingBoon' || !state.pendingBoon) {
    return errorResult(state, 'No boon selection in progress');
  }
  if (state.pendingBoon.playerId !== playerId) {
    return errorResult(state, 'Another chef is choosing a boon');
  }
  if (state.pendingBoon.rerollsLeft <= 0) {
    return errorResult(state, 'No boon rerolls remaining');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  next.pendingBoon!.rerollsLeft -= 1;
  next.pendingBoon!.choices = generateBoonChoices(player.boons, next.heatLevel, rng);

  const msg = `${player.name} rerolled their Shawarma Boon choices!`;
  pushLog(next, msg, 'info');

  return {
    state: next,
    events: [{ type: 'toast', playerId, message: msg }],
  };
}

export function rerollDice(
  state: GameState,
  playerId: string,
  forcedDice?: [number, number],
  forcedCard?: GameCard,
  rng?: () => number,
): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return errorResult(state, 'It is not your turn');
  }
  if (state.phase !== 'postRoll' && state.phase !== 'awaitingBuyDecision') {
    return errorResult(state, 'Cannot use Fated Dash in the current phase');
  }
  if (current.inJail) {
    return errorResult(state, 'Cannot use Fated Dash while in Misrad HaBriut');
  }
  if (current.rerollTokens <= 0) {
    return errorResult(state, 'No Fated Dash tokens remaining');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  player.rerollTokens -= 1;
  next.pendingTileIndex = null;

  const turboBonus = next.settings.roguelikeMode ? getBoonValue(player.boons, 'turboReroll') : 0;
  if (turboBonus > 0) {
    player.cash += turboBonus;
  }

  const dashMsg =
    turboBonus > 0
      ? `${player.name} used Fated Dash and received ₪${turboBonus} from the bank (Ayalon Nitro).`
      : `${player.name} used Fated Dash to reroll!`;
  const dashEvents: GameEvent[] = [
    {
      type: 'diceRerolled',
      playerId,
      amount: turboBonus > 0 ? turboBonus : undefined,
      message: dashMsg,
    },
  ];
  pushLog(next, dashMsg, turboBonus > 0 ? 'money' : 'info');

  next.phase = 'preRoll';
  const rollRes = rollDice(next, playerId, forcedDice, forcedCard, rng);
  return {
    state: rollRes.state,
    events: dashEvents.concat(rollRes.events),
  };
}

function maybeTriggerLapBoon(
  state: GameState,
  player: PlayerState,
  lapsBefore: number,
  events: GameEvent[],
  rng?: () => number,
): void {
  if (
    state.settings.roguelikeMode &&
    player.lapsCompleted > lapsBefore &&
    state.status === 'playing' &&
    !player.bankrupt &&
    (state.phase === 'postRoll' || state.phase === 'awaitingBuyDecision' || state.phase === 'debt')
  ) {
    offerBoonChoice(
      state,
      player,
      `Lap ${player.lapsCompleted} Completed!`,
      state.phase,
      events,
      rng,
    );
  }
}

function startMinigame(
  state: GameState,
  player: PlayerState,
  rival: PlayerState,
  movement: MinigameState['movement'],
  events: GameEvent[],
  now: number,
  rng?: () => number,
): void {
  const def = pickRandomMinigame(rng);
  const stake = Math.min(
    MINIGAME_MAX_STAKE,
    MINIGAME_BASE_STAKE + Math.max(0, state.heatLevel - 1) * MINIGAME_HEAT_STAKE_STEP,
  );
  const seed = Math.floor((rng ?? Math.random)() * 1_000_000) + 1;
  const tileIndex = player.position;

  state.minigame = {
    id: crypto.randomUUID(),
    gameId: def.id,
    tileIndex,
    challengerId: player.id,
    opponentId: rival.id,
    stake,
    seed,
    startedAt: now,
    endsAt: now + def.durationMs + MINIGAME_START_BUFFER_MS,
    scores: {},
    movement,
  };
  state.phase = 'minigame';

  const msg = `⚔️ SHOWDOWN! ${player.name} met ${rival.name} at ${getTile(tileIndex).name} — ${def.name}!`;
  events.push({
    type: 'minigameStarted',
    playerId: player.id,
    targetPlayerId: rival.id,
    tileIndex,
    amount: stake,
    message: msg,
  });
  pushLog(state, msg, 'card');
}

function completeForwardRoll(
  state: GameState,
  player: PlayerState,
  total: number,
  lapsBefore: number,
  events: GameEvent[],
  forcedCard: GameCard | undefined,
  rng: (() => number) | undefined,
  now: number,
): void {
  continueMovement(
    state,
    player,
    { steps: total, diceTotal: total, lapsBefore, collectGo: true, stealOnPass: true, forcedCard },
    events,
    now,
    rng,
  );
}

export function rollDice(
  state: GameState,
  playerId: string,
  forcedDice?: [number, number],
  forcedCard?: GameCard,
  rng?: () => number,
  now = Date.now(),
): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return errorResult(state, 'It is not your turn');
  }
  if (state.phase !== 'preRoll') {
    return errorResult(state, 'Cannot roll dice in the current phase');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  const lapsBefore = player.lapsCompleted;
  const events: GameEvent[] = [];

  const die1 = forcedDice ? forcedDice[0] : Math.floor(Math.random() * 6) + 1;
  const die2 = forcedDice ? forcedDice[1] : Math.floor(Math.random() * 6) + 1;
  const total = die1 + die2;
  const isDoubles = die1 === die2;

  next.lastDice = {
    die1,
    die2,
    total,
    isDoubles,
    rolledAt: now,
  };

  events.push({
    type: 'diceRolled',
    playerId,
    dice: [die1, die2],
    amount: total,
  });

  if (player.inJail) {
    if (isDoubles) {
      player.inJail = false;
      player.jailTurns = 0;
      player.doublesCount = 0;
      pushLog(
        next,
        `${player.name} rolled doubles (${die1}+${die2}) and escaped Misrad HaBriut!`,
        'info',
      );
      completeForwardRoll(next, player, total, lapsBefore, events, forcedCard, rng, now);
      return { state: next, events };
    }

    player.jailTurns += 1;
    if (player.jailTurns >= MAX_JAIL_TURNS) {
      player.inJail = false;
      player.jailTurns = 0;
      player.doublesCount = 0;
      const bailCost =
        next.settings.roguelikeMode && hasBoon(player.boons, 'auditImmunity') ? 0 : JAIL_BAIL;
      const paid = chargePlayer(
        next,
        player,
        bailCost,
        null,
        'Mandatory Misrad HaBriut bail after the third failed roll',
        events,
        false,
      );
      if (!paid) {
        return { state: next, events };
      }
      if (bailCost === 0) {
        pushLog(
          next,
          `${player.name}'s mandatory Misrad HaBriut bail was waived by Burekas Bribe.`,
          'info',
        );
      }
      completeForwardRoll(next, player, total, lapsBefore, events, forcedCard, rng, now);
      return { state: next, events };
    }

    next.phase = 'postRoll';
    pushLog(
      next,
      `${player.name} rolled ${die1}+${die2} and remains in Misrad HaBriut (turn ${player.jailTurns}/${MAX_JAIL_TURNS})`,
      'info',
    );
    return { state: next, events };
  }

  if (isDoubles) {
    player.doublesCount += 1;
    if (player.doublesCount >= 3) {
      sendToJail(next, player, events, '3 consecutive doubles');
      return { state: next, events };
    }
    if (next.settings.roguelikeMode) {
      const zapAmt = getBoonValue(player.boons, 'doublesLightning');
      if (zapAmt > 0) {
        for (const rival of next.players) {
          if (rival.id === player.id || rival.bankrupt) continue;
          const zapped = Math.min(rival.cash, zapAmt);
          if (zapped > 0) {
            rival.cash -= zapped;
            player.cash += zapped;
            const zapMsg = `${player.name} took ₪${zapped} from ${rival.name} (Mango Thunderbolt for rolling doubles).`;
            events.push({
              type: 'lightningZap',
              playerId: player.id,
              targetPlayerId: rival.id,
              tileIndex: rival.position,
              amount: zapped,
              message: zapMsg,
            });
            pushLog(next, zapMsg, 'money');
          }
        }
      }
      if (next.activeMutator?.id === 'haflaNight') {
        player.cash += HAFLA_VALUES.haflaNight;
        const haflaMsg = `${player.name} received ₪${HAFLA_VALUES.haflaNight} from the bank for rolling doubles (90s Hafla Night).`;
        events.push({
          type: 'toast',
          playerId: player.id,
          amount: HAFLA_VALUES.haflaNight,
          message: haflaMsg,
        });
        pushLog(next, haflaMsg, 'money');
      }
    }
  } else if (next.settings.roguelikeMode && total === 7 && hasBoon(player.boons, 'luckySeven')) {
    const luckyCash = getBoonValue(player.boons, 'luckySeven');
    player.cash += luckyCash;
    player.doublesCount = 0;
    const luckyMsg = `${player.name} received ₪${luckyCash} from the bank for rolling a 7 (Lucky Sheva Sprint).`;
    events.push({
      type: 'toast',
      playerId: player.id,
      amount: luckyCash,
      message: luckyMsg,
    });
    pushLog(next, luckyMsg, 'money');
  } else {
    player.doublesCount = 0;
  }

  pushLog(
    next,
    `${player.name} rolled ${die1} + ${die2} = ${total}${isDoubles ? ' (DOUBLES!)' : ''}`,
    'info',
  );
  completeForwardRoll(next, player, total, lapsBefore, events, forcedCard, rng, now);
  return { state: next, events };
}

function finalizeMinigame(
  state: GameState,
  events: GameEvent[],
  now: number,
  rng?: () => number,
): void {
  const mg = state.minigame!;
  const challenger = findPlayer(state, mg.challengerId)!;
  const opponent = findPlayer(state, mg.opponentId)!;
  const def = getMinigameDefinition(mg.gameId);

  const challengerScore = mg.scores[mg.challengerId] ?? 0;
  const opponentScore = mg.scores[mg.opponentId] ?? 0;

  let winnerId: string | null = null;
  let loserId: string | null = null;
  let transferred = 0;
  let summary: string;

  if (challengerScore !== opponentScore) {
    const challengerWon = challengerScore > opponentScore;
    const winner = challengerWon ? challenger : opponent;
    const loser = challengerWon ? opponent : challenger;
    winnerId = winner.id;
    loserId = loser.id;

    transferred = Math.min(loser.cash, mg.stake);
    loser.cash -= transferred;
    winner.cash += transferred;

    const result = `${def.emoji} ${winner.name} defeated ${loser.name} in ${def.name} (${Math.max(challengerScore, opponentScore)}–${Math.min(challengerScore, opponentScore)}).`;
    summary =
      transferred > 0
        ? `${result} ${loser.name} paid ₪${transferred} to ${winner.name}${transferred < mg.stake ? ` of the ₪${mg.stake} stake` : ''}.`
        : `${result} ${loser.name} had no cash to pay the ₪${mg.stake} stake.`;
  } else {
    summary = `${def.emoji} ${challenger.name} & ${opponent.name} tied ${def.name} (${challengerScore}–${opponentScore}). No cash exchanged.`;
  }

  const result: MinigameResult = {
    id: mg.id,
    gameId: mg.gameId,
    tileIndex: mg.tileIndex,
    challengerId: mg.challengerId,
    opponentId: mg.opponentId,
    scores: { ...mg.scores },
    winnerId,
    stake: transferred,
    finishedAt: now,
    summary,
  };

  state.lastMinigameResult = result;
  state.minigame = null;
  state.phase = 'postRoll';

  events.push({
    type: 'minigameFinished',
    playerId: winnerId ?? mg.challengerId,
    targetPlayerId: loserId ?? mg.opponentId,
    tileIndex: mg.tileIndex,
    amount: transferred,
    message: summary,
  });
  pushLog(state, summary, winnerId ? 'win' : 'info');
  continueMovement(state, challenger, mg.movement, events, now, rng);
}

export function submitMinigameScore(
  state: GameState,
  playerId: string,
  minigameId: string,
  rawScore: number,
  now = Date.now(),
  rng?: () => number,
): EngineResult {
  if (state.status !== 'playing' || state.phase !== 'minigame' || !state.minigame) {
    return errorResult(state, 'No active mini-game showdown');
  }
  if (state.minigame.id !== minigameId) {
    return errorResult(state, 'Mini-game ID mismatch');
  }
  if (playerId !== state.minigame.challengerId && playerId !== state.minigame.opponentId) {
    return errorResult(state, 'You are not dueling in this mini-game');
  }
  if (state.minigame.scores[playerId] !== undefined) {
    return errorResult(state, 'You have already submitted your score');
  }
  if (now >= state.minigame.endsAt + MINIGAME_SERVER_GRACE_MS) {
    return errorResult(state, 'Mini-game has expired');
  }

  const next = cloneState(state);
  const mg = next.minigame!;
  mg.scores[playerId] = clampMinigameScore(mg.gameId, rawScore);

  const otherId = playerId === mg.challengerId ? mg.opponentId : mg.challengerId;
  const other = findPlayer(next, otherId);
  if (other?.isBot && mg.scores[otherId] === undefined) {
    mg.scores[otherId] = generateBotMinigameScore(mg.gameId, rng);
  }

  const events: GameEvent[] = [];
  if (mg.scores[mg.challengerId] !== undefined && mg.scores[mg.opponentId] !== undefined) {
    finalizeMinigame(next, events, now, rng);
  }
  return { state: next, events };
}

export function resolveExpiredMinigame(
  state: GameState,
  now = Date.now(),
  rng?: () => number,
): EngineResult {
  if (state.status !== 'playing' || state.phase !== 'minigame' || !state.minigame) {
    return errorResult(state, 'No active mini-game showdown');
  }
  const challenger = findPlayer(state, state.minigame.challengerId);
  const opponent = findPlayer(state, state.minigame.opponentId);
  const bothBots = Boolean(challenger?.isBot && opponent?.isBot);

  if (!bothBots && now < state.minigame.endsAt + MINIGAME_SERVER_GRACE_MS) {
    return errorResult(state, 'Mini-game has not expired yet');
  }

  const next = cloneState(state);
  const mg = next.minigame!;
  for (const duelistId of [mg.challengerId, mg.opponentId]) {
    if (mg.scores[duelistId] === undefined) {
      const duelist = findPlayer(next, duelistId);
      mg.scores[duelistId] = duelist?.isBot ? generateBotMinigameScore(mg.gameId, rng) : 0;
    }
  }

  const events: GameEvent[] = [];
  finalizeMinigame(next, events, now, rng);
  return { state: next, events };
}

export function buyProperty(state: GameState, playerId: string): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return errorResult(state, 'It is not your turn');
  }
  if (state.phase !== 'awaitingBuyDecision' || state.pendingTileIndex === null) {
    return errorResult(state, 'No property awaiting purchase');
  }

  const tile = getTile(state.pendingTileIndex);
  const price = getEffectivePrice(state, current, tile.price ?? 0, true);
  if (current.cash < price) {
    return errorResult(state, `Insufficient funds (need ₪${price})`);
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  const prop = next.properties[state.pendingTileIndex];
  if (!prop || prop.ownerId !== null) {
    return errorResult(state, 'Property is not available');
  }

  player.cash -= price;
  prop.ownerId = playerId;
  next.pendingTileIndex = null;
  next.phase = 'postRoll';

  pushLog(next, `${player.name} paid ₪${price} to the bank to buy ${tile.name}.`, 'money');
  return {
    state: next,
    events: [
      {
        type: 'propertyBought',
        playerId,
        tileIndex: tile.index,
        amount: price,
        message: `${player.name} bought ${tile.name} for ₪${price}`,
      },
    ],
  };
}

export function declineProperty(
  state: GameState,
  playerId: string,
  now = Date.now(),
): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return errorResult(state, 'It is not your turn');
  }
  if (state.phase !== 'awaitingBuyDecision' || state.pendingTileIndex === null) {
    return errorResult(state, 'No property awaiting decision');
  }

  const next = cloneState(state);
  const tile = getTile(state.pendingTileIndex);
  next.auction = {
    tileIndex: state.pendingTileIndex,
    highestBid: 0,
    highestBidderId: null,
    passedPlayerIds: [],
    endsAt: now + AUCTION_DURATION_MS,
  };
  next.phase = 'auction';

  pushLog(next, `${current.name} declined ${tile.name} — Auction started!`, 'info');
  return {
    state: next,
    events: [
      {
        type: 'auctionStarted',
        playerId,
        tileIndex: tile.index,
        message: `Auction started for ${tile.name}!`,
      },
    ],
  };
}

export function placeBid(
  state: GameState,
  playerId: string,
  amount: number,
  now = Date.now(),
): EngineResult {
  if (state.status !== 'playing' || state.phase !== 'auction' || !state.auction) {
    return errorResult(state, 'No active auction');
  }
  const bidder = findPlayer(state, playerId);
  if (!bidder || bidder.bankrupt) {
    return errorResult(state, 'Player cannot bid');
  }
  if (state.auction.passedPlayerIds.includes(playerId)) {
    return errorResult(state, 'You have already passed in this auction');
  }
  if (!Number.isFinite(amount) || Math.floor(amount) !== amount || amount <= 0) {
    return errorResult(state, 'Bid must be a positive whole Shekel amount');
  }
  if (amount <= state.auction.highestBid) {
    return errorResult(state, `Bid must exceed ₪${state.auction.highestBid}`);
  }
  if (amount > bidder.cash) {
    return errorResult(state, 'Bid exceeds your available cash');
  }

  const next = cloneState(state);
  const auction = next.auction!;
  auction.highestBid = amount;
  auction.highestBidderId = playerId;
  auction.endsAt = Math.max(auction.endsAt, now + AUCTION_EXTEND_MS);

  const events: GameEvent[] = [
    {
      type: 'auctionBid',
      playerId,
      tileIndex: auction.tileIndex,
      amount,
      message: `${bidder.name} bid ₪${amount}`,
    },
  ];
  pushLog(
    next,
    `${bidder.name} bid ₪${amount} on ${getTile(auction.tileIndex).name} (nothing charged yet).`,
    'info',
  );

  const nonPassed = next.players.filter(
    (p) => !p.bankrupt && !auction.passedPlayerIds.includes(p.id),
  );
  if (nonPassed.length <= 1) {
    finalizeAuction(next, events);
  }

  return { state: next, events };
}

export function passAuction(state: GameState, playerId: string, _now = Date.now()): EngineResult {
  if (state.status !== 'playing' || state.phase !== 'auction' || !state.auction) {
    return errorResult(state, 'No active auction');
  }
  const player = findPlayer(state, playerId);
  if (!player || player.bankrupt) {
    return errorResult(state, 'Player cannot pass');
  }
  if (state.auction.highestBidderId === playerId) {
    return errorResult(state, 'Highest bidder cannot pass');
  }

  const next = cloneState(state);
  const auction = next.auction!;
  if (!auction.passedPlayerIds.includes(playerId)) {
    auction.passedPlayerIds.push(playerId);
  }

  const events: GameEvent[] = [];
  const nonPassed = next.players.filter(
    (p) => !p.bankrupt && !auction.passedPlayerIds.includes(p.id),
  );
  if ((auction.highestBidderId !== null && nonPassed.length <= 1) || nonPassed.length === 0) {
    finalizeAuction(next, events);
  }

  return { state: next, events };
}

export function resolveExpiredAuction(state: GameState, now = Date.now()): EngineResult {
  if (state.status !== 'playing' || state.phase !== 'auction' || !state.auction) {
    return errorResult(state, 'No active auction');
  }
  if (now < state.auction.endsAt) {
    return errorResult(state, 'Auction has not expired yet');
  }

  const next = cloneState(state);
  const events: GameEvent[] = [];
  finalizeAuction(next, events);
  return { state: next, events };
}

export function endTurn(state: GameState, playerId: string, rng?: () => number): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return errorResult(state, 'It is not your turn');
  }
  if (state.phase !== 'postRoll') {
    return errorResult(state, 'Cannot end turn in the current phase');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;

  if (next.lastDice?.isDoubles && !player.inJail && player.doublesCount > 0) {
    next.phase = 'preRoll';
    pushLog(next, `${player.name} rolled doubles and gets another roll!`, 'info');
    return {
      state: next,
      events: [{ type: 'toast', playerId, message: `${player.name} gets a bonus doubles roll!` }],
    };
  }

  player.doublesCount = 0;
  const events: GameEvent[] = [];
  advanceToNextPlayer(next, events, rng);
  return { state: next, events };
}

export function buildUpgrade(state: GameState, playerId: string, tileIndex: number): EngineResult {
  const check = canBuildUpgrade(state, playerId, tileIndex);
  if (!check.ok) {
    return errorResult(state, check.reason ?? 'Cannot build upgrade');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  const tile = getTile(tileIndex);
  const prop = next.properties[tileIndex];
  const cost = getEffectivePrice(next, player, tile.houseCost!, false);

  player.cash -= cost;
  prop.level += 1;

  const label = prop.level === 5 ? 'Shipudiya Palace' : `Pita Basta #${prop.level}`;
  pushLog(
    next,
    `${player.name} paid ₪${cost} to the bank to build ${label} on ${tile.name}.`,
    'money',
  );

  return {
    state: next,
    events: [
      {
        type: 'upgraded',
        playerId,
        tileIndex,
        amount: cost,
        message: `${player.name} built ${label} on ${tile.name}!`,
      },
    ],
  };
}

export function sellUpgrade(state: GameState, playerId: string, tileIndex: number): EngineResult {
  const check = canSellUpgrade(state, playerId, tileIndex);
  if (!check.ok) {
    return errorResult(state, check.reason ?? 'Cannot sell upgrade');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  const tile = getTile(tileIndex);
  const prop = next.properties[tileIndex];
  const refund = Math.floor(tile.houseCost! / 2);
  const label = prop.level === 5 ? 'Shipudiya Palace' : `Pita Basta #${prop.level}`;

  prop.level -= 1;
  player.cash += refund;

  const events: GameEvent[] = [];
  pushLog(
    next,
    `${player.name} received ₪${refund} from the bank for selling ${label} on ${tile.name}.`,
    'money',
  );
  trySettleDebt(next, events);

  return { state: next, events };
}

export function mortgageProperty(
  state: GameState,
  playerId: string,
  tileIndex: number,
): EngineResult {
  const check = canMortgage(state, playerId, tileIndex);
  if (!check.ok) {
    return errorResult(state, check.reason ?? 'Cannot mortgage property');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  const tile = getTile(tileIndex);
  const prop = next.properties[tileIndex];
  const payout = mortgagePrincipal(tile);

  prop.mortgaged = true;
  player.cash += payout;

  const events: GameEvent[] = [];
  pushLog(
    next,
    `${player.name} received ₪${payout} from the bank for mortgaging ${tile.name}.`,
    'money',
  );
  trySettleDebt(next, events);

  return { state: next, events };
}

export function unmortgageProperty(
  state: GameState,
  playerId: string,
  tileIndex: number,
): EngineResult {
  const check = canUnmortgage(state, playerId, tileIndex);
  if (!check.ok) {
    return errorResult(state, check.reason ?? 'Cannot unmortgage property');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  const tile = getTile(tileIndex);
  const prop = next.properties[tileIndex];
  const cost = getUnmortgageCost(next, player, tile);

  player.cash -= cost;
  prop.mortgaged = false;

  const interest = cost - mortgagePrincipal(tile);
  const interestDetail = interest > 0 ? `, including ₪${interest} interest` : ', with no interest';
  pushLog(
    next,
    `${player.name} paid ₪${cost} to the bank to unmortgage ${tile.name}${interestDetail}.`,
    'money',
  );
  return {
    state: next,
    events: [
      {
        type: 'toast',
        playerId,
        tileIndex,
        amount: cost,
        message: `${player.name} unmortgaged ${tile.name}`,
      },
    ],
  };
}

export function payBail(state: GameState, playerId: string): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return errorResult(state, 'It is not your turn');
  }
  if (state.phase !== 'preRoll') {
    return errorResult(state, 'Can only pay bail before rolling');
  }
  if (!current.inJail) {
    return errorResult(state, 'You are not in Misrad HaBriut');
  }
  const bailCost =
    state.settings.roguelikeMode && hasBoon(current.boons, 'auditImmunity') ? 0 : JAIL_BAIL;
  if (current.cash < bailCost) {
    return errorResult(state, `Need ₪${bailCost} to pay bail`);
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  player.cash -= bailCost;
  player.inJail = false;
  player.jailTurns = 0;

  const message =
    bailCost > 0
      ? `${player.name} paid ₪${bailCost} to the bank for voluntary Misrad HaBriut bail.`
      : `${player.name}'s Misrad HaBriut bail was waived by Burekas Bribe.`;
  pushLog(next, message, bailCost > 0 ? 'money' : 'info');
  return {
    state: next,
    events: [
      {
        type: 'toast',
        playerId,
        amount: bailCost,
        message,
      },
    ],
  };
}

export function useJailCard(state: GameState, playerId: string): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  const current = getCurrentPlayer(state);
  if (!current || current.id !== playerId) {
    return errorResult(state, 'It is not your turn');
  }
  if (state.phase !== 'preRoll') {
    return errorResult(state, 'Can only use Clean Audit Pass before rolling');
  }
  if (!current.inJail) {
    return errorResult(state, 'You are not in Misrad HaBriut');
  }
  if (current.getOutOfJailCards <= 0) {
    return errorResult(state, 'You have no Clean Audit Passes');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  player.getOutOfJailCards -= 1;
  player.inJail = false;
  player.jailTurns = 0;

  pushLog(next, `${player.name} used a Clean Audit Pass to leave Misrad HaBriut!`, 'card');
  return {
    state: next,
    events: [
      {
        type: 'toast',
        playerId,
        message: `${player.name} used a Clean Audit Pass!`,
      },
    ],
  };
}

function validateTradeProperties(
  state: GameState,
  ownerId: string,
  tileIndices: number[],
): string | null {
  const unique = new Set(tileIndices);
  if (unique.size !== tileIndices.length) {
    return 'Duplicate properties in trade offer';
  }
  for (const idx of tileIndices) {
    const prop = state.properties[idx];
    if (!prop || prop.ownerId !== ownerId) {
      return 'Player does not own all offered/requested properties';
    }
    const tile = getTile(idx);
    if (tile.type === 'property' && tile.colorGroup) {
      const groupTiles = getGroupTiles(tile.colorGroup);
      if (groupTiles.some((t) => (state.properties[t.index]?.level ?? 0) > 0)) {
        return `Sell all upgrades in ${tile.colorGroup} district before trading ${tile.name}`;
      }
    }
  }
  return null;
}

export function proposeTrade(
  state: GameState,
  fromPlayerId: string,
  offer: Omit<TradeOffer, 'id' | 'fromPlayerId' | 'createdAt'>,
): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  if (state.phase === 'minigame') {
    return errorResult(state, 'Trading is paused during a showdown');
  }
  if (state.activeTrade) {
    return errorResult(state, 'A trade offer is already active');
  }
  const fromPlayer = findPlayer(state, fromPlayerId);
  const toPlayer = findPlayer(state, offer.toPlayerId);
  if (!fromPlayer || fromPlayer.bankrupt) {
    return errorResult(state, 'Invalid trade sender');
  }
  if (!toPlayer || toPlayer.bankrupt || toPlayer.id === fromPlayerId) {
    return errorResult(state, 'Invalid trade recipient');
  }
  if (
    offer.offeredCash < 0 ||
    offer.requestedCash < 0 ||
    offer.offeredJailCards < 0 ||
    offer.requestedJailCards < 0
  ) {
    return errorResult(state, 'Trade amounts cannot be negative');
  }
  if (offer.offeredCash > fromPlayer.cash) {
    return errorResult(state, 'Offered cash exceeds your balance');
  }
  if (offer.requestedCash > toPlayer.cash) {
    return errorResult(state, 'Requested cash exceeds recipient balance');
  }
  if (offer.offeredJailCards > fromPlayer.getOutOfJailCards) {
    return errorResult(state, 'Not enough Clean Audit Passes to offer');
  }
  if (offer.requestedJailCards > toPlayer.getOutOfJailCards) {
    return errorResult(state, 'Recipient does not have enough Clean Audit Passes');
  }

  const fromErr = validateTradeProperties(state, fromPlayerId, offer.offeredProperties);
  if (fromErr) return errorResult(state, fromErr);
  const toErr = validateTradeProperties(state, offer.toPlayerId, offer.requestedProperties);
  if (toErr) return errorResult(state, toErr);

  const next = cloneState(state);
  next.activeTrade = {
    ...offer,
    id: `trade-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fromPlayerId,
    createdAt: Date.now(),
  };

  pushLog(next, `${fromPlayer.name} proposed a trade to ${toPlayer.name}`, 'trade');
  return {
    state: next,
    events: [
      {
        type: 'tradeProposed',
        playerId: fromPlayerId,
        targetPlayerId: toPlayer.id,
        message: `${fromPlayer.name} sent a trade offer to ${toPlayer.name}`,
      },
    ],
  };
}

export function respondTrade(
  state: GameState,
  playerId: string,
  tradeId: string,
  accept: boolean,
): EngineResult {
  if (state.status !== 'playing' || !state.activeTrade) {
    return errorResult(state, 'No active trade offer');
  }
  if (state.phase === 'minigame') {
    return errorResult(state, 'Trading is paused during a showdown');
  }
  const trade = state.activeTrade;
  if (trade.id !== tradeId) {
    return errorResult(state, 'Trade ID mismatch');
  }
  if (trade.toPlayerId !== playerId) {
    return errorResult(state, 'Only the trade recipient can respond');
  }

  const next = cloneState(state);
  const fromPlayer = findPlayer(next, trade.fromPlayerId);
  const toPlayer = findPlayer(next, trade.toPlayerId);
  if (!fromPlayer || !toPlayer || fromPlayer.bankrupt || toPlayer.bankrupt) {
    next.activeTrade = null;
    return errorResult(next, 'Trade participants are no longer active');
  }

  if (!accept) {
    next.activeTrade = null;
    pushLog(next, `${toPlayer.name} declined ${fromPlayer.name}'s trade offer`, 'trade');
    return { state: next, events: [] };
  }

  if (trade.offeredCash > fromPlayer.cash || trade.requestedCash > toPlayer.cash) {
    return errorResult(state, 'One player no longer has enough cash for this trade');
  }
  if (
    trade.offeredJailCards > fromPlayer.getOutOfJailCards ||
    trade.requestedJailCards > toPlayer.getOutOfJailCards
  ) {
    return errorResult(state, 'Clean Audit Passes changed since offer');
  }
  const fromErr = validateTradeProperties(next, fromPlayer.id, trade.offeredProperties);
  if (fromErr) return errorResult(state, fromErr);
  const toErr = validateTradeProperties(next, toPlayer.id, trade.requestedProperties);
  if (toErr) return errorResult(state, toErr);

  fromPlayer.cash = fromPlayer.cash - trade.offeredCash + trade.requestedCash;
  toPlayer.cash = toPlayer.cash - trade.requestedCash + trade.offeredCash;

  fromPlayer.getOutOfJailCards =
    fromPlayer.getOutOfJailCards - trade.offeredJailCards + trade.requestedJailCards;
  toPlayer.getOutOfJailCards =
    toPlayer.getOutOfJailCards - trade.requestedJailCards + trade.offeredJailCards;

  for (const idx of trade.offeredProperties) {
    next.properties[idx].ownerId = toPlayer.id;
  }
  for (const idx of trade.requestedProperties) {
    next.properties[idx].ownerId = fromPlayer.id;
  }

  next.activeTrade = null;
  const events: GameEvent[] = [
    {
      type: 'tradeCompleted',
      playerId: fromPlayer.id,
      targetPlayerId: toPlayer.id,
      message: `${fromPlayer.name} and ${toPlayer.name} completed a trade!`,
    },
  ];
  const payments: string[] = [];
  if (trade.offeredCash > 0) {
    payments.push(`${fromPlayer.name} paid ₪${trade.offeredCash} to ${toPlayer.name}`);
  }
  if (trade.requestedCash > 0) {
    payments.push(`${toPlayer.name} paid ₪${trade.requestedCash} to ${fromPlayer.name}`);
  }
  const details = payments.length > 0 ? `${payments.join('; ')}.` : 'No cash changed hands.';
  pushLog(next, `${fromPlayer.name} and ${toPlayer.name} completed a trade. ${details}`, 'trade');
  trySettleDebt(next, events);

  return { state: next, events };
}

export function cancelTrade(state: GameState, playerId: string, tradeId: string): EngineResult {
  if (state.status !== 'playing' || !state.activeTrade) {
    return errorResult(state, 'No active trade offer');
  }
  if (state.phase === 'minigame') {
    return errorResult(state, 'Trading is paused during a showdown');
  }
  if (state.activeTrade.id !== tradeId) {
    return errorResult(state, 'Trade ID mismatch');
  }
  if (state.activeTrade.fromPlayerId !== playerId) {
    return errorResult(state, 'Only the trade proposer can cancel');
  }

  const next = cloneState(state);
  const sender = findPlayer(next, playerId);
  next.activeTrade = null;
  pushLog(next, `${sender?.name ?? 'Player'} cancelled their trade offer`, 'trade');
  return { state: next, events: [] };
}

export function declareBankruptcy(state: GameState, playerId: string): EngineResult {
  if (state.status !== 'playing') {
    return errorResult(state, 'Game is not in progress');
  }
  const target = findPlayer(state, playerId);
  if (!target || target.bankrupt) {
    return errorResult(state, 'Player is already bankrupt');
  }
  const current = getCurrentPlayer(state);
  const inDebt = state.phase === 'debt' && state.debt?.playerId === playerId;
  const onOwnTurn =
    current?.id === playerId && state.phase !== 'auction' && state.phase !== 'minigame';
  if (!inDebt && !onOwnTurn) {
    return errorResult(state, 'Cannot declare bankruptcy right now');
  }

  const next = cloneState(state);
  const player = findPlayer(next, playerId)!;
  const creditorId = next.debt?.playerId === playerId ? next.debt.creditorId : null;
  const creditor = creditorId ? findPlayer(next, creditorId) : undefined;
  const remainingCash = Math.max(0, player.cash);

  player.bankrupt = true;
  player.doublesCount = 0;

  if (creditor && !creditor.bankrupt) {
    creditor.cash += remainingCash;
    creditor.getOutOfJailCards += player.getOutOfJailCards;
    player.cash = 0;
    player.getOutOfJailCards = 0;
    for (const prop of Object.values(next.properties)) {
      if (prop.ownerId === playerId) {
        prop.level = 0;
        prop.ownerId = creditor.id;
      }
    }
    pushLog(
      next,
      `${player.name} went bankrupt. ${remainingCash > 0 ? `₪${remainingCash} in remaining cash went to ${creditor.name}.` : `No cash remained to transfer to ${creditor.name}.`}`,
      'danger',
    );
  } else {
    player.cash = 0;
    player.getOutOfJailCards = 0;
    for (const prop of Object.values(next.properties)) {
      if (prop.ownerId === playerId) {
        prop.ownerId = null;
        prop.level = 0;
        prop.mortgaged = false;
      }
    }
    pushLog(
      next,
      `${player.name} went bankrupt. ${remainingCash > 0 ? `₪${remainingCash} in remaining cash was removed from play.` : 'No cash remained to remove from play.'}`,
      'danger',
    );
  }

  next.debt = null;
  next.pendingTileIndex = null;
  if (
    next.activeTrade &&
    (next.activeTrade.fromPlayerId === playerId || next.activeTrade.toPlayerId === playerId)
  ) {
    next.activeTrade = null;
  }

  const events: GameEvent[] = [
    {
      type: 'bankrupt',
      playerId,
      targetPlayerId: creditorId ?? undefined,
      message: `${player.name} went bankrupt!`,
    },
  ];

  if (next.players.filter((p) => !p.bankrupt).length === 1) {
    finishMatch(next, 'lastChef', events);
  } else if (getCurrentPlayer(next)?.id === playerId) {
    next.pendingBoon = null;
    advanceToNextPlayer(next, events);
  }

  return { state: next, events };
}

function estimatePropertyTradeValue(
  state: GameState,
  tileIndex: number,
  recipientId: string,
): number {
  const tile = getTile(tileIndex);
  const prop = state.properties[tileIndex];
  const base = prop?.mortgaged
    ? (tile.mortgageValue ?? Math.floor((tile.price ?? 0) / 2))
    : (tile.price ?? 0);

  if (tile.type === 'property' && tile.colorGroup) {
    const groupTiles = getGroupTiles(tile.colorGroup);
    const ownedAfter = groupTiles.filter(
      (t) => t.index === tileIndex || state.properties[t.index]?.ownerId === recipientId,
    ).length;
    if (ownedAfter === groupTiles.length) {
      return Math.round(base * 1.35);
    }
  }
  return base;
}

export function chooseBotAction(state: GameState, botId: string): ClientMessage | null {
  if (state.status !== 'playing') return null;

  const bot = findPlayer(state, botId);
  if (!bot || bot.bankrupt) return null;

  // During a showdown, bot duelists score before any normal turn or trade actions.
  if (state.phase === 'minigame' && state.minigame) {
    const mg = state.minigame;
    if ((botId === mg.challengerId || botId === mg.opponentId) && mg.scores[botId] === undefined) {
      return {
        type: 'submitMinigameScore',
        minigameId: mg.id,
        score: generateBotMinigameScore(mg.gameId),
      };
    }
    return null;
  }

  // 1. Respond to an incoming trade aimed at this bot
  if (state.activeTrade && state.activeTrade.toPlayerId === botId) {
    const trade = state.activeTrade;
    let receivedValue = trade.offeredCash + trade.offeredJailCards * 50;
    for (const idx of trade.offeredProperties) {
      receivedValue += estimatePropertyTradeValue(state, idx, botId);
    }

    let givenValue = trade.requestedCash + trade.requestedJailCards * 50;
    for (const idx of trade.requestedProperties) {
      givenValue += estimatePropertyTradeValue(state, idx, trade.fromPlayerId);
    }

    const canAfford = bot.cash >= trade.requestedCash;
    const accept = canAfford && receivedValue >= givenValue * 0.95;
    return { type: 'respondTrade', tradeId: trade.id, accept };
  }

  // 2. Participate in live auction
  if (state.phase === 'auction' && state.auction) {
    const auction = state.auction;
    if (auction.passedPlayerIds.includes(botId)) return null;
    if (auction.highestBidderId === botId) return null;

    const tile = getTile(auction.tileIndex);
    const basePrice = tile.price ?? 100;
    let willingness = Math.floor(basePrice * 0.85);
    if (tile.type === 'property' && tile.colorGroup) {
      const groupTiles = getGroupTiles(tile.colorGroup);
      const othersOwned = groupTiles.filter(
        (t) => t.index !== tile.index && state.properties[t.index]?.ownerId === botId,
      ).length;
      if (othersOwned === groupTiles.length - 1) {
        willingness = Math.floor(basePrice * 1.15);
      }
    }

    const maxBid = Math.min(bot.cash - 50, willingness);
    const nextBid =
      auction.highestBid === 0
        ? Math.min(Math.max(10, Math.floor(basePrice * 0.35)), maxBid)
        : auction.highestBid + 10;

    if (nextBid > auction.highestBid && nextBid <= maxBid && nextBid <= bot.cash) {
      return { type: 'placeBid', amount: nextBid };
    }
    return { type: 'passAuction' };
  }

  // 3. Resolve debt if this bot owes funds
  if (state.phase === 'debt' && state.debt?.playerId === botId) {
    for (const prop of Object.values(state.properties)) {
      if (prop.ownerId === botId && canSellUpgrade(state, botId, prop.tileIndex).ok) {
        return { type: 'sellUpgrade', tileIndex: prop.tileIndex };
      }
    }
    for (const prop of Object.values(state.properties)) {
      if (prop.ownerId === botId && canMortgage(state, botId, prop.tileIndex).ok) {
        return { type: 'mortgageProperty', tileIndex: prop.tileIndex };
      }
    }
    return { type: 'declareBankruptcy' };
  }

  // 4. Choosing a Shawarma God Boon
  if (state.phase === 'choosingBoon' && state.pendingBoon?.playerId === botId) {
    const choices = state.pendingBoon.choices;
    if (choices.length === 0) return null;
    let best = choices[0]!;
    let bestRank = RARITY_ORDER.indexOf(best.rarity);
    for (let i = 1; i < choices.length; i++) {
      const candidate = choices[i]!;
      const rank = RARITY_ORDER.indexOf(candidate.rarity);
      if (rank > bestRank) {
        best = candidate;
        bestRank = rank;
      }
    }
    return { type: 'chooseBoon', boonId: best.id };
  }

  // 5. Turn-scoped phases
  const current = getCurrentPlayer(state);
  if (!current || current.id !== botId) return null;

  if (state.phase === 'preRoll') {
    if (bot.inJail) {
      if (bot.getOutOfJailCards > 0) {
        return { type: 'useJailCard' };
      }
      const bailCost =
        state.settings.roguelikeMode && hasBoon(bot.boons, 'auditImmunity') ? 0 : JAIL_BAIL;
      if (bot.cash >= bailCost + 200) {
        return { type: 'payBail' };
      }
    }

    if (bot.cash > 350) {
      for (const prop of Object.values(state.properties)) {
        if (prop.ownerId !== botId) continue;
        const tile = getTile(prop.tileIndex);
        if (
          tile.houseCost &&
          bot.cash - getEffectivePrice(state, bot, tile.houseCost, false) >= 200 &&
          canBuildUpgrade(state, botId, prop.tileIndex).ok
        ) {
          return { type: 'buildUpgrade', tileIndex: prop.tileIndex };
        }
      }
    }

    return { type: 'rollDice' };
  }

  if (state.phase === 'awaitingBuyDecision' && state.pendingTileIndex !== null) {
    const tile = getTile(state.pendingTileIndex);
    const price = getEffectivePrice(state, bot, tile.price ?? 0, true);
    let completesGroup = false;
    if (tile.type === 'property' && tile.colorGroup) {
      const groupTiles = getGroupTiles(tile.colorGroup);
      const alreadyOwned = groupTiles.filter(
        (t) => t.index !== tile.index && state.properties[t.index]?.ownerId === botId,
      ).length;
      completesGroup = alreadyOwned === groupTiles.length - 1;
    }

    if (bot.cash >= price && (bot.cash >= price + 120 || completesGroup)) {
      return { type: 'buyProperty' };
    }
    return { type: 'declineProperty' };
  }

  if (state.phase === 'postRoll') {
    if (bot.cash > 350) {
      for (const prop of Object.values(state.properties)) {
        if (prop.ownerId !== botId) continue;
        const tile = getTile(prop.tileIndex);
        if (
          tile.houseCost &&
          bot.cash - getEffectivePrice(state, bot, tile.houseCost, false) >= 200 &&
          canBuildUpgrade(state, botId, prop.tileIndex).ok
        ) {
          return { type: 'buildUpgrade', tileIndex: prop.tileIndex };
        }
      }
    }

    if (bot.cash > 400) {
      for (const prop of Object.values(state.properties)) {
        if (prop.ownerId !== botId || !prop.mortgaged) continue;
        const tile = getTile(prop.tileIndex);
        const cost = getUnmortgageCost(state, bot, tile);
        if (bot.cash - cost >= 250 && canUnmortgage(state, botId, prop.tileIndex).ok) {
          return { type: 'unmortgageProperty', tileIndex: prop.tileIndex };
        }
      }
    }

    return { type: 'endTurn' };
  }

  return null;
}
