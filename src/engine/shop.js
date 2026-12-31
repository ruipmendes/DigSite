/** Cost to buy the next level of an upgrade (buying from `currentLevel`). */
export function upgradeCost(def, currentLevel) {
  return Math.round(def.baseCost * Math.pow(def.costGrowth ?? 1.7, currentLevel));
}

/**
 * Aggregate a player's owned upgrade levels into the modifiers the dig loop uses.
 *   reachBonus         extra meters per dig
 *   hazardReductionPct fraction to cut cave-in chance by (capped)
 *   charmLuck          flat luck added on top of Chatter-Level luck
 *   valueMult          multiplier on a find's currency value
 */
export function computeMods(theme, upLevels = {}) {
  const cfg = theme.shop?.config ?? {};
  const defs = theme.shop?.upgrades ?? [];
  let reachBonus = 0, hazardReductionPct = 0, charmLuck = 0, valueMult = 1;

  for (const def of defs) {
    const lvl = upLevels[def.id] || 0;
    if (!lvl) continue;
    switch (def.effect) {
      case 'reach': reachBonus += def.perLevel * lvl; break;
      case 'hazardReduction': hazardReductionPct += def.perLevel * lvl; break;
      case 'luck': charmLuck += def.perLevel * lvl; break;
      case 'value': valueMult += def.perLevel * lvl; break;
    }
  }
  hazardReductionPct = Math.min(cfg.hazardReductionMax ?? 0.85, hazardReductionPct);
  return { reachBonus, hazardReductionPct, charmLuck, valueMult };
}
