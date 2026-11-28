import { describe, expect, it } from 'bun:test';
import {
  MINIGAME_CATALOG,
  clampMinigameScore,
  generateBotMinigameScore,
  getMinigameDefinition,
  pickRandomMinigame,
} from '../shared/minigames';

describe('Shawarma Mini-Game Catalog & Helpers', () => {
  it('defines 4 unique mini-games with valid metadata and resolves each by id', () => {
    expect(MINIGAME_CATALOG.length).toBe(4);
    const ids = new Set(MINIGAME_CATALOG.map((g) => g.id));
    expect(ids.size).toBe(4);
    for (const def of MINIGAME_CATALOG) {
      expect(getMinigameDefinition(def.id)).toBe(def);
      expect(def.name.length).toBeGreaterThan(0);
      expect(def.durationMs).toBeGreaterThan(0);
      expect(def.maxScore).toBeGreaterThan(0);
      expect(def.accentColor).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('picks mini-games deterministically with injected rng, clamps out-of-range rng, and supports default Math.random', () => {
    expect(pickRandomMinigame(() => 0).id).toBe(MINIGAME_CATALOG[0]!.id);
    expect(pickRandomMinigame(() => 0.26).id).toBe(MINIGAME_CATALOG[1]!.id);
    expect(pickRandomMinigame(() => 0.51).id).toBe(MINIGAME_CATALOG[2]!.id);
    expect(pickRandomMinigame(() => 0.99).id).toBe(MINIGAME_CATALOG[3]!.id);
    // Out-of-range rng values clamp to the first / last entry
    expect(pickRandomMinigame(() => 5).id).toBe(MINIGAME_CATALOG[3]!.id);
    expect(pickRandomMinigame(() => -5).id).toBe(MINIGAME_CATALOG[0]!.id);
    // Default rng
    const def = pickRandomMinigame();
    expect(MINIGAME_CATALOG).toContain(def);
  });

  it('clamps and rounds scores, treating non-finite values as 0', () => {
    const spit = getMinigameDefinition('spit-carve');
    expect(clampMinigameScore('spit-carve', 42.4)).toBe(42);
    expect(clampMinigameScore('spit-carve', 42.6)).toBe(43);
    expect(clampMinigameScore('spit-carve', -10)).toBe(0);
    expect(clampMinigameScore('spit-carve', 99999)).toBe(spit.maxScore);
    expect(clampMinigameScore('spit-carve', Number.NaN)).toBe(0);
    expect(clampMinigameScore('spit-carve', Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampMinigameScore('bamba-catch', 99999)).toBe(
      getMinigameDefinition('bamba-catch').maxScore,
    );
  });

  // Targets are attainable full-attempt examples, not measured skill percentiles.
  const profiles = [
    // 27 safe taps in 5.8s, or 32 for a fast carver.
    { id: 'spit-carve', min: 12, middle: 20, max: 29, competent: 27, strong: 32 },
    // Three clean orders; four orders with one mistake.
    { id: 'laffa-builder', min: 8, middle: 20, max: 30, competent: 30, strong: 38 },
    // Two good stops and a miss; three good stops.
    { id: 'amba-pour', min: 12, middle: 24, max: 62, competent: 50, strong: 75 },
    // Two Bambas and two pitas; eight Bambas on a suitable spawn seed.
    { id: 'bamba-catch', min: 12, middle: 27, max: 34, competent: 34, strong: 40 },
  ] as const;

  for (const { id, min, middle, max, competent, strong } of profiles) {
    it(`${id} has bounded bot scores and favors attainable mobile scores`, () => {
      expect(generateBotMinigameScore(id, () => 0)).toBe(min);
      expect(generateBotMinigameScore(id, () => 0.5)).toBe(middle);
      expect(generateBotMinigameScore(id, () => 1)).toBe(max);
      expect(max).toBeLessThan(strong);

      let wins = 0;
      const buckets = 20;
      // Midpoint samples of the uniform RNG. Amba uses three independent
      // draws, so cover the Cartesian product instead of repeating one roll.
      const combinations = id === 'amba-pour' ? buckets ** 3 : buckets;
      for (let sample = 0; sample < combinations; sample++) {
        let digits = sample;
        const score = generateBotMinigameScore(id, () => {
          const roll = ((digits % buckets) + 0.5) / buckets;
          digits = Math.floor(digits / buckets);
          return roll;
        });
        expect(score).toBeGreaterThanOrEqual(min);
        expect(score).toBeLessThanOrEqual(max);
        if (competent > score) wins++;
      }
      expect(wins / combinations).toBeGreaterThanOrEqual(0.9);
    });
  }

  it('scores Amba timing errors independently against each round speed', () => {
    let round = 0;
    const rolls = [0, 1, 1];
    expect(generateBotMinigameScore('amba-pour', () => rolls[round++])).toBe(12 + 25 + 12);
    expect(round).toBe(3);
  });
});
