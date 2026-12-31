/**
 * Build the xp -> level function for a theme's leveling config.
 *
 * Preferred: a power curve (`xpCurve: { xpBase, xpExponent }`) so early levels
 * come fast and deep ones get much slower — the long-term loyalty grind that
 * keeps the deepest tiers out of reach in a single session. Level L needs
 * `xpBase * L^xpExponent` total XP, which inverts cleanly.
 *
 * Fallback: flat `xpPerLevel` (linear).
 */
export function makeLevelFn(leveling = {}) {
  const c = leveling.xpCurve;
  if (c && c.xpBase) {
    const base = c.xpBase;
    const exp = c.xpExponent ?? 2;
    return (xp) => Math.max(1, Math.floor(Math.pow(Math.max(0, xp) / base, 1 / exp)));
  }
  const per = leveling.xpPerLevel ?? 100;
  return (xp) => Math.floor(Math.max(0, xp) / per) + 1;
}

/** Total XP required to reach a level (inverse of makeLevelFn). For display. */
export function xpForLevel(leveling, level) {
  const c = leveling.xpCurve;
  if (c && c.xpBase) return Math.ceil(c.xpBase * Math.pow(level, c.xpExponent ?? 2));
  return (leveling.xpPerLevel ?? 100) * (level - 1);
}
