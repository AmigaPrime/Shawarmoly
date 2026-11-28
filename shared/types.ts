export type PieceId =
  | 'chef-hat'
  | 'shawarma-spit'
  | 'pita-wrap'
  | 'garlic-bottle'
  | 'falafel-ball'
  | 'delivery-scooter'
  | 'chili-pepper'
  | 'golden-tongs';

export interface PieceDefinition {
  id: PieceId;
  name: string;
  color: string;
  emoji: string;
}

export type ColorGroup =
  | 'brown'
  | 'lightBlue'
  | 'pink'
  | 'orange'
  | 'red'
  | 'yellow'
  | 'green'
  | 'darkBlue';

export type TileType =
  | 'go'
  | 'property'
  | 'community'
  | 'tax'
  | 'hub'
  | 'chance'
  | 'jail'
  | 'utility'
  | 'freeParking'
  | 'goToJail';

export interface BoardTile {
  index: number;
  name: string;
  shortName: string;
  type: TileType;
  colorGroup?: ColorGroup;
  price?: number;
  houseCost?: number;
  mortgageValue?: number;
  rent?: [number, number, number, number, number, number];
  taxAmount?: number;
  subtitle?: string;
}

export type CardDeck = 'chance' | 'community';

export type CardEffect =
  | { kind: 'money'; amount: number }
  | { kind: 'moveTo'; tileIndex: number; passGo?: boolean }
  | { kind: 'moveRelative'; delta: number }
  | { kind: 'nearest'; targetType: 'hub' | 'utility'; rentMultiplier?: number }
  | { kind: 'goToJail' }
  | { kind: 'getOutOfJailFree' }
  | { kind: 'repairs'; perStand: number; perFlagship: number }
  | { kind: 'payEachPlayer'; amount: number }
  | { kind: 'collectFromEachPlayer'; amount: number };

export interface GameCard {
  id: string;
  deck: CardDeck;
  title: string;
  description: string;
  effect: CardEffect;
}

export interface PropertyState {
  tileIndex: number;
  ownerId: string | null;
  level: number;
  mortgaged: boolean;
}

export type BoonGodId =
  | 'zohar'
  | 'ambaZeus'
  | 'eyalShani'
  | 'savtaRuthi'
  | 'woltHermes'
  | 'skhugAres';

export type BoonRarity = 'common' | 'rare' | 'epic' | 'heroic';

export type BoonEffectId =
  | 'rentBoost'
  | 'goBonus'
  | 'passiveIncome'
  | 'doublesLightning'
  | 'taxSiphon'
  | 'cardBonus'
  | 'buildDiscount'
  | 'pitaSurcharge'
  | 'upgradedBoost'
  | 'rentShield'
  | 'auditImmunity'
  | 'shukBargain'
  | 'turboReroll'
  | 'hubMaster'
  | 'luckySeven'
  | 'skhugCrit'
  | 'passSteal'
  | 'auctionRebate';

export interface BoonGod {
  id: BoonGodId;
  name: string;
  title: string;
  quote: string;
  color: string;
  emoji: string;
}

export interface BoonInstance {
  id: string;
  effectId: BoonEffectId;
  godId: BoonGodId;
  rarity: BoonRarity;
  name: string;
  description: string;
  value: number;
}

export type HaflaMutatorId =
  | 'rushHour'
  | 'ambaFlood'
  | 'sherutStrike'
  | 'haflaNight'
  | 'auditBlitz'
  | 'shukSale';

export interface HaflaMutator {
  id: HaflaMutatorId;
  name: string;
  description: string;
  emoji: string;
  color: string;
}

export interface PendingBoonChoice {
  playerId: string;
  reason: string;
  choices: BoonInstance[];
  rerollsLeft: number;
  resumePhase: 'preRoll' | 'awaitingBuyDecision' | 'postRoll' | 'debt';
}

export interface PlayerState {
  id: string;
  name: string;
  piece: PieceId;
  color: string;
  isBot: boolean;
  connected: boolean;
  ready: boolean;
  cash: number;
  position: number;
  inJail: boolean;
  jailTurns: number;
  getOutOfJailCards: number;
  bankrupt: boolean;
  doublesCount: number;
  boons: BoonInstance[];
  rerollTokens: number;
  lapsCompleted: number;
}

export type MinigameId = 'spit-carve' | 'laffa-builder' | 'amba-pour' | 'bamba-catch';

export interface MinigameDefinition {
  id: MinigameId;
  name: string;
  tagline: string;
  instructions: string;
  emoji: string;
  accentColor: string;
  durationMs: number;
  maxScore: number;
}

export interface MinigameState {
  id: string;
  gameId: MinigameId;
  tileIndex: number;
  challengerId: string;
  opponentId: string;
  stake: number;
  seed: number;
  startedAt: number;
  endsAt: number;
  scores: Record<string, number>;
  movement: {
    steps: number;
    diceTotal: number;
    lapsBefore: number;
    collectGo: boolean;
    stealOnPass: boolean;
    rentMultiplier?: number;
    forcedCard?: GameCard;
  };
}

export interface MinigameResult {
  id: string;
  gameId: MinigameId;
  tileIndex: number;
  challengerId: string;
  opponentId: string;
  scores: Record<string, number>;
  winnerId: string | null;
  stake: number;
  finishedAt: number;
  summary: string;
}

export type TurnPhase =
  | 'preRoll'
  | 'choosingBoon'
  | 'minigame'
  | 'awaitingBuyDecision'
  | 'auction'
  | 'debt'
  | 'postRoll';

export interface AuctionState {
  tileIndex: number;
  highestBid: number;
  highestBidderId: string | null;
  passedPlayerIds: string[];
  endsAt: number;
}

export interface TradeOffer {
  id: string;
  fromPlayerId: string;
  toPlayerId: string;
  offeredCash: number;
  requestedCash: number;
  offeredProperties: number[];
  requestedProperties: number[];
  offeredJailCards: number;
  requestedJailCards: number;
  createdAt: number;
}

export interface GameSettings {
  startingCash: number;
  freeParkingPot: boolean;
  doubleGoBonus: boolean;
  roguelikeMode: boolean;
  minigamesEnabled: boolean;
}

export interface LogEntry {
  id: string;
  timestamp: number;
  text: string;
  tone: 'info' | 'money' | 'danger' | 'card' | 'trade' | 'win';
}

export interface ActiveCardDisplay {
  card: GameCard;
  playerId: string;
  drawnAt: number;
}

export interface DiceResult {
  die1: number;
  die2: number;
  total: number;
  isDoubles: boolean;
  rolledAt: number;
}

export interface DebtState {
  playerId: string;
  amountOwed: number;
  creditorId: string | null;
  reason: string;
  isTax?: boolean;
}

export type RoomStatus = 'lobby' | 'playing' | 'finished';

export interface GameState {
  roomCode: string;
  status: RoomStatus;
  hostId: string;
  settings: GameSettings;
  players: PlayerState[];
  turnOrder: string[];
  currentTurnIndex: number;
  turnNumber: number;
  roundNumber: number;
  matchEndsAt: number | null;
  phase: TurnPhase;
  properties: Record<number, PropertyState>;
  lastDice: DiceResult | null;
  pendingTileIndex: number | null;
  auction: AuctionState | null;
  activeTrade: TradeOffer | null;
  lastCard: ActiveCardDisplay | null;
  debt: DebtState | null;
  freeParkingPot: number;
  winnerId: string | null;
  finishReason: 'lastChef' | 'roundLimit' | 'deadline' | null;
  finalStandings: { playerId: string; netWorth: number }[] | null;
  logs: LogEntry[];
  heatLevel: number;
  activeMutator: HaflaMutator | null;
  pendingBoon: PendingBoonChoice | null;
  minigame: MinigameState | null;
  lastMinigameResult: MinigameResult | null;
}

export interface GameEvent {
  type:
    | 'diceRolled'
    | 'playerMoved'
    | 'propertyBought'
    | 'rentPaid'
    | 'cardDrawn'
    | 'jailed'
    | 'upgraded'
    | 'auctionStarted'
    | 'auctionBid'
    | 'auctionWon'
    | 'tradeProposed'
    | 'tradeCompleted'
    | 'bankrupt'
    | 'gameWon'
    | 'toast'
    | 'boonOffered'
    | 'boonChosen'
    | 'critRent'
    | 'lightningZap'
    | 'haflaHeatUp'
    | 'diceRerolled'
    | 'minigameStarted'
    | 'minigameFinished';
  playerId?: string;
  targetPlayerId?: string;
  tileIndex?: number;
  fromTile?: number;
  toTile?: number;
  steps?: number;
  amount?: number;
  dice?: [number, number];
  message?: string;
}

export type ClientMessage =
  | { type: 'createRoom'; playerName: string; piece?: PieceId; settings?: Partial<GameSettings> }
  | {
      type: 'joinRoom';
      roomCode: string;
      playerName: string;
      piece?: PieceId;
      reconnectToken?: string;
    }
  | { type: 'selectPiece'; piece: PieceId }
  | { type: 'setReady'; ready: boolean }
  | { type: 'updateSettings'; settings: Partial<GameSettings> }
  | { type: 'addBot'; name?: string }
  | { type: 'removeBot'; botId: string }
  | { type: 'startGame' }
  | { type: 'rollDice' }
  | { type: 'buyProperty' }
  | { type: 'declineProperty' }
  | { type: 'placeBid'; amount: number }
  | { type: 'passAuction' }
  | { type: 'endTurn' }
  | { type: 'buildUpgrade'; tileIndex: number }
  | { type: 'sellUpgrade'; tileIndex: number }
  | { type: 'mortgageProperty'; tileIndex: number }
  | { type: 'unmortgageProperty'; tileIndex: number }
  | { type: 'payBail' }
  | { type: 'useJailCard' }
  | { type: 'proposeTrade'; offer: Omit<TradeOffer, 'id' | 'fromPlayerId' | 'createdAt'> }
  | { type: 'respondTrade'; tradeId: string; accept: boolean }
  | { type: 'cancelTrade'; tradeId: string }
  | { type: 'declareBankruptcy' }
  | { type: 'chooseBoon'; boonId: string }
  | { type: 'rerollBoons' }
  | { type: 'rerollDice' }
  | { type: 'submitMinigameScore'; minigameId: string; score: number }
  | { type: 'leaveRoom' }
  | { type: 'ping' };

export type ServerMessage =
  | { type: 'joined'; roomCode: string; playerId: string; reconnectToken: string; state: GameState }
  | { type: 'state'; state: GameState; events?: GameEvent[] }
  | { type: 'error'; message: string; code?: 'SESSION_EXPIRED' | 'ROOM_EXPIRED' }
  | { type: 'pong'; serverTime: number };
