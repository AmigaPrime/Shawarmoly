import type { ColorGroup, PieceDefinition } from './types.js';

// Bump whenever GameState, PlayerState, PropertyState, or core rules change so
// active Redis rooms and browser sessions reset cleanly instead of hitting stale schemas.
export const GAME_SCHEMA_VERSION = 5;

export const CURRENCY_SYMBOL = '₪';

export const MAX_PLAYERS = 8;
export const MIN_PLAYERS = 2;
export const BOARD_SIZE = 40;

export const DEFAULT_STARTING_CASH = 1500;
export const PASS_GO_BONUS = 200;
export const MAX_GAME_ROUNDS = 12;
export const MATCH_DURATION_MS = 60 * 60 * 1000;
export const FREE_PARKING_POT_CAP = PASS_GO_BONUS;
export const MAX_PASSIVE_INCOME = 60;
export const RENT_SOFT_CAP_RATIO = 0.3;
export const RENT_HARD_CAP_RATIO = 0.65;

export const JAIL_TILE_INDEX = 10;
export const GO_TO_JAIL_TILE_INDEX = 30;
export const FREE_PARKING_TILE_INDEX = 20;

export const JAIL_BAIL = 50;
export const MAX_JAIL_TURNS = 3;

export const AUCTION_DURATION_MS = 18000;
export const AUCTION_EXTEND_MS = 7000;
export const BOT_ACTION_DELAY_MS = 750;

export const MAX_REROLL_TOKENS = 3;
export const STARTING_REROLL_TOKENS = 1;
export const BOON_REROLLS_PER_OFFER = 1;
export const HEAT_RENT_STEP = 0.025;

export const HAFLA_VALUES = {
  rushHour: 10,
  ambaFlood: 40,
  sherutStrike: 35,
  haflaNight: 30,
  auditBlitz: 25,
  shukSale: 10,
} as const;

export const MINIGAME_BASE_STAKE = 25;
export const MINIGAME_HEAT_STAKE_STEP = 5;
export const MINIGAME_MAX_STAKE = 60;
export const MINIGAME_SERVER_GRACE_MS = 6000;
// Time for the dice, board hops, and versus intro before the game clock needs to start.
export const MINIGAME_START_BUFFER_MS = 12_000;

export const PIECE_CATALOG: readonly PieceDefinition[] = [
  { id: 'chef-hat', name: "Shani's Toque", color: '#ef4444', emoji: '👨‍🍳' },
  { id: 'shawarma-spit', name: 'HaTikva Spit', color: '#f97316', emoji: '🥙' },
  { id: 'pita-wrap', name: 'Mega Laffa', color: '#eab308', emoji: '🌯' },
  { id: 'garlic-bottle', name: 'Amba Squeeze', color: '#22c55e', emoji: '🥭' },
  { id: 'falafel-ball', name: 'Kadur Falafel', color: '#06b6d4', emoji: '🧆' },
  { id: 'delivery-scooter', name: 'Wolt Scooter', color: '#3b82f6', emoji: '🛵' },
  { id: 'chili-pepper', name: 'Skhug Chili', color: '#a855f7', emoji: '🌶️' },
  { id: 'golden-tongs', name: 'Mangal Tongs', color: '#ec4899', emoji: '🔥' },
] as const;

export const COLOR_GROUP_HEX: Record<ColorGroup, string> = {
  brown: '#8b4513',
  lightBlue: '#38bdf8',
  pink: '#f472b6',
  orange: '#fb923c',
  red: '#ef4444',
  yellow: '#facc15',
  green: '#22c55e',
  darkBlue: '#2563eb',
};

export const COLOR_GROUP_NAMES: Record<ColorGroup, string> = {
  brown: 'South TLV Classics',
  lightBlue: 'Haifa Spit Wars',
  pink: 'Shuk Machne Yehuda',
  orange: 'Ramat Gan Titans',
  red: 'Galilee & North',
  yellow: 'Tel Aviv Food Icons',
  green: '90s Israel Nostalgia',
  darkBlue: 'Shawarma Empire Thrones',
};

export const BOT_NAMES: readonly string[] = [
  'Chef Eyal',
  'Savta Ruthi',
  'Aharoni Bot',
  'Assaf Sizzle',
  'Haim Laffa',
  'Amba Avi',
  'Pita Dudu',
  'Bamba Benny',
] as const;
