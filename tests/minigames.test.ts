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

  it('generates bot scores within 35%-78% of max for each game, deterministic with rng and random by default', () => {
    for (const def of MINIGAME_CATALOG) {
      const low = generateBotMinigameScore(def.id, () => 0);
      const high = generateBotMinigameScore(def.id, () => 1);
      expect(low).toBe(Math.round(def.maxScore * 0.35));
      expect(high).toBe(Math.round(def.maxScore * 0.78));
      const random = generateBotMinigameScore(def.id);
      expect(random).toBeGreaterThanOrEqual(low);
      expect(random).toBeLessThanOrEqual(high);
    }
  });
});
