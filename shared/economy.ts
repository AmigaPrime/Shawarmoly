import { getBoonValue } from './boons.js';
import { HAFLA_VALUES, RENT_HARD_CAP_RATIO, RENT_SOFT_CAP_RATIO } from './constants.js';
import type { BoardTile, GameState, PlayerState, PropertyState } from './types.js';

export function getEffectivePrice(
  state: GameState,
  player: PlayerState,
  basePrice: number,
  isPropertyPurchase = false,
): number {
  if (basePrice <= 0 || !state.settings.roguelikeMode) return basePrice;
  let discountPct = getBoonValue(player.boons, 'buildDiscount');
  if (isPropertyPurchase && state.activeMutator?.id === 'shukSale') {
    discountPct += HAFLA_VALUES.shukSale;
  }
  const cappedDiscount = Math.min(30, discountPct);
  return Math.round(basePrice * (1 - cappedDiscount / 100));
}

export function mortgagePrincipal(tile: BoardTile): number {
  return tile.mortgageValue ?? Math.floor((tile.price ?? 0) / 2);
}

export function getUnmortgageCost(state: GameState, player: PlayerState, tile: BoardTile): number {
  const principal = mortgagePrincipal(tile);
  const discount = state.settings.roguelikeMode ? getBoonValue(player.boons, 'shukBargain') : 0;
  return principal + Math.ceil((principal * (100 - discount)) / 1000);
}

export function propertyEquity(tile: BoardTile, property: PropertyState): number {
  return (
    (tile.price ?? 0) +
    Math.floor((tile.houseCost ?? 0) * property.level * 0.5) -
    (property.mortgaged ? mortgagePrincipal(tile) : 0)
  );
}

// Above the soft cap, each additional shekel contributes less, approaching but never
// exceeding the rounded-down hard cap. Apply once after all rent modifiers.
export function balanceRent(startingCash: number, nominalRent: number): number {
  const soft = startingCash * RENT_SOFT_CAP_RATIO;
  const hard = Math.floor(startingCash * RENT_HARD_CAP_RATIO);
  const span = hard - soft;
  const excess = nominalRent - soft;
  return Math.round(excess <= 0 ? nominalRent : soft + (span * excess) / (span + excess));
}
