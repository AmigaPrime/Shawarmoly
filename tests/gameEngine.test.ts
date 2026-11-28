import { describe, expect, it } from 'bun:test';
import {
  buildUpgrade,
  buyProperty,
  calculateRent,
  canBuildUpgrade,
  canMortgage,
  canSellUpgrade,
  canUnmortgage,
  cancelTrade,
  chooseBoon,
  chooseBotAction,
  createInitialGameState,
  createPlayer,
  declareBankruptcy,
  declineProperty,
  endTurn,
  getCurrentPlayer,
  getPlayerNetWorth,
  mortgageProperty,
  ownsFullGroup,
  passAuction,
  payBail,
  placeBid,
  proposeTrade,
  rerollBoons,
  rerollDice,
  resolveExpiredAuction,
  resolveExpiredMatch,
  resolveExpiredMinigame,
  respondTrade,
  rollDice,
  seatHumanPlayer,
  sellUpgrade,
  startGame,
  submitMinigameScore,
  trySettleDebt,
  unmortgageProperty,
  useJailCard,
} from '../server/gameEngine';
import {
  BOARD_TILES,
  CHANCE_CARDS,
  COMMUNITY_CARDS,
  getGroupTiles,
  getTile,
} from '../shared/boardData';
import { createBoonInstance } from '../shared/boons';
import {
  AUCTION_DURATION_MS,
  BOARD_SIZE,
  BOON_REROLLS_PER_OFFER,
  DEFAULT_STARTING_CASH,
  FREE_PARKING_POT_CAP,
  FREE_PARKING_TILE_INDEX,
  GO_TO_JAIL_TILE_INDEX,
  JAIL_BAIL,
  JAIL_TILE_INDEX,
  MATCH_DURATION_MS,
  MAX_GAME_ROUNDS,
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
} from '../shared/constants';
import { getEffectivePrice } from '../shared/economy';
import type { ColorGroup, GameCard, GameState, PieceId } from '../shared/types';

function setupPlayingGame(
  playerCount = 2,
  startingCash = DEFAULT_STARTING_CASH,
  roguelikeMode = false,
): GameState {
  const state = createInitialGameState('TEST', 'p1', {
    startingCash,
    roguelikeMode,
    minigamesEnabled: false,
  });
  for (let i = 0; i < playerCount; i++) {
    const piece = PIECE_CATALOG[i]!.id as PieceId;
    state.players.push(createPlayer(`p${i + 1}`, `Chef ${i + 1}`, piece, false));
  }
  const res = startGame(state, 'p1');
  expect(res.error).toBeUndefined();
  return res.state;
}

function getOrderedIds(state: GameState): string[] {
  return [...state.turnOrder];
}

describe('Cash history', () => {
  it('records opening and late-join allowances, not lobby balances', () => {
    const lobby = createInitialGameState('TEST', 'p1', {
      startingCash: 1200,
      roguelikeMode: false,
    });
    seatHumanPlayer(lobby, 'p1', 'Host', 'chef-hat');
    seatHumanPlayer(lobby, 'p2', 'Guest', 'pita-wrap');
    expect(lobby.logs).toEqual([]);

    lobby.settings.startingCash = 1800;
    const state = startGame(lobby, 'p1').state;
    expect(state.logs.filter(({ tone }) => tone === 'money').map(({ text }) => text)).toEqual([
      'The bank gave ₪1800 each in opening cash to Host, Guest.',
    ]);
    seatHumanPlayer(state, 'p3', 'Late Chef', PIECE_CATALOG[2]!.id);
    expect(cashOf(state, 'p3')).toBe(1800);
    expect(state.logs.at(-1)?.text).toBe(
      'Late Chef received ₪1800 from the bank as a late-join allowance.',
    );
  });

  it('keeps exactly the latest 500 entries in chronological order', () => {
    const state = setupPlayingGame();
    const chef = getCurrentPlayer(state)!;
    state.logs = Array.from({ length: 500 }, (_, i) => ({
      id: `old-${i}`,
      timestamp: i,
      text: `Entry ${i}`,
      tone: 'info',
    }));
    const rolled = rollDice(state, chef.id, [1, 2]).state;
    expect(rolled.logs).toHaveLength(500);
    expect(rolled.logs.slice(0, -1)).toEqual(state.logs.slice(1));
    expect(rolled.logs.at(-1)?.text).toBe(`${chef.name} rolled 1 + 2 = 3`);
  });

  it('records the actual tax split when the pot is near capacity, full, or disabled', () => {
    const state = setupPlayingGame(3, DEFAULT_STARTING_CASH, true);
    const payer = getCurrentPlayer(state)!;
    const [siphoner, rival] = state.players.filter((player) => player.id !== payer.id);
    siphoner!.boons = [createBoonInstance('taxSiphon', 'common')];
    rival!.boons = [createBoonInstance('taxSiphon', 'rare')];
    state.phase = 'preRoll';
    state.activeMutator = null;
    state.freeParkingPot = FREE_PARKING_POT_CAP - 5;

    const rolled = rollDice(state, payer.id, [1, 3]).state;
    const siphons = `₪6 to ${siphoner!.name} (Amba Siphon); ₪10 to ${rival!.name} (Amba Siphon)`;
    const tax = `${payer.name} paid ₪200 in tax (${getTile(4).name}): ${siphons};`;
    expect(rolled.freeParkingPot).toBe(FREE_PARKING_POT_CAP);
    expect(cashOf(rolled, siphoner!.id)).toBe(siphoner!.cash + 6);
    expect(cashOf(rolled, rival!.id)).toBe(rival!.cash + 10);
    expect(rolled.logs.at(-1)?.text).toBe(
      `${tax} ₪5 deposited in the Free Amba & Chips Pot; ₪179 kept by the bank.`,
    );

    for (const freeParkingPot of [true, false]) {
      rolled.settings.freeParkingPot = freeParkingPot;
      rolled.freeParkingPot = freeParkingPot ? FREE_PARKING_POT_CAP : 0;
      rolled.players.find((player) => player.id === payer.id)!.position = 0;
      rolled.phase = 'preRoll';
      const next = rollDice(rolled, payer.id, [1, 3]).state;
      expect(next.freeParkingPot).toBe(rolled.freeParkingPot);
      expect(next.logs.at(-1)?.text).toBe(
        `${tax} nothing added to the Free Amba & Chips Pot; ₪184 kept by the bank.`,
      );
    }
  });

  it('does not claim an unavailable creditor received a deducted rent payment', () => {
    const state = setupPlayingGame(3);
    const payer = getCurrentPlayer(state)!;
    const creditor = state.players.find((player) => player.id !== payer.id)!;
    const tile = getTile(3);
    state.properties[tile.index]!.ownerId = creditor.id;
    creditor.bankrupt = true;
    const rent = calculateRent(state, tile.index, 3);
    const next = rollDice(state, payer.id, [1, 2]).state;
    expect(cashOf(next, payer.id)).toBe(payer.cash - rent);
    expect(cashOf(next, creditor.id)).toBe(creditor.cash);
    expect(next.logs.at(-1)?.text).toBe(
      `₪${rent} was deducted from ${payer.name} (Rent for ${tile.name}), but ${creditor.name} was unavailable, so the cash was removed from play.`,
    );
  });
});

describe('Match closing and balance invariants', () => {
  it('closes after the entire final round and shares exact ties without favoring a seat', () => {
    let state = setupPlayingGame(3);
    const [first, middle, last] = getOrderedIds(state) as [string, string, string];
    const out = state.players.find((player) => player.id === middle)!;
    out.bankrupt = true;
    out.cash = 100_000;

    for (let round = 1; round <= MAX_GAME_ROUNDS; round++) {
      for (const id of [first, last]) {
        expect(state.status).toBe('playing');
        expect(state.roundNumber).toBe(round);
        expect(getCurrentPlayer(state)?.id).toBe(id);
        // Resolve the same small tax every turn; neither active seat gets an extra turn.
        state.players.find((player) => player.id === id)!.position = 35;
        state = rollDice(state, id, [1, 2]).state;
        expect(state.phase).toBe('postRoll');
        const result = endTurn(state, id);
        state = result.state;
        if (state.status === 'finished') {
          expect(result.events.filter((event) => event.type === 'gameWon')).toHaveLength(1);
        }
      }
    }
    expect(state).toMatchObject({ finishReason: 'roundLimit', winnerId: null });
    expect(state.finalStandings).toHaveLength(2);
    expect(state.finalStandings?.map(({ netWorth }) => netWorth)).toEqual([300, 300]);
    expect(endTurn(state, last).error).toBe('Game is not in progress');
  });

  it('freezes the net-worth ledger at the clock deadline, including mortgages, upgrades, and debt', () => {
    const lobby = createInitialGameState('FINISH', 'a', { roguelikeMode: false });
    lobby.players.push(createPlayer('a', 'A', 'chef-hat', false));
    lobby.players.push(createPlayer('b', 'B', 'pita-wrap', false));
    expect(resolveExpiredMatch(lobby, MATCH_DURATION_MS)).toBeNull();

    const state = startGame(lobby, 'a', undefined, 1000).state;
    expect(state.matchEndsAt).toBe(1000 + MATCH_DURATION_MS);
    state.properties[1]!.ownerId = 'a';
    state.properties[1]!.mortgaged = true;
    state.properties[3]!.ownerId = 'b';
    state.properties[3]!.level = 2;
    state.debt = { playerId: 'b', amountOwed: 85, creditorId: null, reason: 'Tax' };
    state.phase = 'debt';
    expect(resolveExpiredMatch(state, state.matchEndsAt! - 1)).toBeNull();
    const finished = resolveExpiredMatch(state, state.matchEndsAt!)!;
    expect(finished.state).toMatchObject({
      status: 'finished',
      phase: 'postRoll',
      debt: null,
      finishReason: 'deadline',
      winnerId: 'a',
      finalStandings: [
        { playerId: 'a', netWorth: 1530 },
        { playerId: 'b', netWorth: 1525 },
      ],
    });
    expect(finished.events[0]).toMatchObject({ type: 'gameWon', playerId: 'a' });
    expect(resolveExpiredMatch(finished.state)).toBeNull();
  });

  it('compresses high rent without flattening upgrade levels and caps cash creation from royalties', () => {
    const state = setupPlayingGame(2, 500, true);
    const [payer, owner] = getOrderedIds(state) as [string, string];
    state.activeMutator = null;
    const chef = state.players.find((player) => player.id === owner)!;
    chef.boons = [
      createBoonInstance('passiveIncome', 'heroic'),
      createBoonInstance('skhugCrit', 'heroic'),
    ];
    for (const prop of Object.values(state.properties)) prop.ownerId = owner;
    const flagship = state.properties[39]!;
    flagship.level = 4;
    const levelFour = calculateRent(state, 39, 3);
    flagship.level = 5;
    expect(calculateRent(state, 39, 3)).toBeGreaterThan(levelFour);
    state.phase = 'preRoll';
    state.players.find((player) => player.id === payer)!.position = 36;
    const rolled = rollDice(state, payer, [1, 2], undefined, () => 0);
    const paid = rolled.events.find((event) => event.type === 'rentPaid')!;
    expect(paid.amount).toBeGreaterThan(levelFour);
    expect(paid.amount).toBeLessThanOrEqual(325);
    expect(rolled.state.logs.at(-1)?.text).toBe(
      `${getCurrentPlayer(state)!.name} paid ₪${paid.amount} to ${chef.name} (Rent for ${getTile(39).name} with Yemenite Critical Heat).`,
    );
    const cashBefore = rolled.state.players.find((player) => player.id === owner)!.cash;
    const next = endTurn(rolled.state, payer).state;
    expect(next.players.find((player) => player.id === owner)!.cash - cashBefore).toBe(
      MAX_PASSIVE_INCOME,
    );
    expect(next.logs.at(-1)?.text).toBe(
      `${chef.name} received ₪${MAX_PASSIVE_INCOME} from the bank in Royal Spit Royalties.`,
    );
  });

  it('only distributes paid taxes, splitting at most a quarter among siphoners', () => {
    const state = setupPlayingGame(8, DEFAULT_STARTING_CASH, true);
    const { id: payer } = getCurrentPlayer(state)!;
    state.activeMutator = null;
    state.phase = 'preRoll';
    for (const player of state.players) player.boons = [createBoonInstance('taxSiphon', 'heroic')];
    const chef = state.players.find((player) => player.id === payer)!;
    chef.position = 1;
    chef.cash = 199;
    const before = rollDice(state, payer, [1, 2]).state;
    expect(before.freeParkingPot).toBe(0);
    expect(cashOf(before, payer)).toBe(199);
    expect(before.logs.at(-1)?.text).toBe(
      `${chef.name} owes ₪200 to the bank (${getTile(4).name}). No cash paid yet; funds must be raised.`,
    );
    const rivalCash = () => before.players.filter((p) => p.id !== payer).map((p) => p.cash);
    expect(rivalCash()).toEqual(Array<number>(7).fill(1500));
    before.players.find((player) => player.id === payer)!.cash = 200;
    expect(trySettleDebt(before, [])).toBe(true);
    expect(before.freeParkingPot).toBe(151);
    expect(rivalCash()).toEqual(Array<number>(7).fill(1507));
    expect(before.logs.at(-1)?.text).toContain(`${chef.name} settled a debt of ₪200 in tax`);
    expect(before.logs.at(-1)?.text).toContain(
      '₪151 deposited in the Free Amba & Chips Pot; nothing kept by the bank.',
    );
  });
});

describe('Shawarmoly Board Integrity', () => {
  it('has exactly 40 sequential tiles, 4 delivery hubs, 2 utilities, and 8 valid color groups', () => {
    expect(BOARD_TILES.length).toBe(BOARD_SIZE);
    for (let i = 0; i < BOARD_SIZE; i++) {
      expect(BOARD_TILES[i]!.index).toBe(i);
      expect(getTile(i).index).toBe(i);
    }

    const hubs = BOARD_TILES.filter((t) => t.type === 'hub');
    const utilities = BOARD_TILES.filter((t) => t.type === 'utility');
    expect(hubs.length).toBe(4);
    expect(utilities.length).toBe(2);

    const expectedCounts: Record<ColorGroup, number> = {
      brown: 2,
      lightBlue: 3,
      pink: 3,
      orange: 3,
      red: 3,
      yellow: 3,
      green: 3,
      darkBlue: 2,
    };

    for (const [group, count] of Object.entries(expectedCounts) as [ColorGroup, number][]) {
      expect(getGroupTiles(group).length).toBe(count);
    }

    expect(CHANCE_CARDS.length).toBeGreaterThanOrEqual(10);
    expect(COMMUNITY_CARDS.length).toBeGreaterThanOrEqual(10);
  });
});

describe('Shawarmoly Game Creation & Start Validation', () => {
  it('enforces MIN_PLAYERS and MAX_PLAYERS and supports 8-player start', () => {
    const solo = createInitialGameState('SOLO', 'p1');
    solo.players.push(createPlayer('p1', 'Solo Chef', 'chef-hat', false));
    const failSolo = startGame(solo, 'p1');
    expect(failSolo.error).toBeDefined();
    expect(failSolo.state.status).toBe('lobby');

    const tooMany = createInitialGameState('MAX', 'p1');
    for (let i = 0; i <= MAX_PLAYERS; i++) {
      tooMany.players.push(createPlayer(`p${i}`, `Chef ${i}`, PIECE_CATALOG[i % 8]!.id, false));
    }
    expect(startGame(tooMany, 'p1').error).toContain(`Maximum ${MAX_PLAYERS}`);

    const full = setupPlayingGame(MAX_PLAYERS, 1800);
    expect(full.status).toBe('playing');
    expect(full.players.length).toBe(MAX_PLAYERS);
    expect(full.turnOrder.length).toBe(MAX_PLAYERS);
    expect(full.phase).toBe('preRoll');
    for (const p of full.players) {
      expect(p.cash).toBe(1800);
    }
    expect(startGame(full, 'p1').error).toBe('Game has already started');
    expect(MIN_PLAYERS).toBe(2);
    expect(MAX_PLAYERS).toBe(8);
  });

  it('rejects non-host trying to start the game and handles empty turnOrder', () => {
    const state = createInitialGameState('HOST', 'p1');
    state.players.push(createPlayer('p1', 'Host', 'chef-hat', false));
    state.players.push(createPlayer('p2', 'Guest', 'pita-wrap', false));
    expect(getCurrentPlayer(state)).toBeUndefined();
    state.turnOrder = ['missing-id'];
    state.currentTurnIndex = 5;
    expect(getCurrentPlayer(state)).toBeUndefined();
    state.turnOrder = [];
    state.currentTurnIndex = 0;

    const res = startGame(state, 'p2');
    expect(res.error).toBeDefined();
    expect(res.state.status).toBe('lobby');
  });
});

describe('Dice Rolling, Passing GO, Buying, Doubles & Jail', () => {
  it('moves deterministically with forcedDice, awards GO bonus (and doubleGoBonus), and buys unowned property', () => {
    let state = setupPlayingGame(2);
    const activeId = getCurrentPlayer(state)!.id;

    // Move player to tile 38, then roll 3 to pass GO and land on tile 1
    const activePlayer = state.players.find((p) => p.id === activeId)!;
    activePlayer.position = 38;
    const cashBefore = activePlayer.cash;

    let res = rollDice(state, activeId, [1, 2]);
    expect(res.error).toBeUndefined();
    state = res.state;

    const updatedPlayer = state.players.find((p) => p.id === activeId)!;
    expect(updatedPlayer.position).toBe(1);
    expect(updatedPlayer.cash).toBe(cashBefore + PASS_GO_BONUS);
    expect(state.logs.at(-1)?.text).toContain(
      `passed Tahana Merkazit (GO) and collected ₪${PASS_GO_BONUS} from the bank`,
    );
    expect(state.phase).toBe('awaitingBuyDecision');
    expect(state.pendingTileIndex).toBe(1);

    res = buyProperty(state, activeId);
    expect(res.error).toBeUndefined();
    state = res.state;
    const tile1Price = getTile(1).price!;
    expect(state.properties[1]!.ownerId).toBe(activeId);
    expect(state.players.find((p) => p.id === activeId)!.cash).toBe(
      cashBefore + PASS_GO_BONUS - tile1Price,
    );
    expect(state.phase).toBe('postRoll');
    expect(state.logs.at(-1)?.text).toBe(
      `${activePlayer.name} paid ₪${tile1Price} to the bank to buy ${getTile(1).name}.`,
    );

    // Exact landing on GO with doubleGoBonus=true + random roll without forcedDice
    state.settings.doubleGoBonus = true;
    state.players.find((p) => p.id === activeId)!.position = 36;
    state.phase = 'preRoll';
    const preDoubleGoCash = state.players.find((p) => p.id === activeId)!.cash;
    const exactGo = rollDice(state, activeId, [2, 2]);
    expect(exactGo.state.players.find((p) => p.id === activeId)!.cash).toBe(
      preDoubleGoCash + PASS_GO_BONUS * 2,
    );
    expect(exactGo.state.logs.at(-1)?.text).toBe(
      `${activePlayer.name} landed on Tahana Merkazit (GO) and collected ₪${PASS_GO_BONUS * 2} from the bank (₪${PASS_GO_BONUS * 2} double-GO reward).`,
    );

    // Random dice roll (no forcedDice)
    state.phase = 'preRoll';
    const randomRoll = rollDice(state, activeId);
    expect(randomRoll.error).toBeUndefined();
    expect(randomRoll.state.lastDice).not.toBeNull();
  });

  it('grants extra turn on doubles and sends player to Misrad HaBriut on 3 consecutive doubles', () => {
    let state = setupPlayingGame(2);
    const activeId = getCurrentPlayer(state)!.id;

    // 1st doubles -> land on tile 6 -> buy -> endTurn keeps same player
    let res = rollDice(state, activeId, [3, 3]);
    state = res.state;
    expect(state.lastDice?.isDoubles).toBe(true);
    if (state.phase === 'awaitingBuyDecision') {
      state = buyProperty(state, activeId).state;
    }
    state = endTurn(state, activeId).state;
    expect(getCurrentPlayer(state)!.id).toBe(activeId);
    expect(state.phase).toBe('preRoll');

    // 2nd doubles -> move from 6 to 8
    res = rollDice(state, activeId, [1, 1]);
    state = res.state;
    if (state.phase === 'awaitingBuyDecision') {
      state = buyProperty(state, activeId).state;
    }
    state = endTurn(state, activeId).state;
    expect(getCurrentPlayer(state)!.id).toBe(activeId);

    // 3rd doubles -> straight to Misrad HaBriut!
    res = rollDice(state, activeId, [2, 2]);
    state = res.state;
    const jailedPlayer = state.players.find((p) => p.id === activeId)!;
    expect(jailedPlayer.inJail).toBe(true);
    expect(jailedPlayer.position).toBe(JAIL_TILE_INDEX);
    expect(res.events.some((e) => e.type === 'jailed')).toBe(true);

    // Ending turn after 3rd doubles passes turn to next player
    state = endTurn(state, activeId).state;
    expect(getCurrentPlayer(state)!.id).not.toBe(activeId);
  });

  it('supports escaping Misrad HaBriut via bail, Clean Audit Pass, doubles, failed turns, and 3rd failed roll (paid & debt)', () => {
    // 1) Pay bail
    let state = setupPlayingGame(2);
    let pId = getCurrentPlayer(state)!.id;
    let player = state.players.find((p) => p.id === pId)!;
    player.inJail = true;
    player.position = JAIL_TILE_INDEX;
    const startCash = player.cash;

    state = payBail(state, pId).state;
    player = state.players.find((p) => p.id === pId)!;
    expect(player.inJail).toBe(false);
    expect(player.cash).toBe(startCash - JAIL_BAIL);
    expect(state.phase).toBe('preRoll');
    expect(state.logs.at(-1)?.text).toBe(
      `${player.name} paid ₪${JAIL_BAIL} to the bank for voluntary Misrad HaBriut bail.`,
    );

    // 2) Clean Audit Pass (Get Out of Jail Free card)
    state = setupPlayingGame(2);
    pId = getCurrentPlayer(state)!.id;
    player = state.players.find((p) => p.id === pId)!;
    player.inJail = true;
    player.position = JAIL_TILE_INDEX;
    player.getOutOfJailCards = 1;

    state = useJailCard(state, pId).state;
    player = state.players.find((p) => p.id === pId)!;
    expect(player.inJail).toBe(false);
    expect(player.getOutOfJailCards).toBe(0);

    // 3) Roll doubles to escape
    state = setupPlayingGame(2);
    pId = getCurrentPlayer(state)!.id;
    player = state.players.find((p) => p.id === pId)!;
    player.inJail = true;
    player.position = JAIL_TILE_INDEX;

    state = rollDice(state, pId, [4, 4]).state;
    player = state.players.find((p) => p.id === pId)!;
    expect(player.inJail).toBe(false);
    expect(player.position).toBe(JAIL_TILE_INDEX + 8);

    // 4) 1st failed roll keeps player in Misrad HaBriut
    state = setupPlayingGame(2);
    pId = getCurrentPlayer(state)!.id;
    player = state.players.find((p) => p.id === pId)!;
    player.inJail = true;
    player.position = JAIL_TILE_INDEX;
    state = rollDice(state, pId, [1, 3]).state;
    expect(state.players.find((p) => p.id === pId)!.inJail).toBe(true);
    expect(state.players.find((p) => p.id === pId)!.jailTurns).toBe(1);
    expect(state.phase).toBe('postRoll');

    // 5) 3rd failed non-doubles roll forces ₪50 bail and moves player
    state = setupPlayingGame(2);
    pId = getCurrentPlayer(state)!.id;
    player = state.players.find((p) => p.id === pId)!;
    player.inJail = true;
    player.jailTurns = 2; // 3rd attempt
    player.position = JAIL_TILE_INDEX;
    const cashBeforeForced = player.cash;

    state = rollDice(state, pId, [1, 3]).state;
    player = state.players.find((p) => p.id === pId)!;
    expect(player.inJail).toBe(false);
    expect(player.cash).toBe(cashBeforeForced - JAIL_BAIL);
    expect(player.position).toBe(JAIL_TILE_INDEX + 4);
    expect(state.logs.filter(({ text }) => text.includes('bail')).map(({ text }) => text)).toEqual([
      `${player.name} paid ₪${JAIL_BAIL} to the bank (Mandatory Misrad HaBriut bail after the third failed roll).`,
    ]);

    // 6) 3rd failed roll with insufficient cash enters debt phase
    state = setupPlayingGame(2);
    pId = getCurrentPlayer(state)!.id;
    player = state.players.find((p) => p.id === pId)!;
    player.inJail = true;
    player.jailTurns = 2;
    player.cash = 10;
    state = rollDice(state, pId, [1, 3]).state;
    expect(state.phase).toBe('debt');
    expect(state.debt?.amountOwed).toBe(JAIL_BAIL);
    expect(cashOf(state, pId)).toBe(10);
    expect(state.logs.at(-1)?.text).toContain(`owes ₪${JAIL_BAIL} to the bank`);
  });

  it('sends player to jail when landing on Failed Health Audit (tile 30) and handles Just Visiting / GO', () => {
    let state = setupPlayingGame(2);
    const pId = getCurrentPlayer(state)!.id;
    state.players.find((p) => p.id === pId)!.position = GO_TO_JAIL_TILE_INDEX - 5;

    const res = rollDice(state, pId, [2, 3]);
    state = res.state;
    const player = state.players.find((p) => p.id === pId)!;
    expect(player.inJail).toBe(true);
    expect(player.position).toBe(JAIL_TILE_INDEX);

    // Landing on Just Visiting (tile 10) while not in jail -> postRoll
    state = setupPlayingGame(2);
    const p1 = getCurrentPlayer(state)!.id;
    state.players.find((p) => p.id === p1)!.position = 7;
    state = rollDice(state, p1, [1, 2]).state;
    expect(state.players.find((p) => p.id === p1)!.inJail).toBe(false);
    expect(state.phase).toBe('postRoll');
  });
});

describe('Rent, Upgrades, Mortgages, Auctions, Trading, Cards & Bankruptcy', () => {
  it('calculates base rent, 2x monopoly rent, hub rent (25/50/100/200), utility rent (4x/10x), and 0 when unowned/mortgaged/non-ownable', () => {
    const state = setupPlayingGame(2);
    const [p1, p2] = getOrderedIds(state) as [string, string];

    expect(calculateRent(state, 0, 7)).toBe(0); // GO tile
    expect(calculateRent(state, 1, 7)).toBe(0); // Unowned

    state.properties[1]!.ownerId = p1;
    expect(ownsFullGroup(state, p1, 'brown')).toBe(false);
    expect(calculateRent(state, 1, 7)).toBe(getTile(1).rent![0]);

    state.properties[3]!.ownerId = p1;
    expect(ownsFullGroup(state, p1, 'brown')).toBe(true);
    expect(calculateRent(state, 1, 7)).toBe(getTile(1).rent![0] * 2);
    expect(calculateRent(state, 3, 7)).toBe(getTile(3).rent![0] * 2);

    // Mortgaged property charges 0
    state.properties[1]!.mortgaged = true;
    expect(calculateRent(state, 1, 7)).toBe(0);
    state.properties[1]!.mortgaged = false;

    // Delivery Hubs: 5, 15, 25, 35
    state.properties[5]!.ownerId = p2;
    expect(calculateRent(state, 5, 6)).toBe(25);
    state.properties[15]!.ownerId = p2;
    expect(calculateRent(state, 5, 6)).toBe(50);
    state.properties[25]!.ownerId = p2;
    expect(calculateRent(state, 5, 6)).toBe(100);
    state.properties[35]!.ownerId = p2;
    expect(calculateRent(state, 5, 6)).toBe(200);

    // Utilities: 12, 28
    state.properties[12]!.ownerId = p1;
    expect(calculateRent(state, 12, 8)).toBe(32); // 4 * 8
    state.properties[28]!.ownerId = p1;
    expect(calculateRent(state, 12, 8)).toBe(80); // 10 * 8
    expect(calculateRent(state, 12, 8, 10)).toBe(80);
  });

  it('enforces even-building up to Shipudiya Palace (level 5), even-selling, and mortgage/unmortgage with 10% interest', () => {
    let state = setupPlayingGame(2, 5000);
    const [p1, p2] = getOrderedIds(state) as [string, string];

    state.properties[1]!.ownerId = p1;
    state.properties[3]!.ownerId = p1;
    const chefName = getCurrentPlayer(state)!.name;
    const tile = getTile(1);

    expect(canBuildUpgrade(state, p1, 1).ok).toBe(true);
    state = buildUpgrade(state, p1, 1).state;
    expect(state.properties[1]!.level).toBe(1);
    expect(state.logs.at(-1)?.text).toBe(
      `${chefName} paid ₪${tile.houseCost} to the bank to build Pita Basta #1 on ${tile.name}.`,
    );

    // Cannot build level 2 on tile 1 while tile 3 is still level 0
    expect(canBuildUpgrade(state, p1, 1).ok).toBe(false);
    expect(canBuildUpgrade(state, p1, 3).ok).toBe(true);

    // Build both up to level 5 evenly
    state = buildUpgrade(state, p1, 3).state;
    for (let lvl = 2; lvl <= 5; lvl++) {
      state = buildUpgrade(state, p1, 1).state;
      state = buildUpgrade(state, p1, 3).state;
    }
    expect(state.properties[1]!.level).toBe(5);
    expect(state.properties[3]!.level).toBe(5);
    expect(calculateRent(state, 3, 5)).toBe(getTile(3).rent![5]);
    expect(canBuildUpgrade(state, p1, 1).reason).toContain('Shipudiya Palace');

    // Cannot sell tile 3 twice while tile 1 is higher; must sell evenly
    expect(canMortgage(state, p1, 1).ok).toBe(false);
    state = sellUpgrade(state, p1, 1).state;
    expect(state.logs.at(-1)?.text).toBe(
      `${chefName} received ₪${Math.floor(tile.houseCost! / 2)} from the bank for selling Shipudiya Palace on ${tile.name}.`,
    );
    expect(canSellUpgrade(state, p1, 1).ok).toBe(false);
    expect(canSellUpgrade(state, p1, 3).ok).toBe(true);

    // Sell all upgrades back to 0
    state = sellUpgrade(state, p1, 3).state;
    for (let i = 0; i < 4; i++) {
      state = sellUpgrade(state, p1, 1).state;
      state = sellUpgrade(state, p1, 3).state;
    }
    expect(state.properties[1]!.level).toBe(0);
    expect(state.properties[3]!.level).toBe(0);

    // Mortgage & unmortgage (+10% interest)
    const cashBeforeMortgage = state.players.find((p) => p.id === p1)!.cash;
    const mv = getTile(1).mortgageValue!;
    expect(canMortgage(state, p1, 1).ok).toBe(true);
    state = mortgageProperty(state, p1, 1).state;
    expect(state.properties[1]!.mortgaged).toBe(true);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(cashBeforeMortgage + mv);
    expect(state.logs.at(-1)?.text).toBe(
      `${chefName} received ₪${mv} from the bank for mortgaging ${tile.name}.`,
    );

    // Cannot build in mortgaged district
    expect(canBuildUpgrade(state, p1, 3).reason).toContain('mortgaged');

    expect(canUnmortgage(state, p1, 1).ok).toBe(true);
    state = unmortgageProperty(state, p1, 1).state;
    expect(state.properties[1]!.mortgaged).toBe(false);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(
      cashBeforeMortgage + mv - Math.ceil(mv * 1.1),
    );
    expect(state.logs.at(-1)?.text).toBe(
      `${chefName} paid ₪${Math.ceil(mv * 1.1)} to the bank to unmortgage ${tile.name}, including ₪${Math.ceil(mv * 0.1)} interest.`,
    );

    // Check error paths on build/sell/mortgage/unmortgage
    expect(buildUpgrade(state, p2, 1).error).toBeDefined();
    expect(sellUpgrade(state, p2, 1).error).toBeDefined();
    expect(mortgageProperty(state, p2, 1).error).toBeDefined();
    expect(unmortgageProperty(state, p2, 1).error).toBeDefined();
  });

  it('exercises ALL validation error guards across gameEngine functions', () => {
    const lobby = createInitialGameState('ERR', 'p1');
    lobby.players.push(createPlayer('p1', 'C1', 'chef-hat', false));
    lobby.players.push(createPlayer('p2', 'C2', 'pita-wrap', false));

    // Not playing guards
    expect(canBuildUpgrade(lobby, 'p1', 1).ok).toBe(false);
    expect(canSellUpgrade(lobby, 'p1', 1).ok).toBe(false);
    expect(canMortgage(lobby, 'p1', 1).ok).toBe(false);
    expect(canUnmortgage(lobby, 'p1', 1).ok).toBe(false);
    expect(rollDice(lobby, 'p1').error).toBe('Game is not in progress');
    expect(buyProperty(lobby, 'p1').error).toBe('Game is not in progress');
    expect(declineProperty(lobby, 'p1').error).toBe('Game is not in progress');
    expect(placeBid(lobby, 'p1', 10).error).toBe('No active auction');
    expect(passAuction(lobby, 'p1').error).toBe('No active auction');
    expect(resolveExpiredAuction(lobby).error).toBe('No active auction');
    expect(endTurn(lobby, 'p1').error).toBe('Game is not in progress');
    expect(payBail(lobby, 'p1').error).toBe('Game is not in progress');
    expect(useJailCard(lobby, 'p1').error).toBe('Game is not in progress');
    expect(
      proposeTrade(lobby, 'p1', {
        toPlayerId: 'p2',
        offeredCash: 0,
        requestedCash: 0,
        offeredProperties: [],
        requestedProperties: [],
        offeredJailCards: 0,
        requestedJailCards: 0,
      }).error,
    ).toBe('Game is not in progress');
    expect(respondTrade(lobby, 'p2', 't1', true).error).toBe('No active trade offer');
    expect(cancelTrade(lobby, 'p1', 't1').error).toBe('No active trade offer');
    expect(declareBankruptcy(lobby, 'p1').error).toBe('Game is not in progress');

    // Playing guards
    const state = setupPlayingGame(2);
    const [p1, p2] = getOrderedIds(state) as [string, string];
    state.properties[1]!.ownerId = p1;
    state.properties[3]!.ownerId = p1;
    state.properties[6]!.ownerId = p1;

    // Wrong turn
    expect(rollDice(state, p2).error).toBe('It is not your turn');
    expect(buyProperty(state, p2).error).toBe('It is not your turn');
    expect(declineProperty(state, p2).error).toBe('It is not your turn');
    expect(endTurn(state, p2).error).toBe('It is not your turn');
    expect(payBail(state, p2).error).toBe('It is not your turn');
    expect(useJailCard(state, p2).error).toBe('It is not your turn');
    expect(canBuildUpgrade(state, p2, 1).ok).toBe(false);
    expect(canSellUpgrade(state, p2, 1).ok).toBe(false);
    expect(canMortgage(state, p2, 1).ok).toBe(false);
    expect(canUnmortgage(state, p2, 1).ok).toBe(false);

    // Wrong phase in preRoll
    expect(buyProperty(state, p1).error).toBe('No property awaiting purchase');
    expect(declineProperty(state, p1).error).toBe('No property awaiting decision');
    expect(endTurn(state, p1).error).toBe('Cannot end turn in the current phase');
    expect(payBail(state, p1).error).toBe('You are not in Misrad HaBriut');
    expect(useJailCard(state, p1).error).toBe('You are not in Misrad HaBriut');

    // Jail guards with low cash / no cards
    const pl1 = state.players.find((p) => p.id === p1)!;
    pl1.inJail = true;
    pl1.cash = 10;
    expect(payBail(state, p1).error).toContain('bail');
    expect(useJailCard(state, p1).error).toContain('Clean Audit Passes');
    pl1.inJail = false;
    pl1.cash = 1500;

    // Property ownership / type / cash guards
    expect(canBuildUpgrade(state, p1, 0).ok).toBe(false); // non-property
    expect(canBuildUpgrade(state, p1, 8).ok).toBe(false); // not owned
    expect(canBuildUpgrade(state, p1, 6).ok).toBe(false); // incomplete group
    pl1.cash = 10;
    expect(canBuildUpgrade(state, p1, 1).reason).toContain('₪50');
    pl1.cash = 1500;

    expect(canSellUpgrade(state, p1, 0).ok).toBe(false); // non-property
    expect(canSellUpgrade(state, p1, 8).ok).toBe(false); // not owned
    expect(canSellUpgrade(state, p1, 1).ok).toBe(false); // level 0

    expect(canMortgage(state, p1, 8).ok).toBe(false); // not owned
    state.properties[1]!.mortgaged = true;
    expect(canMortgage(state, p1, 1).ok).toBe(false); // already mortgaged
    expect(canUnmortgage(state, p1, 8).ok).toBe(false); // not owned
    expect(canUnmortgage(state, p1, 3).ok).toBe(false); // not mortgaged
    pl1.cash = 5;
    expect(canUnmortgage(state, p1, 1).reason).toContain('₪');
    pl1.cash = 1500;
    state.properties[1]!.mortgaged = false;

    // Bankrupt player checks on can* helpers & netWorth
    pl1.bankrupt = true;
    expect(getPlayerNetWorth(state, 'missing')).toBe(0);
    expect(getPlayerNetWorth(state, p1)).toBe(0);
    expect(canBuildUpgrade(state, p1, 1).ok).toBe(false);
    expect(canSellUpgrade(state, p1, 1).ok).toBe(false);
    expect(canMortgage(state, p1, 1).ok).toBe(false);
    expect(canUnmortgage(state, p1, 1).ok).toBe(false);
    expect(declareBankruptcy(state, p1).error).toBe('Player is already bankrupt');
    pl1.bankrupt = false;
    expect(declareBankruptcy(state, p2).error).toBe('Cannot declare bankruptcy right now');

    // Wrong phase for rollDice / build / unmortgage / payBail / useJailCard
    state.phase = 'awaitingBuyDecision';
    state.pendingTileIndex = 8;
    expect(rollDice(state, p1).error).toBe('Cannot roll dice in the current phase');
    expect(canBuildUpgrade(state, p1, 1).ok).toBe(false);
    expect(canUnmortgage(state, p1, 1).ok).toBe(false);
    expect(payBail(state, p1).error).toBe('Can only pay bail before rolling');
    expect(useJailCard(state, p1).error).toBe('Can only use Clean Audit Pass before rolling');

    // buyProperty insufficient funds & already owned
    pl1.cash = 1;
    expect(buyProperty(state, p1).error).toContain('Insufficient funds');
    pl1.cash = 1500;
    state.properties[8]!.ownerId = p2;
    expect(buyProperty(state, p1).error).toBe('Property is not available');
  });

  it('runs live auction flow (bids, passes, errors, 0-bid expiry, auto-win) and auction expiry', () => {
    let state = setupPlayingGame(3);
    const [a1, a2, a3] = getOrderedIds(state) as [string, string, string];
    state.players.find((p) => p.id === a1)!.position = 39;
    state = rollDice(state, a1, [1, 1]).state; // lands on tile 1
    expect(state.phase).toBe('awaitingBuyDecision');
    expect(state.pendingTileIndex).toBe(1);

    const now = 1_000_000;
    state = declineProperty(state, a1, now).state;
    expect(state.phase).toBe('auction');
    expect(state.auction?.tileIndex).toBe(1);

    // Bid & pass validations
    expect(placeBid(state, 'missing', 10, now).error).toBe('Player cannot bid');
    expect(placeBid(state, a2, 0, now).error).toContain('positive');
    expect(placeBid(state, a2, 10.5, now).error).toContain('positive');
    expect(placeBid(state, a2, 99999, now).error).toContain('exceeds');
    expect(passAuction(state, 'missing', now).error).toBe('Player cannot pass');
    expect(resolveExpiredAuction(state, now + 100).error).toBe('Auction has not expired yet');

    // Bids and passes
    state = placeBid(state, a2, 40, now + 100).state;
    const firstBid = state.logs.at(-1)!;
    expect(firstBid.tone).toBe('info');
    expect(firstBid.text).toBe(
      `${state.players.find((p) => p.id === a2)!.name} bid ₪40 on ${getTile(1).name} (nothing charged yet).`,
    );
    expect(cashOf(state, a2)).toBe(DEFAULT_STARTING_CASH);
    expect(placeBid(state, a3, 40, now + 150).error).toContain('exceed');
    expect(passAuction(state, a2, now + 160).error).toBe('Highest bidder cannot pass');

    state = placeBid(state, a3, 75, now + 200).state;
    state = passAuction(state, a1, now + 300).state;
    expect(placeBid(state, a1, 100, now + 310).error).toContain('already passed');
    state = passAuction(state, a2, now + 400).state;

    // Only a3 remains and is highest bidder -> auction finalizes immediately!
    expect(state.phase).toBe('postRoll');
    expect(state.auction).toBeNull();
    expect(state.properties[1]!.ownerId).toBe(a3);
    expect(state.players.find((p) => p.id === a3)!.cash).toBe(DEFAULT_STARTING_CASH - 75);
    expect(state.logs.at(-1)?.text).toBe(
      `${state.players.find((p) => p.id === a3)!.name} paid ₪75 to the bank to buy ${getTile(1).name} at auction.`,
    );
    expect(cashOf(state, a2)).toBe(DEFAULT_STARTING_CASH);

    // Test 2-player auto-win on first bid after other player passed
    let stateAuto = setupPlayingGame(2);
    const [x1, x2] = getOrderedIds(stateAuto) as [string, string];
    stateAuto = rollDice(stateAuto, x1, [1, 2]).state; // tile 3
    stateAuto = declineProperty(stateAuto, x1, 1000).state;
    stateAuto = passAuction(stateAuto, x2, 1050).state;
    stateAuto = placeBid(stateAuto, x1, 30, 1100).state;
    expect(stateAuto.phase).toBe('postRoll');
    expect(stateAuto.properties[3]!.ownerId).toBe(x1);

    // Test all pass with 0 bids -> remains unowned
    let stateNoBids = setupPlayingGame(2);
    const [n1, n2] = getOrderedIds(stateNoBids) as [string, string];
    stateNoBids = rollDice(stateNoBids, n1, [1, 2]).state;
    stateNoBids = declineProperty(stateNoBids, n1, 1000).state;
    stateNoBids = passAuction(stateNoBids, n1, 1050).state;
    stateNoBids = passAuction(stateNoBids, n2, 1100).state;
    expect(stateNoBids.phase).toBe('postRoll');
    expect(stateNoBids.properties[3]!.ownerId).toBeNull();

    // Test resolveExpiredAuction with bid and without bid
    let state2 = setupPlayingGame(2);
    const [b1, b2] = getOrderedIds(state2) as [string, string];
    state2 = rollDice(state2, b1, [1, 2]).state; // tile 3
    state2 = declineProperty(state2, b1, 1000).state;
    state2 = placeBid(state2, b2, 55, 1100).state;
    const expiry = state2.auction!.endsAt + 10;
    const insolventBidder = structuredClone(state2);
    insolventBidder.players.find((p) => p.id === b2)!.cash = 20;
    const unsold = resolveExpiredAuction(insolventBidder, expiry).state;
    expect(cashOf(unsold, b2)).toBe(20);
    expect(unsold.logs.at(-1)?.text).toBe(
      `Auction for ${getTile(3).name} ended without a sale. The winning bid of ₪55 was not charged.`,
    );
    state2 = resolveExpiredAuction(state2, expiry).state;
    expect(state2.phase).toBe('postRoll');
    expect(state2.properties[3]!.ownerId).toBe(b2);

    let state3 = setupPlayingGame(2);
    const [c1] = getOrderedIds(state3) as [string, string];
    state3 = rollDice(state3, c1, [1, 2]).state;
    state3 = declineProperty(state3, c1, 1000).state;
    state3 = resolveExpiredAuction(state3, 1000 + AUCTION_DURATION_MS + 10).state;
    expect(state3.phase).toBe('postRoll');
    expect(state3.properties[3]!.ownerId).toBeNull();
  });

  it('executes trading proposals, validation guards, cancellation, and debt settlement via trade', () => {
    let state = setupPlayingGame(2);
    const [p1, p2] = getOrderedIds(state) as [string, string];

    state.properties[1]!.ownerId = p1;
    state.properties[3]!.ownerId = p1;
    state.properties[6]!.ownerId = p2;
    state.players.find((p) => p.id === p1)!.getOutOfJailCards = 1;

    // Trade proposal validation errors
    const baseOffer = {
      toPlayerId: p2,
      offeredCash: 100,
      requestedCash: 0,
      offeredProperties: [1],
      requestedProperties: [6],
      offeredJailCards: 1,
      requestedJailCards: 0,
    };
    expect(proposeTrade(state, 'missing', baseOffer).error).toBe('Invalid trade sender');
    expect(proposeTrade(state, p1, { ...baseOffer, toPlayerId: p1 }).error).toBe(
      'Invalid trade recipient',
    );
    expect(proposeTrade(state, p1, { ...baseOffer, offeredCash: -1 }).error).toContain('negative');
    expect(proposeTrade(state, p1, { ...baseOffer, offeredCash: 9999 }).error).toContain(
      'Offered cash',
    );
    expect(proposeTrade(state, p1, { ...baseOffer, requestedCash: 9999 }).error).toContain(
      'Requested cash',
    );
    expect(proposeTrade(state, p1, { ...baseOffer, offeredJailCards: 5 }).error).toContain(
      'Not enough',
    );
    expect(proposeTrade(state, p1, { ...baseOffer, requestedJailCards: 5 }).error).toContain(
      'Recipient',
    );
    expect(proposeTrade(state, p1, { ...baseOffer, offeredProperties: [1, 1] }).error).toContain(
      'Duplicate',
    );
    expect(proposeTrade(state, p1, { ...baseOffer, offeredProperties: [6] }).error).toContain(
      'does not own',
    );
    expect(proposeTrade(state, p1, { ...baseOffer, requestedProperties: [1] }).error).toContain(
      'does not own',
    );

    // Cannot trade property in group with upgrades
    state.properties[1]!.level = 1;
    expect(proposeTrade(state, p1, baseOffer).error).toContain('Sell all upgrades');
    state.properties[1]!.level = 0;

    // Propose & cancel
    state = proposeTrade(state, p1, baseOffer).state;
    const tradeId = state.activeTrade!.id;
    expect(proposeTrade(state, p1, baseOffer).error).toBe('A trade offer is already active');
    expect(cancelTrade(state, p1, 'wrong-id').error).toBe('Trade ID mismatch');
    expect(cancelTrade(state, p2, tradeId).error).toBe('Only the trade proposer can cancel');
    state = cancelTrade(state, p1, tradeId).state;
    expect(state.activeTrade).toBeNull();

    // Propose & decline
    state = proposeTrade(state, p1, baseOffer).state;
    const declinedId = state.activeTrade!.id;
    expect(respondTrade(state, p2, 'wrong', true).error).toBe('Trade ID mismatch');
    expect(respondTrade(state, p1, declinedId, true).error).toBe(
      'Only the trade recipient can respond',
    );
    state = respondTrade(state, p2, declinedId, false).state;
    expect(state.activeTrade).toBeNull();
    expect(state.properties[1]!.ownerId).toBe(p1);

    // Propose & test stale-offer checks on respondTrade
    state = proposeTrade(state, p1, {
      ...baseOffer,
      requestedCash: 25,
    }).state;
    const staleId = state.activeTrade!.id;

    const brokenCash = structuredClone(state);
    brokenCash.players.find((p) => p.id === p1)!.cash = 10;
    expect(respondTrade(brokenCash, p2, staleId, true).error).toContain('enough cash');

    const brokenCards = structuredClone(state);
    brokenCards.players.find((p) => p.id === p1)!.getOutOfJailCards = 0;
    expect(respondTrade(brokenCards, p2, staleId, true).error).toContain('Clean Audit Passes');

    const brokenFromProp = structuredClone(state);
    brokenFromProp.properties[1]!.ownerId = null;
    expect(respondTrade(brokenFromProp, p2, staleId, true).error).toContain('does not own');

    const brokenToProp = structuredClone(state);
    brokenToProp.properties[6]!.ownerId = null;
    expect(respondTrade(brokenToProp, p2, staleId, true).error).toContain('does not own');

    const brokenParticipant = structuredClone(state);
    brokenParticipant.players.find((p) => p.id === p1)!.bankrupt = true;
    expect(respondTrade(brokenParticipant, p2, staleId, true).error).toContain('no longer active');

    // Accept valid trade
    state = respondTrade(state, p2, staleId, true).state;
    expect(state.activeTrade).toBeNull();
    expect(state.properties[1]!.ownerId).toBe(p2);
    expect(state.properties[6]!.ownerId).toBe(p1);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(DEFAULT_STARTING_CASH - 100 + 25);
    expect(state.players.find((p) => p.id === p2)!.cash).toBe(DEFAULT_STARTING_CASH + 100 - 25);
    expect(state.players.find((p) => p.id === p1)!.getOutOfJailCards).toBe(0);
    expect(state.players.find((p) => p.id === p2)!.getOutOfJailCards).toBe(1);
    const senderName = state.players.find((p) => p.id === p1)!.name;
    const recipientName = state.players.find((p) => p.id === p2)!.name;
    expect(state.logs.at(-1)?.text).toBe(
      `${senderName} and ${recipientName} completed a trade. ${senderName} paid ₪100 to ${recipientName}; ${recipientName} paid ₪25 to ${senderName}.`,
    );

    state = proposeTrade(state, p1, {
      ...baseOffer,
      offeredCash: 0,
      offeredJailCards: 0,
      offeredProperties: [6],
      requestedProperties: [1],
    }).state;
    state = respondTrade(state, p2, state.activeTrade!.id, true).state;
    expect(state.logs.at(-1)?.text).toBe(
      `${senderName} and ${recipientName} completed a trade. No cash changed hands.`,
    );
  });

  it('handles debt settlement (mortgage, sellUpgrade, bank debt, tax debt) and bankruptcy (bank & creditor, 2p & 3p)', () => {
    // 1) Debt settled by mortgaging
    let state = setupPlayingGame(2);
    const [p1, p2] = getOrderedIds(state) as [string, string];
    state.properties[37]!.ownerId = p2;
    state.properties[39]!.ownerId = p2;
    state.properties[39]!.level = 5;

    const player1 = state.players.find((p) => p.id === p1)!;
    player1.cash = 792;
    player1.position = 35;
    state.properties[15]!.ownerId = p1;

    state = rollDice(state, p1, [2, 2]).state; // tile 39 nominal rent 2000 softens to 842.
    expect(state.phase).toBe('debt');
    expect(state.debt?.amountOwed).toBe(842);
    expect(state.debt?.creditorId).toBe(p2);
    const ownerName = state.players.find((p) => p.id === p2)!.name;
    expect(cashOf(state, p1)).toBe(792);
    expect(cashOf(state, p2)).toBe(DEFAULT_STARTING_CASH);
    expect(state.logs.at(-1)?.text).toBe(
      `${player1.name} owes ₪842 to ${ownerName} (Rent for ${getTile(39).name}). No cash paid yet; funds must be raised.`,
    );

    // trySettleDebt returns false when cash is still too low
    expect(trySettleDebt(state, [])).toBe(false);

    state = mortgageProperty(state, p1, 15).state;
    expect(state.debt).toBeNull();
    expect(state.phase).toBe('postRoll');
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(50);
    expect(cashOf(state, p2)).toBe(DEFAULT_STARTING_CASH + 842);
    expect(state.logs.at(-1)?.text).toBe(
      `${player1.name} settled a debt of ₪842 to ${ownerName} (Rent for ${getTile(39).name}).`,
    );

    // trySettleDebt returns false when not in debt phase
    expect(trySettleDebt(state, [])).toBe(false);

    // 2) Tax debt settled by selling upgrade (adds to freeParkingPot)
    let taxState = setupPlayingGame(2);
    const [t1] = getOrderedIds(taxState) as [string, string];
    taxState.properties[1]!.ownerId = t1;
    taxState.properties[3]!.ownerId = t1;
    taxState.properties[1]!.level = 1;
    taxState.players.find((p) => p.id === t1)!.cash = 180;
    taxState.players.find((p) => p.id === t1)!.position = 0;
    taxState = rollDice(taxState, t1, [1, 3]).state; // tile 4 tax 200
    expect(taxState.phase).toBe('debt');
    taxState = sellUpgrade(taxState, t1, 1).state;
    expect(taxState.phase).toBe('postRoll');
    expect(taxState.freeParkingPot).toBe(200);

    // 3) Bankruptcy to creditor transfers assets & triggers gameWon
    let state2 = setupPlayingGame(2);
    const [b1, b2] = getOrderedIds(state2) as [string, string];
    state2.properties[37]!.ownerId = b2;
    state2.properties[39]!.ownerId = b2;
    state2.properties[39]!.level = 5;
    state2.properties[1]!.ownerId = b1;
    state2.properties[6]!.ownerId = b1;
    state2.properties[6]!.mortgaged = true;
    state2.players.find((p) => p.id === b1)!.cash = 100;
    state2.players.find((p) => p.id === b1)!.position = 36;

    state2 = rollDice(state2, b1, [1, 2]).state;
    const bankruptName = getCurrentPlayer(state2)!.name;
    const creditor = state2.players.find((p) => p.id === b2)!;
    const emptyBankrupt = structuredClone(state2);
    emptyBankrupt.players.find((p) => p.id === b1)!.cash = 0;
    const emptyResult = declareBankruptcy(emptyBankrupt, b1).state;
    expect(cashOf(emptyResult, b2)).toBe(creditor.cash);
    expect(emptyResult.logs.filter(({ tone }) => tone === 'danger').at(-1)?.text).toBe(
      `${bankruptName} went bankrupt. No cash remained to transfer to ${creditor.name}.`,
    );
    const res = declareBankruptcy(state2, b1);
    state2 = res.state;
    expect(state2.players.find((p) => p.id === b1)!.bankrupt).toBe(true);
    expect(state2.properties[1]!.ownerId).toBe(b2);
    expect(cashOf(state2, b1)).toBe(0);
    expect(cashOf(state2, b2)).toBe(creditor.cash + 100);
    expect(state2.logs.filter(({ tone }) => tone === 'danger').at(-1)?.text).toBe(
      `${bankruptName} went bankrupt. ₪100 in remaining cash went to ${creditor.name}.`,
    );
    expect(state2.status).toBe('finished');
    expect(state2.winnerId).toBe(b2);
    expect(res.events.some((e) => e.type === 'gameWon')).toBe(true);
    expect(getPlayerNetWorth(state2, b2)).toBeGreaterThan(0);

    // 4) Bankruptcy to bank in 3-player game clears properties, activeTrade, and advances turn
    let state3 = setupPlayingGame(3);
    const [c1, c2, c3] = getOrderedIds(state3) as [string, string, string];
    state3.properties[1]!.ownerId = c1;
    state3.properties[3]!.ownerId = c1;
    state3.properties[1]!.level = 1;
    state3.properties[3]!.level = 1;
    state3 = proposeTrade(state3, c1, {
      toPlayerId: c2,
      offeredCash: 10,
      requestedCash: 0,
      offeredProperties: [],
      requestedProperties: [],
      offeredJailCards: 0,
      requestedJailCards: 0,
    }).state;
    const res3 = declareBankruptcy(state3, c1);
    expect(res3.state.status).toBe('playing');
    expect(res3.state.activeTrade).toBeNull();
    expect(res3.state.properties[1]!.ownerId).toBeNull();
    expect(res3.state.properties[1]!.level).toBe(0);
    expect(cashOf(res3.state, c1)).toBe(0);
    expect(res3.state.logs.filter(({ tone }) => tone === 'danger').at(-1)?.text).toBe(
      `${getCurrentPlayer(state3)!.name} went bankrupt. ₪${DEFAULT_STARTING_CASH} in remaining cash was removed from play.`,
    );
    expect([c2, c3]).toContain(getCurrentPlayer(res3.state)!.id);

    // 5) endTurn skips a bankrupt player in a 3-player game
    let stateSkip = setupPlayingGame(3);
    const [s1, s2, s3] = getOrderedIds(stateSkip) as [string, string, string];
    stateSkip.players.find((p) => p.id === s2)!.bankrupt = true;
    stateSkip.phase = 'postRoll';
    stateSkip = endTurn(stateSkip, s1).state;
    expect(getCurrentPlayer(stateSkip)!.id).toBe(s3);
  });

  it('collects taxes into Free Amba & Chips Pot and awards pot when landing on tile 20', () => {
    let state = setupPlayingGame(2);
    const p1 = getCurrentPlayer(state)!.id;
    const player1 = state.players.find((p) => p.id === p1)!;

    // Land on tile 4 (tax ₪200)
    player1.position = 0;
    state = rollDice(state, p1, [1, 3]).state;
    expect(state.freeParkingPot).toBe(200);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(DEFAULT_STARTING_CASH - 200);

    // Move to 17 and roll 3 -> Free Amba & Chips (tile 20)
    state.players.find((p) => p.id === p1)!.position = 17;
    state.phase = 'preRoll';
    state = rollDice(state, p1, [1, 2]).state;
    expect(state.players.find((p) => p.id === p1)!.position).toBe(FREE_PARKING_TILE_INDEX);
    expect(state.freeParkingPot).toBe(0);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(DEFAULT_STARTING_CASH);
    expect(state.logs.at(-1)?.text).toBe(
      `${player1.name} scooped ₪200 from the Free Amba & Chips Pot!`,
    );

    // Landing on tile 20 when pot is 0 still goes to postRoll
    state.players.find((p) => p.id === p1)!.position = 17;
    state.phase = 'preRoll';
    state = rollDice(state, p1, [1, 2]).state;
    expect(state.phase).toBe('postRoll');
  });

  it('resolves all Chance & Community CardEffect kinds deterministically plus random draws', () => {
    const makeCard = (deck: 'chance' | 'community', effect: GameCard['effect']): GameCard => ({
      id: `test-${effect.kind}`,
      deck,
      title: `Test ${effect.kind}`,
      description: 'Test card',
      effect,
    });

    // Random chance & community draws (no forcedCard)
    let randState = setupPlayingGame(2);
    let rId = getCurrentPlayer(randState)!.id;
    randState.players.find((p) => p.id === rId)!.position = 4;
    randState = rollDice(randState, rId, [1, 2]).state; // tile 7 (chance)
    expect(randState.lastCard?.card.deck).toBe('chance');

    randState = setupPlayingGame(2);
    rId = getCurrentPlayer(randState)!.id;
    randState.players.find((p) => p.id === rId)!.position = 0;
    randState = rollDice(randState, rId, [1, 1]).state; // tile 2 (community)
    expect(randState.lastCard?.card.deck).toBe('community');

    // 1. money positive & negative (paid & debt)
    let s = setupPlayingGame(2);
    let p1 = getCurrentPlayer(s)!.id;
    const cardDrawer = getCurrentPlayer(s)!.name;
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(s, p1, [1, 2], makeCard('chance', { kind: 'money', amount: 150 })).state;
    expect(s.players.find((p) => p.id === p1)!.cash).toBe(DEFAULT_STARTING_CASH + 150);
    expect(s.logs.at(-1)?.text).toBe(`${cardDrawer} received ₪150 from the bank ("Test money").`);

    s.phase = 'preRoll';
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(s, p1, [1, 2], makeCard('chance', { kind: 'money', amount: -50 })).state;
    expect(s.players.find((p) => p.id === p1)!.cash).toBe(DEFAULT_STARTING_CASH + 100);
    expect(s.logs.at(-1)?.text).toBe(`${cardDrawer} paid ₪50 to the bank (Test money).`);

    s.phase = 'preRoll';
    s.players.find((p) => p.id === p1)!.position = 4;
    s.players.find((p) => p.id === p1)!.cash = 10;
    s = rollDice(s, p1, [1, 2], makeCard('chance', { kind: 'money', amount: -50 })).state;
    expect(s.phase).toBe('debt');

    // 2. moveTo (passGo false, passGo true wrap-around)
    s = setupPlayingGame(2);
    p1 = getCurrentPlayer(s)!.id;
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(
      s,
      p1,
      [1, 2],
      makeCard('chance', { kind: 'moveTo', tileIndex: 0, passGo: true }),
    ).state;
    expect(s.players.find((p) => p.id === p1)!.position).toBe(0);
    expect(s.players.find((p) => p.id === p1)!.cash).toBe(DEFAULT_STARTING_CASH + PASS_GO_BONUS);

    s.phase = 'preRoll';
    s.players.find((p) => p.id === p1)!.position = 0;
    s = rollDice(s, p1, [1, 1], makeCard('community', { kind: 'moveTo', tileIndex: 5 })).state;
    expect(s.players.find((p) => p.id === p1)!.position).toBe(5);

    // 3. moveRelative (+4 and -3)
    s = setupPlayingGame(2);
    p1 = getCurrentPlayer(s)!.id;
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(s, p1, [1, 2], makeCard('chance', { kind: 'moveRelative', delta: -3 })).state;
    expect(s.players.find((p) => p.id === p1)!.position).toBe(4); // tax tile

    s = setupPlayingGame(2);
    p1 = getCurrentPlayer(s)!.id;
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(s, p1, [1, 2], makeCard('chance', { kind: 'moveRelative', delta: 4 })).state;
    expect(s.players.find((p) => p.id === p1)!.position).toBe(11);

    // 4. nearest hub & utility (owned by other -> 2x / 10x rent)
    s = setupPlayingGame(2);
    const [n1, n2] = getOrderedIds(s) as [string, string];
    s.properties[15]!.ownerId = n2;
    s.properties[12]!.ownerId = n2;
    s.players.find((p) => p.id === n1)!.position = 4;
    s = rollDice(
      s,
      n1,
      [1, 2],
      makeCard('chance', { kind: 'nearest', targetType: 'hub', rentMultiplier: 2 }),
    ).state;
    expect(s.players.find((p) => p.id === n1)!.position).toBe(15);
    expect(s.players.find((p) => p.id === n1)!.cash).toBe(DEFAULT_STARTING_CASH - 50);

    s.phase = 'preRoll';
    s.players.find((p) => p.id === n1)!.position = 4;
    s = rollDice(
      s,
      n1,
      [1, 2],
      makeCard('chance', { kind: 'nearest', targetType: 'utility', rentMultiplier: 10 }),
    ).state;
    expect(s.players.find((p) => p.id === n1)!.position).toBe(12);
    expect(s.players.find((p) => p.id === n1)!.cash).toBe(DEFAULT_STARTING_CASH - 50 - 30);

    // 5. goToJail & getOutOfJailFree
    s = setupPlayingGame(2);
    p1 = getCurrentPlayer(s)!.id;
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(s, p1, [1, 2], makeCard('chance', { kind: 'goToJail' })).state;
    expect(s.players.find((p) => p.id === p1)!.inJail).toBe(true);

    s = setupPlayingGame(2);
    p1 = getCurrentPlayer(s)!.id;
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(s, p1, [1, 2], makeCard('chance', { kind: 'getOutOfJailFree' })).state;
    expect(s.players.find((p) => p.id === p1)!.getOutOfJailCards).toBe(1);

    // 6. repairs (0 buildings, stands + flagship paid, repairs debt)
    s = setupPlayingGame(2);
    p1 = getCurrentPlayer(s)!.id;
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(
      s,
      p1,
      [1, 2],
      makeCard('chance', { kind: 'repairs', perStand: 25, perFlagship: 100 }),
    ).state;
    expect(s.phase).toBe('postRoll');

    s.properties[1]!.ownerId = p1;
    s.properties[1]!.level = 2;
    s.properties[3]!.ownerId = p1;
    s.properties[3]!.level = 5;
    s.phase = 'preRoll';
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(
      s,
      p1,
      [1, 2],
      makeCard('chance', { kind: 'repairs', perStand: 25, perFlagship: 100 }),
    ).state;
    expect(s.players.find((p) => p.id === p1)!.cash).toBe(DEFAULT_STARTING_CASH - 150);
    expect(s.logs.at(-1)?.text).toContain('paid ₪150 to the bank (Repairs: "Test repairs")');

    s.phase = 'preRoll';
    s.players.find((p) => p.id === p1)!.cash = 10;
    s.players.find((p) => p.id === p1)!.position = 4;
    s = rollDice(
      s,
      p1,
      [1, 2],
      makeCard('chance', { kind: 'repairs', perStand: 25, perFlagship: 100 }),
    ).state;
    expect(s.phase).toBe('debt');

    // 7. payEachPlayer (paid & debt) & collectFromEachPlayer
    s = setupPlayingGame(3);
    const [e1, e2, e3] = getOrderedIds(s) as [string, string, string];
    const payerName = getCurrentPlayer(s)!.name;
    const otherChefs = s.players.filter((p) => p.id !== e1).map((p) => p.name);
    s.players.find((p) => p.id === e1)!.position = 4;
    s = rollDice(s, e1, [1, 2], makeCard('chance', { kind: 'payEachPlayer', amount: 50 })).state;
    expect(cashOf(s, e1)).toBe(DEFAULT_STARTING_CASH - 100);
    expect(cashOf(s, e2)).toBe(DEFAULT_STARTING_CASH + 50);
    expect(cashOf(s, e3)).toBe(DEFAULT_STARTING_CASH + 50);
    expect(s.logs.at(-1)?.text).toBe(
      `${payerName} paid ₪50 each to ${otherChefs.join(', ')} (₪100 total for "Test payEachPlayer").`,
    );

    s.phase = 'preRoll';
    s.players.find((p) => p.id === e1)!.cash = 10;
    s.players.find((p) => p.id === e1)!.position = 4;
    s = rollDice(s, e1, [1, 2], makeCard('chance', { kind: 'payEachPlayer', amount: 50 })).state;
    expect(s.phase).toBe('debt');
    expect(cashOf(s, e1)).toBe(10);
    expect(s.debt?.creditorId).toBeNull();
    expect(s.logs.at(-1)?.text).toBe(
      `${payerName} owes ₪100 to the bank (Test payEachPlayer). No cash paid yet; funds must be raised.`,
    );
    s.players.find((p) => p.id === e1)!.cash = 100;
    expect(trySettleDebt(s, [])).toBe(true);
    expect(cashOf(s, e1)).toBe(0);
    expect(cashOf(s, e2)).toBe(DEFAULT_STARTING_CASH + 50);
    expect(cashOf(s, e3)).toBe(DEFAULT_STARTING_CASH + 50);
    expect(s.logs.at(-1)?.text).toBe(
      `${payerName} settled a debt of ₪100 to the bank (Test payEachPlayer).`,
    );

    s = setupPlayingGame(4);
    const collector = getCurrentPlayer(s)!;
    const f1 = collector.id;
    const [partialPayer, fullPayer, brokeChef] = s.players.filter((p) => p.id !== f1);
    s.players.find((p) => p.id === f1)!.position = 0;
    partialPayer.cash = 30;
    fullPayer.cash = 50;
    brokeChef.cash = 0;
    s = rollDice(
      s,
      f1,
      [1, 1],
      makeCard('community', { kind: 'collectFromEachPlayer', amount: 50 }),
    ).state;
    expect(cashOf(s, f1)).toBe(DEFAULT_STARTING_CASH + 80);
    expect(cashOf(s, partialPayer.id)).toBe(0);
    expect(cashOf(s, fullPayer.id)).toBe(0);
    expect(cashOf(s, brokeChef.id)).toBe(0);
    expect(s.logs.at(-1)?.text).toBe(
      `${collector.name} collected ₪80 total for "Test collectFromEachPlayer": ₪30 from ${partialPayer.name}; ₪50 from ${fullPayer.name}.`,
    );
    s.phase = 'preRoll';
    s.players.find((p) => p.id === f1)!.position = 0;
    s = rollDice(
      s,
      f1,
      [1, 1],
      makeCard('community', { kind: 'collectFromEachPlayer', amount: 50 }),
    ).state;
    expect(s.logs.at(-1)).toMatchObject({
      text: `${collector.name} collected no cash for "Test collectFromEachPlayer".`,
      tone: 'info',
    });

    // 8. Landing on a self-owned or mortgaged property charges no rent.
    s = setupPlayingGame(2);
    p1 = getCurrentPlayer(s)!.id;
    s.properties[1]!.ownerId = p1;
    s.properties[3]!.ownerId = getOrderedIds(s)[1]!;
    s.properties[3]!.mortgaged = true;
    s.players.find((p) => p.id === p1)!.position = 38;
    s = rollDice(s, p1, [1, 2]).state;
    expect(s.phase).toBe('postRoll');
    expect(cashOf(s, p1)).toBe(DEFAULT_STARTING_CASH + PASS_GO_BONUS);
    s.players.find((p) => p.id === p1)!.position = 0;
    s.phase = 'preRoll';
    s = rollDice(s, p1, [1, 2]).state;
    expect(s.phase).toBe('postRoll');
    expect(cashOf(s, p1)).toBe(DEFAULT_STARTING_CASH + PASS_GO_BONUS);
  });

  it('chooseBotAction produces valid decisions across ALL phases and edge cases', () => {
    const lobby = createInitialGameState('BOTS', 'bot1', { roguelikeMode: false });
    expect(chooseBotAction(lobby, 'bot1')).toBeNull();

    lobby.players.push(createPlayer('bot1', 'Chef Eyal', 'chef-hat', true));
    lobby.players.push(createPlayer('bot2', 'Savta Ruthi', 'shawarma-spit', true));
    let state = startGame(lobby, 'bot1').state;

    const [bot1, bot2] = getOrderedIds(state) as [string, string];
    expect(chooseBotAction(state, 'missing')).toBeNull();
    expect(chooseBotAction(state, bot2)).toBeNull(); // not bot2's turn

    // 1. Incoming trade: accept favorable deal (with monopoly completion & mortgaged prop), decline bad deal (non-monopoly)
    state.properties[1]!.ownerId = bot1;
    state.properties[3]!.ownerId = bot2;
    state.properties[3]!.mortgaged = true;
    state.properties[11]!.ownerId = bot2;
    state = proposeTrade(state, bot1, {
      toPlayerId: bot2,
      offeredCash: 500,
      requestedCash: 0,
      offeredProperties: [1],
      requestedProperties: [3],
      offeredJailCards: 0,
      requestedJailCards: 0,
    }).state;
    expect(chooseBotAction(state, bot2)).toEqual({
      type: 'respondTrade',
      tradeId: state.activeTrade!.id,
      accept: true,
    });
    state = cancelTrade(state, bot1, state.activeTrade!.id).state;

    state = proposeTrade(state, bot1, {
      toPlayerId: bot2,
      offeredCash: 0,
      requestedCash: 500,
      offeredProperties: [],
      requestedProperties: [11],
      offeredJailCards: 0,
      requestedJailCards: 0,
    }).state;
    expect(chooseBotAction(state, bot2)).toEqual({
      type: 'respondTrade',
      tradeId: state.activeTrade!.id,
      accept: false,
    });
    state = cancelTrade(state, bot1, state.activeTrade!.id).state;

    // 2. preRoll in jail (card -> payBail -> low-cash rollDice), plus buildUpgrade -> normal rollDice
    const b1 = state.players.find((p) => p.id === bot1)!;
    b1.inJail = true;
    b1.getOutOfJailCards = 1;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'useJailCard' });
    b1.getOutOfJailCards = 0;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'payBail' });
    b1.cash = 100;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'rollDice' });
    b1.inJail = false;
    b1.cash = 1500;

    state.properties[1]!.ownerId = bot1;
    state.properties[3]!.ownerId = bot1;
    state.properties[3]!.mortgaged = false;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'buildUpgrade', tileIndex: 1 });
    state.properties[3]!.mortgaged = true; // high cash (>350) but cannot build due to mortgage
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'rollDice' });
    state.properties[3]!.mortgaged = false;
    b1.cash = 200;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'rollDice' });
    b1.cash = 1500;

    // 3. awaitingBuyDecision (buy vs decline)
    state.players.find((p) => p.id === bot1)!.position = 0;
    state = rollDice(state, bot1, [1, 2]).state; // tile 3 already owned -> postRoll
    // Test unowned tile 6
    state.phase = 'preRoll';
    state.players.find((p) => p.id === bot1)!.position = 4;
    state = rollDice(state, bot1, [1, 1]).state; // tile 6 ($100)
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'buyProperty' });
    state.players.find((p) => p.id === bot1)!.cash = 10;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'declineProperty' });

    // 4. Auction phase: placeBid (with monopoly bonus), already highestBidder -> null, passed -> null, passAuction
    state.players.find((p) => p.id === bot1)!.cash = 1000;
    state = declineProperty(state, bot1).state;
    state.properties[8]!.ownerId = bot2;
    state.properties[9]!.ownerId = bot2;
    expect(chooseBotAction(state, bot2)?.type).toBe('placeBid');
    state = placeBid(state, bot2, 50).state;
    expect(chooseBotAction(state, bot2)).toBeNull(); // highestBidder
    state = placeBid(state, bot1, 500).state;
    expect(chooseBotAction(state, bot2)).toEqual({ type: 'passAuction' });
    state = passAuction(state, bot2).state;
    // Wait: passing ends auction when only 1 non-passed remains! Test passed check directly:
    const pausedAuction = structuredClone(state);
    pausedAuction.phase = 'auction';
    pausedAuction.auction = {
      tileIndex: 6,
      highestBid: 10,
      highestBidderId: bot1,
      passedPlayerIds: [bot2],
      endsAt: Date.now() + 10000,
    };
    expect(chooseBotAction(pausedAuction, bot2)).toBeNull();
    // Fallthrough return null when auction is null during auction phase
    pausedAuction.auction = null;
    expect(chooseBotAction(pausedAuction, bot1)).toBeNull();

    // 5. Debt phase: sellUpgrade -> mortgageProperty -> declareBankruptcy
    state.phase = 'debt';
    state.debt = { playerId: bot1, amountOwed: 500, creditorId: bot2, reason: 'Test' };
    state.properties[1]!.level = 1;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'sellUpgrade', tileIndex: 1 });
    state.properties[1]!.level = 0;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'mortgageProperty', tileIndex: 1 });
    state.properties[1]!.mortgaged = true;
    state.properties[3]!.mortgaged = true;
    state.properties[6]!.ownerId = null;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'declareBankruptcy' });

    // 6. postRoll: buildUpgrade -> unmortgageProperty -> endTurn
    state.debt = null;
    state.phase = 'postRoll';
    state.players.find((p) => p.id === bot1)!.cash = 1000;
    state.properties[1]!.mortgaged = false;
    state.properties[3]!.mortgaged = false;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'buildUpgrade', tileIndex: 1 });

    state.properties[1]!.level = 5;
    state.properties[3]!.level = 5;
    state.properties[8]!.ownerId = bot1;
    state.properties[8]!.mortgaged = true;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'unmortgageProperty', tileIndex: 8 });

    // High cash (>400) but unmortgage would drop cash below 250 reserve -> falls through to endTurn
    state.properties[39]!.ownerId = bot1;
    state.properties[39]!.mortgaged = true;
    state.properties[8]!.mortgaged = false;
    state.players.find((p) => p.id === bot1)!.cash = 410;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'endTurn' });

    state.properties[39]!.mortgaged = false;
    expect(chooseBotAction(state, bot1)).toEqual({ type: 'endTurn' });
  });
});

describe('Roguelike Mode: Shawarma Boons, Fated Dash & Hafla Heat', () => {
  it('initializes roguelike defaults, offers starting boon, validates chooseBoon & rerollBoons, and upgrades duplicate boons', () => {
    const lobby = createInitialGameState('ROGUE', 'p1');
    expect(lobby.settings.roguelikeMode).toBe(true);
    expect(lobby.heatLevel).toBe(1);
    expect(lobby.activeMutator).toBeNull();
    expect(lobby.pendingBoon).toBeNull();

    // Error guards before game starts
    expect(chooseBoon(lobby, 'p1', 'x').error).toBe('Game is not in progress');
    expect(rerollBoons(lobby, 'p1').error).toBe('Game is not in progress');
    expect(rerollDice(lobby, 'p1').error).toBe('Game is not in progress');

    lobby.players.push(createPlayer('p1', 'Chef 1', 'chef-hat', false));
    lobby.players.push(createPlayer('p2', 'Chef 2', 'pita-wrap', true));
    expect(lobby.players[0]!.boons).toEqual([]);
    expect(lobby.players[0]!.rerollTokens).toBe(STARTING_REROLL_TOKENS);
    expect(lobby.players[0]!.lapsCompleted).toBe(0);

    let state = startGame(lobby, 'p1', () => 0).state;
    const [p1, p2] = getOrderedIds(state) as [string, string];
    expect(state.phase).toBe('choosingBoon');
    expect(state.activeMutator).not.toBeNull();
    expect(state.pendingBoon?.playerId).toBe(p1);
    expect(state.pendingBoon?.choices.length).toBe(3);
    expect(state.pendingBoon?.rerollsLeft).toBe(BOON_REROLLS_PER_OFFER);
    expect(state.pendingBoon?.resumePhase).toBe('preRoll');

    // Validation guards during choosingBoon
    expect(chooseBoon(state, p2, 'any').error).toBe('Another chef is choosing a boon');
    expect(chooseBoon(state, p1, 'nonexistent').error).toBe('Invalid boon choice');
    expect(rerollBoons(state, p2).error).toBe('Another chef is choosing a boon');

    // Reroll boons once, then reject second reroll
    const rerolled = rerollBoons(state, p1, () => 0.42);
    expect(rerolled.error).toBeUndefined();
    expect(rerolled.events.some((e) => e.type === 'toast')).toBe(true);
    state = rerolled.state;
    expect(state.pendingBoon?.rerollsLeft).toBe(0);
    expect(rerollBoons(state, p1).error).toBe('No boon rerolls remaining');

    // Force turboReroll boon with 0 tokens to verify immediate token refill
    const turboBoon = createBoonInstance('turboReroll', 'common', 'test');
    state.pendingBoon!.choices[0] = turboBoon;
    state.players.find((p) => p.id === p1)!.rerollTokens = 0;

    const chosen = chooseBoon(state, p1, turboBoon.id);
    expect(chosen.error).toBeUndefined();
    expect(chosen.events.some((e) => e.type === 'boonChosen')).toBe(true);
    state = chosen.state;
    expect(state.phase).toBe('preRoll');
    expect(state.pendingBoon).toBeNull();
    expect(state.players.find((p) => p.id === p1)!.boons).toHaveLength(1);
    expect(state.players.find((p) => p.id === p1)!.rerollTokens).toBe(1);

    // Choose upgraded version of same effectId -> replaces existing boon instead of duplicating
    const upgradedTurbo = createBoonInstance('turboReroll', 'heroic', 'up');
    state.phase = 'choosingBoon';
    state.pendingBoon = {
      playerId: p1,
      reason: 'Upgrade test',
      choices: [upgradedTurbo],
      rerollsLeft: 0,
      resumePhase: 'preRoll',
    };
    state = chooseBoon(state, p1, upgradedTurbo.id).state;
    const p1Boons = state.players.find((p) => p.id === p1)!.boons;
    expect(p1Boons).toHaveLength(1);
    expect(p1Boons[0]!.rarity).toBe('heroic');

    // Guards when not in choosingBoon
    expect(chooseBoon(state, p1, 'x').error).toBe('No boon selection in progress');
    expect(rerollBoons(state, p1).error).toBe('No boon selection in progress');
  });

  it('supports Fated Dash (rerollDice) with turboReroll bonus and all validation guards', () => {
    let state = setupPlayingGame(2, DEFAULT_STARTING_CASH, true);
    const [p1, p2] = getOrderedIds(state) as [string, string];
    state = chooseBoon(state, p1, state.pendingBoon!.choices[0]!.id).state;
    state.activeMutator = null; // keep cash assertions independent of random mutators

    // Guards: wrong turn, wrong phase (preRoll), inJail, 0 tokens
    expect(rerollDice(state, p2).error).toBe('It is not your turn');
    expect(rerollDice(state, p1).error).toBe('Cannot use Fated Dash in the current phase');

    state.phase = 'postRoll';
    state.players.find((p) => p.id === p1)!.inJail = true;
    expect(rerollDice(state, p1).error).toBe('Cannot use Fated Dash while in Misrad HaBriut');
    state.players.find((p) => p.id === p1)!.inJail = false;

    state.players.find((p) => p.id === p1)!.rerollTokens = 0;
    expect(rerollDice(state, p1).error).toBe('No Fated Dash tokens remaining');

    // Give turboReroll + 1 token, roll onto tile 1 (awaitingBuyDecision), then Fated Dash to tile 4
    const player1 = state.players.find((p) => p.id === p1)!;
    player1.rerollTokens = 1;
    player1.boons = [createBoonInstance('turboReroll', 'rare')];
    state.phase = 'preRoll';
    state = rollDice(state, p1, [1, 0]).state; // tile 1 -> awaitingBuyDecision
    expect(state.phase).toBe('awaitingBuyDecision');

    const cashBeforeDash = state.players.find((p) => p.id === p1)!.cash;
    const dashed = rerollDice(state, p1, [1, 1]); // moves from 1 to 3
    expect(dashed.error).toBeUndefined();
    expect(dashed.events.some((e) => e.type === 'diceRerolled')).toBe(true);
    expect(dashed.events.some((e) => e.type === 'diceRolled')).toBe(true);
    expect(dashed.state.players.find((p) => p.id === p1)!.rerollTokens).toBe(0);
    expect(dashed.state.players.find((p) => p.id === p1)!.cash).toBe(cashBeforeDash + 8);
    expect(dashed.state.players.find((p) => p.id === p1)!.position).toBe(3);
    expect(dashed.state.logs.find(({ text }) => text.includes('Ayalon Nitro'))?.text).toBe(
      `${player1.name} used Fated Dash and received ₪8 from the bank (Ayalon Nitro).`,
    );

    // Without turboReroll -> no bonus cash
    state = dashed.state;
    state.players.find((p) => p.id === p1)!.boons = [];
    state.players.find((p) => p.id === p1)!.rerollTokens = 1;
    state.phase = 'postRoll';
    const cashNoTurbo = state.players.find((p) => p.id === p1)!.cash;
    const plainDash = rerollDice(state, p1, [1, 2]);
    expect(plainDash.state.players.find((p) => p.id === p1)!.cash).toBe(cashNoTurbo);
  });

  it('handles Hafla Heat escalation, passiveIncome, turboReroll refill, and Starting Blessing on endTurn', () => {
    let state = setupPlayingGame(2, DEFAULT_STARTING_CASH, true);
    const [p1, p2] = getOrderedIds(state) as [string, string];
    state = chooseBoon(state, p1, state.pendingBoon!.choices[0]!.id).state;

    // P1 rolls non-doubles and ends turn -> P2 gets Starting Blessing
    state = rollDice(state, p1, [1, 2]).state;
    if (state.phase === 'awaitingBuyDecision') {
      state.phase = 'postRoll';
    }
    state = endTurn(state, p1, () => 0).state;
    expect(getCurrentPlayer(state)!.id).toBe(p2);
    expect(state.phase).toBe('choosingBoon');
    expect(state.pendingBoon?.playerId).toBe(p2);
    state = chooseBoon(state, p2, state.pendingBoon!.choices[0]!.id).state;

    // Give P1 passiveIncome, 2 properties (1 mortgaged), and turboReroll with 0 tokens
    const pl1 = state.players.find((p) => p.id === p1)!;
    pl1.boons = [
      createBoonInstance('passiveIncome', 'common'),
      createBoonInstance('turboReroll', 'common'),
    ];
    pl1.rerollTokens = 0;
    state.properties[1]!.ownerId = p1;
    state.properties[3]!.ownerId = p1;
    state.properties[3]!.mortgaged = true;
    const p1CashBefore = pl1.cash;

    // P2 finishes turn -> wraps back to P1 with higher Heat, royalties, and a Dash refill.
    state = rollDice(state, p2, [1, 2]).state;
    state.phase = 'postRoll';
    const wrapRes = endTurn(state, p2, () => 0);
    expect(wrapRes.events.some((e) => e.type === 'haflaHeatUp')).toBe(true);
    state = wrapRes.state;
    expect(state.heatLevel).toBe(2);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(p1CashBefore + 4);
    expect(state.players.find((p) => p.id === p1)!.rerollTokens).toBe(1);
    expect(state.phase).toBe('preRoll');
  });

  it('triggers goBonus, ambaFlood, lap boon offer, passSteal, doublesLightning, haflaNight, and luckySeven', () => {
    let state = setupPlayingGame(3, DEFAULT_STARTING_CASH, true);
    const [p1, p2, p3] = getOrderedIds(state) as [string, string, string];
    state = chooseBoon(state, p1, state.pendingBoon!.choices[0]!.id).state;

    const pl1 = state.players.find((p) => p.id === p1)!;
    const pl2 = state.players.find((p) => p.id === p2)!;
    const pl3 = state.players.find((p) => p.id === p3)!;

    // 1. passSteal + goBonus + ambaFlood + Lap Boon Offer on passing GO
    pl1.boons = [
      createBoonInstance('goBonus', 'common'),
      createBoonInstance('passSteal', 'common'),
    ];
    pl1.position = 37;
    pl1.rerollTokens = MAX_REROLL_TOKENS - 1;
    pl2.position = 39; // strictly passed during 37 + 4 -> 1
    pl3.position = 1; // landed on, NOT strictly passed
    state.activeMutator = {
      id: 'ambaFlood',
      name: 'Amba Flood',
      description: '',
      emoji: '🥭',
      color: '#f97316',
    };
    const p1Start = pl1.cash;
    const p2Start = pl2.cash;
    const p3Start = pl3.cash;

    const lapRes = rollDice(state, p1, [1, 3]); // moves 4 steps (37->38,39,0,1)
    expect(lapRes.events.some((e) => e.type === 'boonOffered')).toBe(true);
    state = lapRes.state;
    expect(state.phase).toBe('choosingBoon');
    expect(state.pendingBoon?.resumePhase).toBe('awaitingBuyDecision');
    expect(state.players.find((p) => p.id === p1)!.lapsCompleted).toBe(1);
    expect(state.players.find((p) => p.id === p1)!.rerollTokens).toBe(MAX_REROLL_TOKENS);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(
      p1Start + PASS_GO_BONUS + 15 + 40 + 5,
    );
    expect(state.players.find((p) => p.id === p2)!.cash).toBe(p2Start - 5);
    expect(state.players.find((p) => p.id === p3)!.cash).toBe(p3Start);
    expect(state.logs.map(({ text }) => text)).toContain(
      `${pl1.name} took ₪5 from ${pl2.name} (Mangal Drive-By).`,
    );
    expect(state.logs.map(({ text }) => text)).toContain(
      `${pl1.name} passed Tahana Merkazit (GO) and collected ₪${PASS_GO_BONUS + 55} from the bank (₪${PASS_GO_BONUS} GO reward + ₪15 Tahana Encore + ₪40 Amba Flood).`,
    );
    state = chooseBoon(state, p1, state.pendingBoon!.choices[0]!.id).state;
    expect(state.phase).toBe('awaitingBuyDecision');

    // 2. doublesLightning + haflaNight mutator
    state.phase = 'preRoll';
    state.players.find((p) => p.id === p1)!.position = 1;
    state.players.find((p) => p.id === p1)!.boons = [
      createBoonInstance('doublesLightning', 'common'),
    ];
    state.activeMutator = {
      id: 'haflaNight',
      name: 'Hafla Night',
      description: '',
      emoji: '🎶',
      color: '#a855f7',
    };
    const p1BeforeZap = state.players.find((p) => p.id === p1)!.cash;
    const p2BeforeZap = state.players.find((p) => p.id === p2)!.cash;
    const zapRes = rollDice(state, p1, [2, 2]);
    expect(zapRes.events.some((e) => e.type === 'lightningZap')).toBe(true);
    state = zapRes.state;
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(p1BeforeZap + 40);
    expect(state.players.find((p) => p.id === p2)!.cash).toBe(p2BeforeZap - 5);
    expect(state.logs.map(({ text }) => text)).toContain(
      `${pl1.name} took ₪5 from ${pl2.name} (Mango Thunderbolt for rolling doubles).`,
    );
    expect(state.logs.map(({ text }) => text)).toContain(
      `${pl1.name} received ₪30 from the bank for rolling doubles (90s Hafla Night).`,
    );

    // Lucky Seven awards cash without extending the turn.
    state.phase = 'postRoll';
    state.players.find((p) => p.id === p1)!.doublesCount = 0;
    state.players.find((p) => p.id === p1)!.boons = [createBoonInstance('luckySeven', 'common')];
    state.players.find((p) => p.id === p1)!.position = 13; // +7 -> 20 (Free Parking)
    state.phase = 'preRoll';
    const cashBefore7 = state.players.find((p) => p.id === p1)!.cash;
    state = rollDice(state, p1, [3, 4]).state;
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(cashBefore7 + 8);
    expect(state.logs.map(({ text }) => text)).toContain(
      `${pl1.name} received ₪8 from the bank for rolling a 7 (Lucky Sheva Sprint).`,
    );
    state = endTurn(state, p1).state;
    expect(getCurrentPlayer(state)!.id).toBe(p2);
  });

  it('applies Heat, mutators, boons, skhugCrit, and rentShield to rent, prices, taxes, bail, cards, mortgage & auction', () => {
    let state = setupPlayingGame(2, 5000, true);
    const [p1, p2] = getOrderedIds(state) as [string, string];
    state = chooseBoon(state, p1, state.pendingBoon!.choices[0]!.id).state;

    // 1. Heat and rent modifiers still affect prices below the soft cap.
    state.heatLevel = 2;
    state.activeMutator = {
      id: 'rushHour',
      name: 'Rush Hour',
      description: '',
      emoji: '🚗',
      color: '#ef4444',
    };
    const owner = state.players.find((p) => p.id === p2)!;
    owner.boons = [
      createBoonInstance('rentBoost', 'common'),
      createBoonInstance('upgradedBoost', 'common'),
      createBoonInstance('hubMaster', 'common'),
      createBoonInstance('pitaSurcharge', 'common'),
      createBoonInstance('skhugCrit', 'common'),
    ];
    state.properties[1]!.ownerId = p2;
    state.properties[3]!.ownerId = p2;
    state.properties[1]!.level = 1; // base rent 10
    expect(calculateRent(state, 1, 5)).toBe(17);

    state.activeMutator = {
      id: 'sherutStrike',
      name: 'Sherut Strike',
      description: '',
      emoji: '🚐',
      color: '#eab308',
    };
    state.properties[5]!.ownerId = p2; // hub base 25
    expect(calculateRent(state, 5, 5)).toBe(45);

    // 2. skhugCrit + rentShield during rollDice landing
    const payer = state.players.find((p) => p.id === p1)!;
    payer.boons = [createBoonInstance('rentShield', 'heroic')];
    payer.position = 2;
    const p1CashBeforeRent = payer.cash;
    const critRes = rollDice(state, p1, [1, 2], undefined, () => 0);
    expect(critRes.events.some((e) => e.type === 'critRent')).toBe(true);
    state = critRes.state;
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(p1CashBeforeRent - 52);

    // 3. getEffectivePrice: buildDiscount + shukSale
    state.players.find((p) => p.id === p1)!.boons = [createBoonInstance('buildDiscount', 'common')];
    state.activeMutator = {
      id: 'shukSale',
      name: 'Shuk Sale',
      description: '',
      emoji: '🛒',
      color: '#14b8a6',
    };
    expect(getEffectivePrice(state, state.players.find((p) => p.id === p1)!, 0, true)).toBe(0);
    expect(getEffectivePrice(state, state.players.find((p) => p.id === p1)!, 100, true)).toBe(85);
    expect(getEffectivePrice(state, state.players.find((p) => p.id === p1)!, 100, false)).toBe(95);

    // 4. tax with auditBlitz + auditImmunity + taxSiphon
    state.activeMutator = {
      id: 'auditBlitz',
      name: 'Audit Blitz',
      description: '',
      emoji: '📋',
      color: '#64748b',
    };
    state.players.find((p) => p.id === p1)!.boons = [createBoonInstance('auditImmunity', 'common')];
    state.players.find((p) => p.id === p2)!.boons = [createBoonInstance('taxSiphon', 'common')];
    state.players.find((p) => p.id === p1)!.position = 1;
    state.phase = 'preRoll';
    const p1PreTax = state.players.find((p) => p.id === p1)!.cash;
    const p2PreTax = state.players.find((p) => p.id === p2)!.cash;
    state = rollDice(state, p1, [1, 2]).state;
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(p1PreTax - 213);
    expect(state.players.find((p) => p.id === p2)!.cash).toBe(p2PreTax + 6);
    expect(state.freeParkingPot).toBe(200);
    expect(state.logs.at(-1)?.text).toBe(
      `${payer.name} paid ₪213 in tax (${getTile(4).name}; Audit Blitz, Burekas Bribe): ₪6 to ${owner.name} (Amba Siphon); ₪200 deposited in the Free Amba & Chips Pot; ₪7 kept by the bank.`,
    );

    // 5. Free jail bail with auditImmunity (payBail + 3rd jail roll)
    state.players.find((p) => p.id === p1)!.inJail = true;
    state.phase = 'preRoll';
    const cashPreBail = state.players.find((p) => p.id === p1)!.cash;
    state = payBail(state, p1).state;
    expect(state.players.find((p) => p.id === p1)!.inJail).toBe(false);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(cashPreBail);
    expect(state.logs.at(-1)).toMatchObject({
      text: `${payer.name}'s Misrad HaBriut bail was waived by Burekas Bribe.`,
      tone: 'info',
    });

    state.players.find((p) => p.id === p1)!.inJail = true;
    state.players.find((p) => p.id === p1)!.jailTurns = 2;
    state.players.find((p) => p.id === p1)!.position = JAIL_TILE_INDEX;
    const cashPre3rd = state.players.find((p) => p.id === p1)!.cash;
    state = rollDice(state, p1, [1, 2]).state;
    expect(state.players.find((p) => p.id === p1)!.inJail).toBe(false);
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(cashPre3rd);
    expect(state.logs.at(-1)).toMatchObject({
      text: `${payer.name}'s mandatory Misrad HaBriut bail was waived by Burekas Bribe.`,
      tone: 'info',
    });

    // 6. cardBonus
    state.players.find((p) => p.id === p1)!.boons = [createBoonInstance('cardBonus', 'common')];
    state.players.find((p) => p.id === p1)!.position = 4;
    state.phase = 'preRoll';
    const cashPreCard = state.players.find((p) => p.id === p1)!.cash;
    state = rollDice(state, p1, [1, 2], {
      id: 'cb',
      deck: 'chance',
      title: 'Bonus',
      description: 'Test',
      effect: { kind: 'money', amount: 25 },
    }).state;
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(cashPreCard + 8 + 25);
    expect(state.logs.slice(-2).map(({ text }) => text)).toEqual([
      `${payer.name} received ₪8 from the bank (Golden Pickle Jar for drawing "Bonus").`,
      `${payer.name} received ₪25 from the bank ("Bonus").`,
    ]);

    // 7. Shuk Haggler reduces interest, not the principal; recycling cannot create cash.
    state.properties[6]!.ownerId = p1;
    state.players.find((p) => p.id === p1)!.boons = [createBoonInstance('shukBargain', 'rare')];
    const worthBeforeMortgage = getPlayerNetWorth(state, p1);
    const cashPreMort = state.players.find((p) => p.id === p1)!.cash;
    state = mortgageProperty(state, p1, 6).state;
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(cashPreMort + 50);
    expect(getPlayerNetWorth(state, p1)).toBe(worthBeforeMortgage);
    state = unmortgageProperty(state, p1, 6).state;
    expect(state.players.find((p) => p.id === p1)!.cash).toBe(cashPreMort - 3);
    expect(state.logs.at(-1)?.text).toBe(
      `${payer.name} paid ₪53 to the bank to unmortgage ${getTile(6).name}, including ₪3 interest.`,
    );

    // 8. auctionRebate
    state.players.find((p) => p.id === p2)!.boons = [createBoonInstance('auctionRebate', 'common')];
    state.players.find((p) => p.id === p1)!.position = 5;
    state.phase = 'preRoll';
    state = rollDice(state, p1, [1, 2]).state; // tile 8 unowned
    state = declineProperty(state, p1, 1000).state;
    const p2PreAuc = state.players.find((p) => p.id === p2)!.cash;
    state = placeBid(state, p2, 50, 1050).state;
    state = passAuction(state, p1, 1100).state;
    expect(state.players.find((p) => p.id === p2)!.cash).toBe(p2PreAuc - 48);
    expect(state.logs.slice(-2).map(({ text }) => text)).toEqual([
      `${owner.name} paid ₪50 to the bank to buy ${getTile(8).name} at auction.`,
      `${owner.name} received ₪2 from the bank (Hafla Hype Cashback for ${getTile(8).name}).`,
    ]);
  });

  it('chooses highest-rarity boon in chooseBotAction and returns null on empty choices', () => {
    const lobby = createInitialGameState('BOTROGUE', 'b1');
    lobby.players.push(createPlayer('b1', 'Bot 1', 'chef-hat', true));
    lobby.players.push(createPlayer('b2', 'Bot 2', 'pita-wrap', true));
    const state = startGame(lobby, 'b1').state;
    const activeBot = getCurrentPlayer(state)!.id;

    state.pendingBoon!.choices = [
      createBoonInstance('rentBoost', 'common', '1'),
      createBoonInstance('skhugCrit', 'heroic', '2'),
      createBoonInstance('goBonus', 'rare', '3'),
    ];
    expect(chooseBotAction(state, activeBot)).toEqual({
      type: 'chooseBoon',
      boonId: 'skhugCrit:heroic:2',
    });

    state.pendingBoon!.choices = [];
    expect(chooseBotAction(state, activeBot)).toBeNull();
  });
});

function setupDuelGame(botFlags: boolean[] = [false, false]): GameState {
  const lobby = createInitialGameState('DUEL', 'a', {
    roguelikeMode: false,
    minigamesEnabled: true,
  });
  const ids = ['a', 'b', 'c', 'd'];
  botFlags.forEach((isBot, i) => {
    lobby.players.push(createPlayer(ids[i]!, `Chef ${ids[i]}`, PIECE_CATALOG[i]!.id, isBot));
  });
  const state = startGame(lobby, 'a').state;
  state.turnOrder = ids.slice(0, botFlags.length);
  state.currentTurnIndex = 0;
  return state;
}

function startDuel(state: GameState, rivalTile = 3, dice: [number, number] = [1, 2]): GameState {
  state.players.find((p) => p.id === 'a')!.position = 0;
  state.players.find((p) => p.id === 'b')!.position = rivalTile;
  const res = rollDice(state, 'a', dice, undefined, () => 0, 1000);
  expect(res.error).toBeUndefined();
  return res.state;
}

function cashOf(state: GameState, id: string): number {
  return state.players.find((p) => p.id === id)!.cash;
}

describe('Shawarma Mini-Game Showdowns (Mario Party encounters)', () => {
  it('initializes minigame defaults on create/start and enables mini-games by default', () => {
    const lobby = createInitialGameState('MG', 'a');
    expect(lobby.settings.minigamesEnabled).toBe(true);
    expect(lobby.minigame).toBeNull();
    expect(lobby.lastMinigameResult).toBeNull();
    expect(
      createInitialGameState('MG2', 'a', { minigamesEnabled: false }).settings.minigamesEnabled,
    ).toBe(false);

    lobby.minigame = {
      id: 'stale',
      gameId: 'spit-carve',
      tileIndex: 1,
      challengerId: 'a',
      opponentId: 'b',
      stake: 1,
      seed: 1,
      startedAt: 0,
      endsAt: 1,
      scores: {},
      movement: { steps: 0, diceTotal: 3, lapsBefore: 0, collectGo: true, stealOnPass: true },
    };
    lobby.lastMinigameResult = {
      id: 'old',
      gameId: 'spit-carve',
      tileIndex: 1,
      challengerId: 'a',
      opponentId: 'b',
      scores: {},
      winnerId: null,
      stake: 1,
      finishedAt: 0,
      summary: 'old',
    };
    lobby.players.push(createPlayer('a', 'A', 'chef-hat', false));
    lobby.players.push(createPlayer('b', 'B', 'pita-wrap', false));
    const started = startGame(lobby, 'a').state;
    expect(started.minigame).toBeNull();
    expect(started.lastMinigameResult).toBeNull();
  });

  it('triggers a showdown when landing on a tile occupied by another chef', () => {
    const state = setupDuelGame();
    const next = startDuel(state, 3);
    expect(next.phase).toBe('minigame');
    const mg = next.minigame!;
    expect(mg.gameId).toBe('spit-carve');
    expect(mg.tileIndex).toBe(3);
    expect(mg.challengerId).toBe('a');
    expect(mg.opponentId).toBe('b');
    expect(mg.stake).toBe(MINIGAME_BASE_STAKE);
    expect(mg.seed).toBe(1);
    expect(mg.startedAt).toBe(1000);
    expect(mg.endsAt).toBe(1000 + 7500 + MINIGAME_START_BUFFER_MS);
    expect(mg.scores).toEqual({});
    expect(next.players.find((p) => p.id === 'a')!.position).toBe(3);
    expect(next.pendingTileIndex).toBeNull();

    const evState = setupDuelGame();
    evState.players.find((p) => p.id === 'b')!.position = 3;
    const res = rollDice(evState, 'a', [1, 2], undefined, () => 0, 1000);
    const started = res.events.find((e) => e.type === 'minigameStarted');
    expect(started?.playerId).toBe('a');
    expect(started?.targetPlayerId).toBe('b');
    expect(started?.tileIndex).toBe(3);
    expect(started?.amount).toBe(MINIGAME_BASE_STAKE);
    expect(started?.message).toContain('SHOWDOWN');
  });

  it('stops at each encounter in path order and resolves the landing only after both duels', () => {
    const base = setupDuelGame([false, false, false]);
    base.players.find((p) => p.id === 'c')!.position = 3;
    const first = startDuel(base, 2);
    const firstDuel = first.minigame!;
    expect(firstDuel).toMatchObject({ tileIndex: 2, opponentId: 'b' });
    expect(first.players.find((p) => p.id === 'a')!.position).toBe(2);
    expect(first.lastCard).toBeNull(); // Passing Savta's Secret is not landing on it.
    expect(endTurn(first, 'a').error).toBeDefined();
    expect(declareBankruptcy(first, 'a').error).toBeDefined();
    const offer = {
      toPlayerId: 'b',
      offeredCash: 10,
      requestedCash: 0,
      offeredProperties: [],
      requestedProperties: [],
      offeredJailCards: 0,
      requestedJailCards: 0,
    };
    const trade = proposeTrade(base, 'a', offer).state.activeTrade!;
    expect(proposeTrade(first, 'a', offer).error).toBe('Trading is paused during a showdown');
    first.activeTrade = trade;
    expect(respondTrade(first, 'b', trade.id, true).error).toBe(
      'Trading is paused during a showdown',
    );
    expect(cancelTrade(first, 'a', trade.id).error).toBe('Trading is paused during a showdown');

    const submitted = submitMinigameScore(first, 'a', firstDuel.id, 10, 2000).state;
    const resumed = submitMinigameScore(submitted, 'b', firstDuel.id, 5, 2100, () => 0.75);
    const second = resumed.state;
    const secondDuel = second.minigame!;
    expect(secondDuel).toMatchObject({ tileIndex: 3, opponentId: 'c', gameId: 'bamba-catch' });
    expect(secondDuel.id).not.toBe(firstDuel.id);
    expect(second.pendingTileIndex).toBeNull();
    expect(resumed.events.map((e) => e.type)).toEqual([
      'minigameFinished',
      'playerMoved',
      'minigameStarted',
    ]);

    const waiting = submitMinigameScore(second, 'c', secondDuel.id, 25, 2200).state;
    const done = submitMinigameScore(waiting, 'a', secondDuel.id, 10, 2300).state;
    expect(done.phase).toBe('awaitingBuyDecision');
    expect(done.pendingTileIndex).toBe(3);
    expect(done.lastMinigameResult?.winnerId).toBe('c');
  });

  it('pauses a backward card move before applying the destination tax', () => {
    const base = setupDuelGame();
    base.players.find((p) => p.id === 'a')!.position = 5;
    base.players.find((p) => p.id === 'b')!.position = 4;
    const card = CHANCE_CARDS.find((c) => c.effect.kind === 'moveRelative' && c.effect.delta < 0)!;
    const result = rollDice(base, 'a', [1, 1], card, () => 0, 1000);
    const duel = result.state.minigame!;
    expect(duel.tileIndex).toBe(4);
    expect(result.state.lastCard?.card.id).toBe(card.id);
    const steps = result.events.filter((e) => e.type === 'playerMoved').map((e) => e.steps);
    expect(steps).toEqual([2, -3]);
    expect(cashOf(result.state, 'a')).toBe(cashOf(base, 'a'));
    const waiting = submitMinigameScore(result.state, 'a', duel.id, 10, 2000).state;
    const done = submitMinigameScore(waiting, 'b', duel.id, 5, 2100).state;
    expect(done.phase).toBe('postRoll');
    expect(done.players.find((p) => p.id === 'a')!.position).toBe(4);
    expect(cashOf(done, 'a')).toBe(cashOf(base, 'a') + MINIGAME_BASE_STAKE - 200);
  });

  it('does not trigger when disabled, on the starting tile, or against jailed/bankrupt chefs', () => {
    // Rival idling on the starting tile (leaving GO) never triggers
    expect(startDuel(setupDuelGame(), 0).phase).toBe('awaitingBuyDecision');

    const disabled = setupDuelGame();
    disabled.settings.minigamesEnabled = false;
    expect(startDuel(disabled, 3).phase).toBe('awaitingBuyDecision');

    const jailedRival = setupDuelGame();
    jailedRival.players.find((p) => p.id === 'b')!.inJail = true;
    expect(startDuel(jailedRival, 3).minigame).toBeNull();

    const bankruptRival = setupDuelGame();
    bankruptRival.players.find((p) => p.id === 'b')!.bankrupt = true;
    expect(startDuel(bankruptRival, 3).minigame).toBeNull();

    // A showdown on Failed Health Audit resolves before the chef is sent to jail.
    const toJail = setupDuelGame();
    toJail.players.find((p) => p.id === 'a')!.position = 27;
    toJail.players.find((p) => p.id === 'b')!.position = 30;
    const jailedRes = rollDice(toJail, 'a', [1, 2], undefined, () => 0, 1000);
    const waiting = submitMinigameScore(
      jailedRes.state,
      'a',
      jailedRes.state.minigame!.id,
      10,
      2000,
    );
    const done = submitMinigameScore(waiting.state, 'b', waiting.state.minigame!.id, 5, 2100).state;
    expect(done.players.find((p) => p.id === 'a')!.inJail).toBe(true);
    expect(done.minigame).toBeNull();
  });

  it('scales stake with Hafla Heat (capped) and resumes a visit to jail', () => {
    const heat = setupDuelGame();
    heat.heatLevel = 4;
    expect(startDuel(heat, 3).minigame!.stake).toBe(
      MINIGAME_BASE_STAKE + 3 * MINIGAME_HEAT_STAKE_STEP,
    );

    const capped = setupDuelGame();
    capped.heatLevel = 40;
    expect(startDuel(capped, 3).minigame!.stake).toBe(MINIGAME_MAX_STAKE);

    // Just Visiting does not open a buy decision.
    const post = setupDuelGame();
    post.players.find((p) => p.id === 'a')!.position = 8;
    post.players.find((p) => p.id === 'b')!.position = 10;
    const postRes = rollDice(post, 'a', [1, 1], undefined, () => 0, 1000).state;
    const id = postRes.minigame!.id;
    const waiting = submitMinigameScore(postRes, 'a', id, 10, 2000).state;
    expect(submitMinigameScore(waiting, 'b', id, 10, 2100).state.phase).toBe('postRoll');
  });

  it('validates submitMinigameScore, clamps scores, and resolves human-vs-human duels (challenger wins)', () => {
    const lobby = createInitialGameState('X', 'a');
    expect(submitMinigameScore(lobby, 'a', 'x', 10).error).toBe('No active mini-game showdown');

    const idle = setupDuelGame([false, false, false]);
    expect(submitMinigameScore(idle, 'a', 'x', 10).error).toBe('No active mini-game showdown');
    idle.phase = 'minigame';
    expect(submitMinigameScore(idle, 'a', 'x', 10).error).toBe('No active mini-game showdown');

    const base = setupDuelGame([false, false, false]);
    let state = startDuel(base, 3);
    const mgId = state.minigame!.id;
    expect(submitMinigameScore(state, 'a', 'wrong-id', 10).error).toBe('Mini-game ID mismatch');
    expect(submitMinigameScore(state, 'c', mgId, 10).error).toBe(
      'You are not dueling in this mini-game',
    );

    const cashA = cashOf(state, 'a');
    const cashB = cashOf(state, 'b');
    const first = submitMinigameScore(state, 'a', mgId, 99999, 2000);
    expect(first.error).toBeUndefined();
    expect(first.events).toEqual([]);
    state = first.state;
    expect(state.phase).toBe('minigame');
    expect(state.minigame!.scores.a).toBe(120); // clamped to spit-carve maxScore
    expect(submitMinigameScore(state, 'a', mgId, 5).error).toBe(
      'You have already submitted your score',
    );

    const second = submitMinigameScore(state, 'b', mgId, 20, 2500);
    expect(second.error).toBeUndefined();
    state = second.state;
    expect(state.minigame).toBeNull();
    expect(state.phase).toBe('awaitingBuyDecision');
    expect(state.pendingTileIndex).toBe(3);
    expect(cashOf(state, 'a')).toBe(cashA + MINIGAME_BASE_STAKE);
    expect(cashOf(state, 'b')).toBe(cashB - MINIGAME_BASE_STAKE);
    expect(state.lastMinigameResult).toMatchObject({
      id: mgId,
      gameId: 'spit-carve',
      winnerId: 'a',
      stake: MINIGAME_BASE_STAKE,
      finishedAt: 2500,
      scores: { a: 120, b: 20 },
    });
    const finished = second.events.find((e) => e.type === 'minigameFinished')!;
    expect(finished.playerId).toBe('a');
    expect(finished.targetPlayerId).toBe('b');
    expect(finished.amount).toBe(MINIGAME_BASE_STAKE);
    expect(finished.message).toBe(state.lastMinigameResult!.summary);
  });

  it('lets the opponent win without a bank subsidy when the loser cannot pay the full stake', () => {
    let state = startDuel(setupDuelGame(), 3);
    const mgId = state.minigame!.id;
    state.players.find((p) => p.id === 'a')!.cash = 9;
    const cashB = cashOf(state, 'b');

    state = submitMinigameScore(state, 'b', mgId, 90, 2000).state;
    state = submitMinigameScore(state, 'a', mgId, 10, 2100).state;
    expect(state.lastMinigameResult!.winnerId).toBe('b');
    expect(cashOf(state, 'a')).toBe(0);
    expect(cashOf(state, 'b')).toBe(cashB + 9);
    expect(state.lastMinigameResult?.stake).toBe(9);
    expect(state.phase).toBe('awaitingBuyDecision');
    expect(state.logs.at(-1)?.text).toContain(
      `Chef a paid ₪9 to Chef b of the ₪${MINIGAME_BASE_STAKE} stake.`,
    );

    let noCash = startDuel(setupDuelGame(), 3);
    const noCashId = noCash.minigame!.id;
    noCash.players.find((p) => p.id === 'a')!.cash = 0;
    noCash = submitMinigameScore(noCash, 'b', noCashId, 90, 2000).state;
    noCash = submitMinigameScore(noCash, 'a', noCashId, 10, 2100).state;
    expect(noCash.lastMinigameResult).toMatchObject({ winnerId: 'b', stake: 0 });
    expect(noCash.logs.at(-1)?.text).toContain(
      `Chef a had no cash to pay the ₪${MINIGAME_BASE_STAKE} stake.`,
    );
  });

  it('does not exchange money on a tie', () => {
    let state = startDuel(setupDuelGame(), 3);
    const mgId = state.minigame!.id;
    const cashA = cashOf(state, 'a');
    const cashB = cashOf(state, 'b');
    state = submitMinigameScore(state, 'a', mgId, 55, 2000).state;
    const res = submitMinigameScore(state, 'b', mgId, 55, 2100);
    state = res.state;
    expect(state.lastMinigameResult!.winnerId).toBeNull();
    expect(cashOf(state, 'a')).toBe(cashA);
    expect(cashOf(state, 'b')).toBe(cashB);
    const finished = res.events.find((e) => e.type === 'minigameFinished')!;
    expect(finished.amount).toBe(0);
    expect(finished.playerId).toBe('a');
    expect(finished.targetPlayerId).toBe('b');
    expect(state.logs.at(-1)?.text).toContain('No cash exchanged.');
  });

  it('awards showdown winnings before collecting tax on the landing tile', () => {
    const base = setupDuelGame();
    base.players.find((p) => p.id === 'a')!.cash = 190;
    let state = startDuel(base, 4, [1, 3]);
    expect(state.debt).toBeNull();
    expect(cashOf(state, 'a')).toBe(190);
    const mgId = state.minigame!.id;

    state = submitMinigameScore(state, 'a', mgId, 100, 2000).state;
    state = submitMinigameScore(state, 'b', mgId, 1, 2100).state;
    expect(state.debt).toBeNull();
    expect(state.phase).toBe('postRoll');
    expect(cashOf(state, 'a')).toBe(190 + MINIGAME_BASE_STAKE - 200);
  });

  it('auto-submits bot scores so human-vs-bot duels finish instantly', () => {
    let state = startDuel(setupDuelGame([false, true]), 3);
    const mgId = state.minigame!.id;
    const res = submitMinigameScore(state, 'a', mgId, 100, 2000, () => 0);
    state = res.state;
    expect(state.minigame).toBeNull();
    expect(state.lastMinigameResult!.scores).toEqual({ a: 100, b: 12 });
    expect(state.lastMinigameResult!.winnerId).toBe('a');

    // Tie against bot's deterministic score
    state = startDuel(setupDuelGame([false, true]), 3);
    state = submitMinigameScore(state, 'a', state.minigame!.id, 12, 2000, () => 0).state;
    expect(state.lastMinigameResult!.winnerId).toBeNull();

    // Bot that already submitted is not overwritten
    state = startDuel(setupDuelGame([false, true]), 3);
    state.minigame!.scores.b = 7;
    state = submitMinigameScore(state, 'a', state.minigame!.id, 8, 2000).state;
    expect(state.lastMinigameResult!.scores).toEqual({ a: 8, b: 7 });

    // Default now/rng parameters
    const live = setupDuelGame([false, true]);
    live.players.find((p) => p.id === 'b')!.position = 3;
    state = rollDice(live, 'a', [1, 2]).state;
    expect(submitMinigameScore(state, 'a', state.minigame!.id, 8).state.minigame).toBeNull();
  });

  it('resolveExpiredMinigame validates, waits for the grace period, and fills missing scores', () => {
    const lobby = createInitialGameState('X', 'a');
    expect(resolveExpiredMinigame(lobby).error).toBe('No active mini-game showdown');
    const idle = setupDuelGame();
    expect(resolveExpiredMinigame(idle).error).toBe('No active mini-game showdown');
    idle.phase = 'minigame';
    expect(resolveExpiredMinigame(idle).error).toBe('No active mini-game showdown');

    // Humans: not expired until endsAt + grace
    let state = startDuel(setupDuelGame(), 3);
    const endsAt = state.minigame!.endsAt;
    expect(resolveExpiredMinigame(state, endsAt + MINIGAME_SERVER_GRACE_MS - 1).error).toBe(
      'Mini-game has not expired yet',
    );

    // Timed-out human gets 0
    const afterSubmit = submitMinigameScore(state, 'a', state.minigame!.id, 30, 2000).state;
    expect(
      submitMinigameScore(
        afterSubmit,
        'b',
        state.minigame!.id,
        100,
        endsAt + MINIGAME_SERVER_GRACE_MS,
      ).error,
    ).toBe('Mini-game has expired');
    const timedOut = resolveExpiredMinigame(afterSubmit, endsAt + MINIGAME_SERVER_GRACE_MS);
    expect(timedOut.error).toBeUndefined();
    expect(timedOut.state.lastMinigameResult!.scores).toEqual({ a: 30, b: 0 });
    expect(timedOut.state.lastMinigameResult!.winnerId).toBe('a');
    expect(timedOut.state.phase).toBe('awaitingBuyDecision');

    // Both humans absent -> 0 vs 0 tie
    const tied = resolveExpiredMinigame(state, endsAt + MINIGAME_SERVER_GRACE_MS);
    expect(tied.state.lastMinigameResult!.winnerId).toBeNull();
    expect(tied.state.lastMinigameResult!.scores).toEqual({ a: 0, b: 0 });

    // Human vs bot: bot fills its score, human gets 0
    state = startDuel(setupDuelGame([false, true]), 3);
    const mixed = resolveExpiredMinigame(
      state,
      state.minigame!.endsAt + MINIGAME_SERVER_GRACE_MS,
      () => 0,
    );
    expect(mixed.state.lastMinigameResult!.scores).toEqual({ a: 0, b: 12 });
    expect(mixed.state.lastMinigameResult!.winnerId).toBe('b');

    // Bot vs bot resolves immediately (no grace), keeps pre-submitted scores
    state = startDuel(setupDuelGame([true, true]), 3);
    state.minigame!.scores.a = 11;
    const bots = resolveExpiredMinigame(state, 1001, () => 0);
    expect(bots.error).toBeUndefined();
    expect(bots.state.lastMinigameResult!.scores).toEqual({ a: 11, b: 12 });
    expect(bots.state.phase).toBe('awaitingBuyDecision');

    // Default now/rng parameters
    state = startDuel(setupDuelGame([true, true]), 3);
    expect(resolveExpiredMinigame(state).state.minigame).toBeNull();
  });

  it('chooseBotAction submits a mini-game score for duelling bots only', () => {
    let state = startDuel(setupDuelGame([true, true, true]), 3);
    const mg = state.minigame!;
    const action = chooseBotAction(state, 'a');
    expect(action).toMatchObject({ type: 'submitMinigameScore', minigameId: mg.id });
    expect(chooseBotAction(state, 'b')).toMatchObject({
      type: 'submitMinigameScore',
      minigameId: mg.id,
    });
    expect(chooseBotAction(state, 'c')).toBeNull(); // spectator
    state.minigame!.scores.a = 10;
    expect(chooseBotAction(state, 'a')).toBeNull(); // already submitted
    expect(chooseBotAction(state, 'b')).not.toBeNull();

    // The returned action is accepted by the engine
    const submitted = chooseBotAction(state, 'b');
    if (submitted?.type !== 'submitMinigameScore') throw new Error('Expected submit action');
    state = submitMinigameScore(state, 'b', submitted.minigameId, submitted.score, 2000).state;
    expect(state.minigame).toBeNull();
  });
});
