import type { MinigameDefinition, MinigameId } from './types.js';

export const MINIGAME_CATALOG: readonly MinigameDefinition[] = [
  {
    id: 'spit-carve',
    name: 'Spit Carve Frenzy',
    tagline: 'Slice the sizzling 90s HaTikva spit at lightning speed!',
    instructions: 'Tap SLICE or press SPACE rapidly! Avoid slicing during red BURNT flashes (-2).',
    emoji: '🔪',
    accentColor: '#f97316',
    durationMs: 7500,
    maxScore: 120,
  },
  {
    id: 'laffa-builder',
    name: 'Laffa Order Rush',
    tagline: "Shuk lunch rush! Nail every customer's 4-topping order!",
    instructions:
      'Click or press 1–6 to match the 4 toppings in order. +10 per laffa, -2 on mistake!',
    emoji: '🌯',
    accentColor: '#22c55e',
    durationMs: 9000,
    maxScore: 150,
  },
  {
    id: 'amba-pour',
    name: 'Precision Amba Pour',
    tagline: 'Stop the golden mango Amba meter right in the sweet spot!',
    instructions:
      '3 pitas! Tap STOP or press SPACE as close to the green bullseye as possible (up to 35 pts each).',
    emoji: '🥭',
    accentColor: '#facc15',
    durationMs: 9000,
    maxScore: 105,
  },
  {
    id: 'bamba-catch',
    name: 'Falling Bamba Catch',
    tagline: 'Catch falling Osem Bamba & Golden Pitas — dodge Misrad HaBriut!',
    instructions:
      'Move basket with Mouse, Touch, or Arrow/A-D keys. Bamba +5, Golden Pita +12, Audit Clipboard -10!',
    emoji: '🥜',
    accentColor: '#06b6d4',
    durationMs: 8500,
    maxScore: 160,
  },
] as const;

const MINIGAME_BY_ID: Record<MinigameId, MinigameDefinition> = {
  'spit-carve': MINIGAME_CATALOG[0],
  'laffa-builder': MINIGAME_CATALOG[1],
  'amba-pour': MINIGAME_CATALOG[2],
  'bamba-catch': MINIGAME_CATALOG[3],
};

export function getMinigameDefinition(gameId: MinigameId): MinigameDefinition {
  return MINIGAME_BY_ID[gameId];
}

export function pickRandomMinigame(rng: () => number = Math.random): MinigameDefinition {
  const idx = Math.min(
    MINIGAME_CATALOG.length - 1,
    Math.max(0, Math.floor(rng() * MINIGAME_CATALOG.length)),
  );
  return MINIGAME_CATALOG[idx];
}

export function clampMinigameScore(gameId: MinigameId, rawScore: number): number {
  const { maxScore } = getMinigameDefinition(gameId);
  const normalized = Number.isFinite(rawScore) ? Math.round(rawScore) : 0;
  return Math.max(0, Math.min(maxScore, normalized));
}

// Ordered from low to high; each row is an equally likely outcome. These
// counts assume a full attempt and are calibrated from mechanics, not playtest data.
const BOT_CARVES: readonly (readonly [cleanSlices: number, burntSlices: number])[] = [
  [16, 2],
  [18, 2],
  [19, 1],
  [20, 1],
  [21, 1],
  [22, 1],
  [24, 1],
  [25, 1],
  [26, 0],
  [29, 0],
];

const BOT_LAFFAS: readonly (readonly [orders: number, mistakesAfterScoring: number])[] = [
  [1, 1],
  [1, 0],
  [2, 2],
  [2, 1],
  [2, 1],
  [2, 0],
  [2, 0],
  [3, 2],
  [3, 1],
  [3, 0],
];

const BOT_CATCHES: readonly (readonly [
  bamba: number,
  pitas: number,
  auditsAfterScoring: number,
])[] = [
  [2, 1, 1],
  [3, 1, 1],
  [4, 0, 0],
  [2, 1, 0],
  [5, 0, 0],
  [3, 1, 0],
  [1, 2, 0],
  [6, 0, 0],
  [4, 1, 0],
  [2, 2, 0],
];

function unitRoll(rng: () => number): number {
  return Math.min(1, Math.max(0, rng())) || 0;
}

function pickBotOutcome<T>(outcomes: readonly T[], rng: () => number): T {
  return outcomes[Math.min(outcomes.length - 1, Math.floor(unitRoll(rng) * outcomes.length))];
}

// Meter travel in percentage points per millisecond, matching the arena's
// increasing speeds. Sample the absolute timing error independently per pita.
const AMBA_TRAVEL_PER_MS = [0.095, 0.137, 0.179];

export function generateBotMinigameScore(
  gameId: MinigameId,
  rng: () => number = Math.random,
): number {
  switch (gameId) {
    case 'spit-carve': {
      // 7.5s less two 850ms burns: about 2.8–5 clean taps/s of safe time.
      const [clean, burnt] = pickBotOutcome(BOT_CARVES, rng);
      return clean - 2 * burnt;
    }
    case 'laffa-builder': {
      // Read and enter 4 toppings per order: 4–12 correct picks across 9s.
      const [orders, mistakes] = pickBotOutcome(BOT_LAFFAS, rng);
      return 10 * orders - 2 * mistakes;
    }
    case 'amba-pour': {
      let score = 0;
      for (const speed of AMBA_TRAVEL_PER_MS) {
        const errorMs = 170 - 105 * unitRoll(rng);
        const miss = speed * errorMs;
        // Even the fastest bot response misses the 4.5-point bullseye band.
        score += miss <= 11 ? 25 : miss <= 20 ? 12 : 0;
      }
      return score;
    }
  }
  // Of roughly 20 items that reach the basket in an 8.5s run, the bot catches 3–6.
  const [bamba, pitas, audits] = pickBotOutcome(BOT_CATCHES, rng);
  return 5 * bamba + 12 * pitas - 10 * audits;
}
