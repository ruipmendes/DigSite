import { rollDig, tierForDepth, depthCapForLevel, tiersUnlockedBetween } from './loot.js';
import { upgradeCost, computeMods } from './shop.js';

/** XP a dig is worth. Rarer = more, so loyal diggers climb faster. */
function xpFor(result) {
  return 5 + Math.round(Math.sqrt(result.value));
}

function randInt(min, max, rng) {
  return Math.floor(min + rng() * (max - min + 1));
}

/**
 * The theme-agnostic game brain. Knows about commands, loot tables, cooldowns,
 * depth/tiers and hazards — never about "digging" specifically. The theme pack
 * supplies flavor + numbers; chat/overlay layers supply the I/O.
 */
export class Engine {
  constructor(theme, db, opts = {}) {
    this.theme = theme;
    this.themeId = theme.id || 'default';
    this.globalItems = opts.globalItems || []; // cross-theme loot pool
    this.db = db;
    const cooldownSeconds = opts.cooldownSeconds ?? theme.cooldownSeconds ?? 20;
    this.cooldownMs = cooldownSeconds * 1000;
    this.reach = theme.mechanics?.digReach ?? { min: 5, max: 11 };
    this.caveInLoss = theme.mechanics?.caveIn?.depthLossPct ?? 0.3;
    this.unit = theme.unit || 'm';
    const lv = theme.leveling ?? {};
    this.luckPerLevel = lv.luckPerLevel ?? 0.01;
    this.luckMax = lv.luckMax ?? 0.5;
    this.presenceXp = lv.presenceXp ?? 1;
    this.presenceCooldownMs = (lv.presenceCooldownSeconds ?? 30) * 1000;
    this.presenceAt = new Map(); // userId -> last presence-xp time (in-memory throttle)
    this.shopDefs = theme.shop?.upgrades ?? [];
    this.luckCombinedMax = theme.shop?.config?.luckCombinedMax ?? this.luckMax;
  }

  /**
   * Reward being present in chat (any message) with a little XP, throttled per
   * user. This is what makes it a *Chatter* Level — lurkers climb too, not just
   * diggers. Returns the updated player if XP was granted, else null.
   */
  chatPresence(userId, username, now = Date.now()) {
    if (this.presenceXp <= 0) return null;
    const last = this.presenceAt.get(userId);
    if (last !== undefined && now - last < this.presenceCooldownMs) return null;
    this.presenceAt.set(userId, now);
    this.db.upsertPlayer(userId, username);
    return this.db.addXp(userId, this.presenceXp);
  }

  /** The shop as this player sees it: each upgrade with their level + next cost. */
  getShop(userId) {
    const levels = this.db.getUpgrades(userId, this.themeId);
    return this.shopDefs.map((def) => {
      const level = levels[def.id] || 0;
      const maxed = level >= def.maxLevel;
      return {
        id: def.id, name: def.name, emoji: def.emoji, desc: def.desc,
        effect: def.effect, perLevel: def.perLevel,
        level, maxLevel: def.maxLevel,
        nextCost: maxed ? null : upgradeCost(def, level),
        toolName: def.levelNames?.[level] ?? null
      };
    });
  }

  /** Buy the next level of an upgrade. Returns {ok, reason?, ...details}. */
  buy(userId, username, upgradeId) {
    this.db.upsertPlayer(userId, username);
    const def = this.shopDefs.find((u) => u.id === (upgradeId || '').toLowerCase());
    if (!def) return { ok: false, reason: 'unknown' };

    const level = this.db.getUpgradeLevel(userId, this.themeId, def.id);
    if (level >= def.maxLevel) return { ok: false, reason: 'maxed', def, level };

    const cost = upgradeCost(def, level);
    const have = this.db.getPlayer(userId).currency;
    if (have < cost) return { ok: false, reason: 'poor', def, cost, have, level };

    const newLevel = level + 1;
    const updated = this.db.purchaseUpgrade(userId, this.themeId, def.id, newLevel, cost);
    return { ok: true, def, newLevel, cost, currency: updated.currency, toolName: def.levelNames?.[newLevel] ?? null };
  }

  /**
   * Run one attempt for a viewer.
   * Returns one of:
   *   { ok:false, reason:'cooldown', remaining }
   *   { ok:true, event:'caveIn',      from, to, tier, player }
   *   { ok:true, event:'find'|'breakthrough', result, tier, prevTier, player }
   */
  dig(userId, username, now = Date.now(), rng = Math.random) {
    const player = this.db.upsertPlayer(userId, username);

    const since = now - (player.last_dig_at || 0);
    if (since < this.cooldownMs) {
      return { ok: false, reason: 'cooldown', remaining: Math.ceil((this.cooldownMs - since) / 1000) };
    }

    const oldDepth = this.db.getThemeProgress(userId, this.themeId).depth || 0;
    const oldLevel = player.level || 1;
    const oldTier = tierForDepth(this.theme, oldDepth);

    // Upgrades the player has bought for THIS theme (tools, charms, …).
    const mods = computeMods(this.theme, this.db.getUpgrades(userId, this.themeId));

    // Chatter-Level gate: can't descend past tiers you haven't unlocked yet.
    const { cap, nextTier, needLevel } = depthCapForLevel(this.theme, oldLevel);
    const reach = randInt(this.reach.min, this.reach.max, rng) + Math.round(mods.reachBonus);
    const newDepthRaw = oldDepth + reach;
    const newDepth = Math.min(newDepthRaw, cap);
    const gated = newDepthRaw > cap;
    const gateInfo = gated ? { nextTier, needLevel } : null;

    const tier = tierForDepth(this.theme, newDepth);

    // Hazard: deeper tiers can collapse. Support Beams (upgrade) cut the chance.
    const hazard = (tier.hazard || 0) * (1 - mods.hazardReductionPct);
    if (hazard > 0 && rng() < hazard) {
      const to = Math.max(0, Math.round(oldDepth * (1 - this.caveInLoss)));
      const updated = this.db.recordCaveIn(userId, to, 2, now, this.themeId); // small consolation XP
      return {
        ok: true,
        event: 'caveIn',
        from: oldDepth,
        to,
        tier: { id: tier.id, name: tier.name },
        unit: this.unit,
        player: updated
      };
    }

    // Luck = Chatter-Level luck + Lucky Charm, capped.
    const luck = Math.min(this.luckCombinedMax, oldLevel * this.luckPerLevel + mods.charmLuck);
    const result = rollDig(this.theme, tier, rng, luck, this.globalItems);
    const baseValue = result.value;
    result.value = Math.round(baseValue * mods.valueMult); // Appraiser's Loupe
    result.depth = newDepth;
    result.unit = this.unit;

    // XP is based on the find's base value, so the Loupe doesn't inflate leveling.
    const updated = this.db.recordDig(userId, result, xpFor({ value: baseValue }), now, newDepth, this.themeId);
    const breakthrough = tier.minDepth > oldTier.minDepth;

    // Level-up (from the dig XP) + any tiers it just unlocked.
    let levelUp = null;
    if (updated.level > oldLevel) {
      const unlocked = tiersUnlockedBetween(this.theme, oldLevel, updated.level);
      levelUp = { from: oldLevel, to: updated.level, unlockedTier: unlocked[0]?.name || null };
    }

    return {
      ok: true,
      event: breakthrough ? 'breakthrough' : 'find',
      result,
      tier: { id: tier.id, name: tier.name },
      prevTier: { id: oldTier.id, name: oldTier.name },
      gated,
      gateInfo,
      levelUp,
      player: updated
    };
  }
}
