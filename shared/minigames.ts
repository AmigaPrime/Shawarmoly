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

export function generateBotMinigameScore(
  gameId: MinigameId,
  rng: () => number = Math.random,
): number {
  const { maxScore } = getMinigameDefinition(gameId);
  const ratio = 0.35 + rng() * 0.43;
  return clampMinigameScore(gameId, maxScore * ratio);
}
