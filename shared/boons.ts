import { HAFLA_VALUES, MAX_PASSIVE_INCOME } from './constants.js';
import type {
  BoonEffectId,
  BoonGod,
  BoonGodId,
  BoonInstance,
  BoonRarity,
  HaflaMutator,
} from './types.js';

export const BOON_GODS: Record<BoonGodId, BoonGod> = {
  zohar: {
    id: 'zohar',
    name: 'Zohar',
    title: 'King of the Spit',
    quote: 'The cassette plays on, and the shekels flow like gold.',
    color: '#facc15',
    emoji: '👑',
  },
  ambaZeus: {
    id: 'ambaZeus',
    name: 'Amba Zeus',
    title: 'Lord of Mango Thunder',
    quote: "May mango lightning strike every rival's laffa!",
    color: '#f97316',
    emoji: '🥭',
  },
  eyalShani: {
    id: 'eyalShani',
    name: 'Eyal Shani',
    title: 'Oracle of the Cauliflower',
    quote: 'Feel the roasted poetry inside every crispy pita.',
    color: '#ef4444',
    emoji: '🔥',
  },
  savtaRuthi: {
    id: 'savtaRuthi',
    name: 'Savta Ruthi',
    title: 'Guardian of the Shuk',
    quote: 'Have you eaten, motek? Take a discount and a Tupperware.',
    color: '#14b8a6',
    emoji: '👵',
  },
  woltHermes: {
    id: 'woltHermes',
    name: 'Wolt Hermes',
    title: 'God of Turbo Delivery',
    quote: 'Faster than a Sherut cutting across Ayalon at midnight!',
    color: '#06b6d4',
    emoji: '🛵',
  },
  skhugAres: {
    id: 'skhugAres',
    name: 'Skhug Ares',
    title: 'God of Mangal Chaos',
    quote: 'Double the spice, double the rent, zero mercy!',
    color: '#a855f7',
    emoji: '🌶️',
  },
};

export const RARITY_ORDER: readonly BoonRarity[] = ['common', 'rare', 'epic', 'heroic'] as const;

export const RARITY_META: Record<BoonRarity, { label: string; color: string; bg: string }> = {
  common: { label: 'Common', color: '#cbd5e1', bg: '#334155' },
  rare: { label: 'Rare', color: '#38bdf8', bg: '#0c4a6e' },
  epic: { label: 'Epic', color: '#c084fc', bg: '#581c87' },
  heroic: { label: 'Heroic', color: '#facc15', bg: '#713f12' },
};

export interface BoonTemplate {
  effectId: BoonEffectId;
  godId: BoonGodId;
  name: string;
  values: readonly [number, number, number, number];
  formatDescription: (value: number) => string;
}

export const BOON_TEMPLATES: Record<BoonEffectId, BoonTemplate> = {
  rentBoost: {
    effectId: 'rentBoost',
    godId: 'zohar',
    name: 'Golden Cassette',
    values: [5, 10, 15, 22],
    formatDescription: (v) => `Collect +${v}% rent on all your properties.`,
  },
  goBonus: {
    effectId: 'goBonus',
    godId: 'zohar',
    name: 'Tahana Encore',
    values: [15, 25, 40, 60],
    formatDescription: (v) => `Collect +₪${v} extra every time you pass Tahana Merkazit (GO).`,
  },
  passiveIncome: {
    effectId: 'passiveIncome',
    godId: 'zohar',
    name: 'Royal Spit Royalties',
    values: [4, 6, 9, 12],
    formatDescription: (v) =>
      `Earn ₪${v} per unmortgaged property per turn, up to ₪${MAX_PASSIVE_INCOME}.`,
  },
  doublesLightning: {
    effectId: 'doublesLightning',
    godId: 'ambaZeus',
    name: 'Mango Thunderbolt',
    values: [5, 8, 12, 18],
    formatDescription: (v) => `Rolling Doubles zaps every rival chef for ₪${v}.`,
  },
  taxSiphon: {
    effectId: 'taxSiphon',
    godId: 'ambaZeus',
    name: 'Amba Siphon',
    values: [6, 10, 15, 20],
    formatDescription: (v) =>
      `Receive up to ₪${v} from a rival's paid tax; split up to 25% with other siphoners.`,
  },
  cardBonus: {
    effectId: 'cardBonus',
    godId: 'ambaZeus',
    name: 'Golden Pickle Jar',
    values: [8, 14, 20, 30],
    formatDescription: (v) => `Drawing Amba Rush or Savta's Secret also pays you +₪${v}.`,
  },
  buildDiscount: {
    effectId: 'buildDiscount',
    godId: 'eyalShani',
    name: 'Cauliflower Poetics',
    values: [5, 9, 14, 20],
    formatDescription: (v) => `${v}% off buying properties and building Pita Bastas / Palaces.`,
  },
  pitaSurcharge: {
    effectId: 'pitaSurcharge',
    godId: 'eyalShani',
    name: 'Artisanal Pita Surcharge',
    values: [4, 7, 10, 15],
    formatDescription: (v) =>
      `Rivals landing on your tile pay an extra +₪${v} Artisanal Pita Surcharge.`,
  },
  upgradedBoost: {
    effectId: 'upgradedBoost',
    godId: 'eyalShani',
    name: 'Tomato Cathedral',
    values: [8, 14, 20, 30],
    formatDescription: (v) => `+${v}% bonus rent on your properties with Pita Bastas or Palaces.`,
  },
  rentShield: {
    effectId: 'rentShield',
    godId: 'savtaRuthi',
    name: 'Tupperware Armor',
    values: [6, 10, 15, 22],
    formatDescription: (v) => `Pay ${v}% less rent when landing on rival chefs' properties.`,
  },
  auditImmunity: {
    effectId: 'auditImmunity',
    godId: 'savtaRuthi',
    name: 'Burekas Bribe',
    values: [15, 25, 35, 50],
    formatDescription: (v) => `Free Misrad HaBriut bail + ${v}% discount on all taxes.`,
  },
  shukBargain: {
    effectId: 'shukBargain',
    godId: 'savtaRuthi',
    name: 'Shuk Haggler',
    values: [25, 50, 75, 100],
    formatDescription: (v) => `Pay ${v}% less interest when unmortgaging. Principal is unchanged.`,
  },
  turboReroll: {
    effectId: 'turboReroll',
    godId: 'woltHermes',
    name: 'Ayalon Nitro',
    values: [4, 8, 12, 18],
    formatDescription: (v) => `Refill 1 Fated Dash every turn & gain +₪${v} whenever you Dash.`,
  },
  hubMaster: {
    effectId: 'hubMaster',
    godId: 'woltHermes',
    name: 'Sherut Express Network',
    values: [12, 20, 30, 45],
    formatDescription: (v) => `+${v}% rent on Delivery Hubs & Utilities you own.`,
  },
  luckySeven: {
    effectId: 'luckySeven',
    godId: 'woltHermes',
    name: 'Lucky Sheva Sprint',
    values: [8, 14, 20, 30],
    formatDescription: (v) => `Rolling a 7 grants +₪${v}.`,
  },
  skhugCrit: {
    effectId: 'skhugCrit',
    godId: 'skhugAres',
    name: 'Yemenite Critical Heat',
    values: [6, 10, 15, 20],
    formatDescription: (v) => `${v}% chance for 1.5× critical rent, before discounts and caps.`,
  },
  passSteal: {
    effectId: 'passSteal',
    godId: 'skhugAres',
    name: 'Mangal Drive-By',
    values: [5, 8, 12, 16],
    formatDescription: (v) => `Steal ₪${v} from every rival chef you pass during your move.`,
  },
  auctionRebate: {
    effectId: 'auctionRebate',
    godId: 'skhugAres',
    name: 'Hafla Hype Cashback',
    values: [5, 9, 14, 20],
    formatDescription: (v) => `Get ${v}% of your winning auction bid back as cashback.`,
  },
};

export const HAFLA_MUTATORS: readonly HaflaMutator[] = [
  {
    id: 'rushHour',
    name: 'Rush Hour on Ayalon',
    description: `+${HAFLA_VALUES.rushHour}% rent on all properties this round.`,
    emoji: '🚗',
    color: '#ef4444',
  },
  {
    id: 'ambaFlood',
    name: 'Amba Flood',
    description: `Passing Tahana Merkazit (GO) pays +₪${HAFLA_VALUES.ambaFlood} extra.`,
    emoji: '🥭',
    color: '#f97316',
  },
  {
    id: 'sherutStrike',
    name: 'Sherut Taxi Strike',
    description: `All Delivery Hubs charge +${HAFLA_VALUES.sherutStrike}% rent this round.`,
    emoji: '🚐',
    color: '#eab308',
  },
  {
    id: 'haflaNight',
    name: '90s Hafla Night',
    description: `Rolling Doubles awards +₪${HAFLA_VALUES.haflaNight} hype cash (unless jailed).`,
    emoji: '🎶',
    color: '#a855f7',
  },
  {
    id: 'auditBlitz',
    name: 'Misrad HaBriut Blitz',
    description: `Board taxes are ${HAFLA_VALUES.auditBlitz}% higher this round.`,
    emoji: '📋',
    color: '#64748b',
  },
  {
    id: 'shukSale',
    name: 'Shuk Closing Sale',
    description: `${HAFLA_VALUES.shukSale}% off buying any unowned property this round.`,
    emoji: '🛒',
    color: '#14b8a6',
  },
] as const;

export function createBoonInstance(
  effectId: BoonEffectId,
  rarity: BoonRarity,
  suffix?: string,
): BoonInstance {
  const template = BOON_TEMPLATES[effectId];
  const value = template.values[RARITY_ORDER.indexOf(rarity)];
  return {
    id: suffix ? `${effectId}:${rarity}:${suffix}` : `${effectId}:${rarity}`,
    effectId,
    godId: template.godId,
    rarity,
    name: template.name,
    description: template.formatDescription(value),
    value,
  };
}

export function rollBoonRarity(heatLevel: number, rng: () => number = Math.random): BoonRarity {
  const bonus = Math.max(0, heatLevel - 1) * 0.06;
  const heroicThreshold = Math.min(0.25, 0.05 + bonus * 0.5);
  const epicThreshold = heroicThreshold + Math.min(0.3, 0.14 + bonus * 0.8);
  const rareThreshold = epicThreshold + Math.min(0.35, 0.28 + bonus);
  const roll = rng();
  if (roll < heroicThreshold) return 'heroic';
  if (roll < epicThreshold) return 'epic';
  if (roll < rareThreshold) return 'rare';
  return 'common';
}

export function generateBoonChoices(
  ownedBoons: readonly BoonInstance[],
  heatLevel: number,
  rng: () => number = Math.random,
): BoonInstance[] {
  const ownedRarityIndex = new Map<BoonEffectId, number>();
  for (const boon of ownedBoons) {
    const idx = RARITY_ORDER.indexOf(boon.rarity);
    ownedRarityIndex.set(boon.effectId, Math.max(ownedRarityIndex.get(boon.effectId) ?? -1, idx));
  }

  const allIds = Object.keys(BOON_TEMPLATES) as BoonEffectId[];
  const nonMaxed = allIds.filter(
    (id) => (ownedRarityIndex.get(id) ?? -1) < RARITY_ORDER.length - 1,
  );
  const pool = nonMaxed.length >= 3 ? [...nonMaxed] : [...allIds];

  const picks: BoonInstance[] = [];
  const count = Math.min(3, pool.length);
  for (let i = 0; i < count; i++) {
    const pickIdx = i + Math.floor(rng() * (pool.length - i));
    const chosenId = pool[pickIdx];
    pool[pickIdx] = pool[i];
    pool[i] = chosenId;

    const ownedIdx = ownedRarityIndex.get(chosenId) ?? -1;
    const rolledIdx = RARITY_ORDER.indexOf(rollBoonRarity(heatLevel, rng));
    const finalIdx = Math.min(RARITY_ORDER.length - 1, Math.max(rolledIdx, ownedIdx + 1));
    picks.push(createBoonInstance(chosenId, RARITY_ORDER[finalIdx], String(i + 1)));
  }

  return picks;
}

export function getBoonValue(boons: readonly BoonInstance[], effectId: BoonEffectId): number {
  let best = 0;
  for (const boon of boons) {
    if (boon.effectId === effectId && boon.value > best) {
      best = boon.value;
    }
  }
  return best;
}

export function hasBoon(boons: readonly BoonInstance[], effectId: BoonEffectId): boolean {
  return boons.some((boon) => boon.effectId === effectId);
}

export function pickHaflaMutator(heatLevel: number, rng: () => number = Math.random): HaflaMutator {
  const offset = Math.max(0, heatLevel - 1);
  const idx = (offset + Math.floor(rng() * HAFLA_MUTATORS.length)) % HAFLA_MUTATORS.length;
  return HAFLA_MUTATORS[idx];
}
