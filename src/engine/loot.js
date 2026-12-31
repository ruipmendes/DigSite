/** Weighted random pick from a list of entries that each carry a numeric weight. */
export function weightedPick(entries, weightKey = 'weight', rng = Math.random) {
  const total = entries.reduce((sum, e) => sum + (e[weightKey] || 0), 0);
  let r = rng() * total;
  for (const e of entries) {
    r -= e[weightKey] || 0;
    if (r <= 0) return e;
  }
  return entries[entries.length - 1];
}

/** The deepest tier whose minDepth is still <= the given depth. */
export function tierForDepth(theme, depth) {
  const tiers = [...theme.depths].sort((a, b) => a.minDepth - b.minDepth);
  let chosen = tiers[0];
  for (const t of tiers) if (depth >= t.minDepth) chosen = t;
  return chosen;
}

/**
 * Chatter-Level gate: the deepest a player of this level may dig.
 * Returns Infinity if no tier is locked to them. The cap is one meter short of
 * the shallowest tier whose minLevel they haven't reached.
 */
export function depthCapForLevel(theme, level) {
  const tiers = [...theme.depths].sort((a, b) => a.minDepth - b.minDepth);
  const locked = tiers.find((t) => (t.minLevel || 1) > level);
  return locked ? { cap: locked.minDepth - 1, nextTier: locked.name, needLevel: locked.minLevel } : { cap: Infinity };
}

/** Tiers newly unlocked when crossing from oldLevel to newLevel (by minLevel). */
export function tiersUnlockedBetween(theme, oldLevel, newLevel) {
  return theme.depths
    .filter((t) => (t.minLevel || 1) > oldLevel && (t.minLevel || 1) <= newLevel)
    .sort((a, b) => a.minDepth - b.minDepth);
}

/**
 * Roll a single find inside a given tier.
 * Two-stage: pick a rarity (weighted) from only the rarities that actually
 * exist in this tier, then pick a uniform item of that rarity. So shallow tiers
 * never roll mythic and deep tiers never waste a roll on junk — depth itself
 * shifts the odds, no per-tier weight tables needed.
 */
export function rollDig(theme, tier, rng = Math.random, luck = 0, globalItems = []) {
  // Rarity pick is driven by the TIER's rarities only, so depth scaling is
  // unchanged. Global items just join the item pool for a rarity the tier offers.
  const present = new Set(tier.items.map((i) => i.rarity));
  const rarities = theme.rarities.filter((r) => present.has(r.id));
  let rarity = weightedPick(rarities, 'weight', rng);

  // Luck (from Chatter Level): a chance to bump the roll up one rarity step,
  // if a rarer item exists in this tier. This is the "level improves your odds" perk.
  if (luck > 0 && rng() < luck) {
    const order = theme.rarities.map((r) => r.id); // index = rank, rarer later
    for (let j = order.indexOf(rarity.id) + 1; j < order.length; j++) {
      if (present.has(order[j])) { rarity = theme.rarities.find((r) => r.id === order[j]); break; }
    }
  }

  const pool = [
    ...tier.items.filter((i) => i.rarity === rarity.id),
    ...globalItems.filter((i) => i.rarity === rarity.id)
  ];
  const item = pool[Math.floor(rng() * pool.length)];
  const rarityDef = theme.rarities.find((r) => r.id === item.rarity) || rarity;

  return {
    item: item.name,
    emoji: item.emoji,
    image: item.image || null,
    value: item.value ?? 1,
    rarity: rarityDef.id,
    rarityLabel: rarityDef.label,
    rarityColor: rarityDef.color
  };
}
