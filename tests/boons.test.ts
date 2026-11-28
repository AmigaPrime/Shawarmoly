import { describe, expect, it } from 'bun:test';
import {
  BOON_GODS,
  BOON_TEMPLATES,
  HAFLA_MUTATORS,
  RARITY_META,
  RARITY_ORDER,
  createBoonInstance,
  generateBoonChoices,
  getBoonValue,
  hasBoon,
  pickHaflaMutator,
  rollBoonRarity,
} from '../shared/boons';
import type { BoonEffectId, BoonInstance } from '../shared/types';

describe('Shawarmoly Roguelike Boons & Hafla Mutators Catalog', () => {
  it('defines 6 gods, 4 rarities, 18 boon templates, and 6 hafla mutators with valid metadata', () => {
    expect(Object.keys(BOON_GODS).length).toBe(6);
    for (const god of Object.values(BOON_GODS)) {
      expect(god.name.length).toBeGreaterThan(0);
      expect(god.title.length).toBeGreaterThan(0);
      expect(god.quote.length).toBeGreaterThan(0);
      expect(god.color.startsWith('#')).toBe(true);
      expect(god.emoji.length).toBeGreaterThan(0);
    }

    expect(RARITY_ORDER).toEqual(['common', 'rare', 'epic', 'heroic']);
    for (const rarity of RARITY_ORDER) {
      expect(RARITY_META[rarity].label.length).toBeGreaterThan(0);
      expect(RARITY_META[rarity].color.startsWith('#')).toBe(true);
      expect(RARITY_META[rarity].bg.startsWith('#')).toBe(true);
    }

    const templateIds = Object.keys(BOON_TEMPLATES) as BoonEffectId[];
    expect(templateIds.length).toBe(18);
    for (const id of templateIds) {
      const tpl = BOON_TEMPLATES[id];
      expect(tpl.effectId).toBe(id);
      expect(BOON_GODS[tpl.godId]).toBeDefined();
      expect(tpl.values.length).toBe(4);
      expect(tpl.values[0]).toBeLessThan(tpl.values[1]);
      expect(tpl.values[1]).toBeLessThan(tpl.values[2]);
      expect(tpl.values[2]).toBeLessThan(tpl.values[3]);
      expect(tpl.formatDescription(tpl.values[0]).length).toBeGreaterThan(5);
    }

    expect(HAFLA_MUTATORS.length).toBe(6);
    for (const mut of HAFLA_MUTATORS) {
      expect(mut.name.length).toBeGreaterThan(0);
      expect(mut.description.length).toBeGreaterThan(0);
    }
  });

  it('creates BoonInstance with and without suffix, and rolls rarities deterministically & by heatLevel', () => {
    const noSuffix = createBoonInstance('rentBoost', 'rare');
    expect(noSuffix.id).toBe('rentBoost:rare');
    expect(noSuffix.value).toBe(35);
    expect(noSuffix.godId).toBe('zohar');

    const withSuffix = createBoonInstance('skhugCrit', 'heroic', '2');
    expect(withSuffix.id).toBe('skhugCrit:heroic:2');
    expect(withSuffix.value).toBe(55);

    expect(rollBoonRarity(1, () => 0)).toBe('heroic');
    expect(rollBoonRarity(1, () => 0.1)).toBe('epic');
    expect(rollBoonRarity(1, () => 0.3)).toBe('rare');
    expect(rollBoonRarity(1, () => 0.99)).toBe('common');

    // High heat raises thresholds (still returns valid rarity, including default rng call)
    expect(rollBoonRarity(10, () => 0.2)).toBe('heroic');
    expect(RARITY_ORDER).toContain(rollBoonRarity(2));
  });

  it('generates 3 distinct boon choices, upgrades owned rarities, and falls back when nearly maxed', () => {
    // Fresh player -> 3 distinct choices
    const fresh = generateBoonChoices([], 1, () => 0.5);
    expect(fresh.length).toBe(3);
    expect(new Set(fresh.map((b) => b.effectId)).size).toBe(3);

    // Default rng argument
    const defaultChoices = generateBoonChoices([], 1);
    expect(defaultChoices.length).toBe(3);

    // Owned at common -> forces at least rare when picked
    const allIds = Object.keys(BOON_TEMPLATES) as BoonEffectId[];
    const allCommon: BoonInstance[] = allIds.map((id) => createBoonInstance(id, 'common'));
    const upgraded = generateBoonChoices(allCommon, 1, () => 0.99);
    expect(upgraded.length).toBe(3);
    for (const pick of upgraded) {
      expect(RARITY_ORDER.indexOf(pick.rarity)).toBeGreaterThanOrEqual(1);
    }

    // 16 maxed at heroic -> only 2 nonMaxed remain (< 3), so pool falls back to allIds
    const mostlyHeroic: BoonInstance[] = allIds
      .slice(0, 16)
      .map((id) => createBoonInstance(id, 'heroic'));
    const fallbackChoices = generateBoonChoices(mostlyHeroic, 1, () => 0.25);
    expect(fallbackChoices.length).toBe(3);
    expect(new Set(fallbackChoices.map((b) => b.effectId)).size).toBe(3);
  });

  it('checks getBoonValue, hasBoon, and pickHaflaMutator accurately', () => {
    const boons: BoonInstance[] = [
      createBoonInstance('goBonus', 'common'),
      createBoonInstance('goBonus', 'epic'),
      createBoonInstance('luckySeven', 'rare'),
    ];

    expect(getBoonValue(boons, 'goBonus')).toBe(180);
    expect(getBoonValue(boons, 'luckySeven')).toBe(120);
    expect(getBoonValue(boons, 'skhugCrit')).toBe(0);

    expect(hasBoon(boons, 'luckySeven')).toBe(true);
    expect(hasBoon(boons, 'skhugCrit')).toBe(false);

    expect(pickHaflaMutator(1, () => 0).id).toBe(HAFLA_MUTATORS[0]!.id);
    expect(pickHaflaMutator(2, () => 0).id).toBe(HAFLA_MUTATORS[1]!.id);
    expect(HAFLA_MUTATORS).toContain(pickHaflaMutator(3));
  });
});
