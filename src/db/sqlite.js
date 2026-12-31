import { DatabaseSync } from 'node:sqlite';

/**
 * Minimal persistence layer. Everything the engine touches goes through here.
 *
 * Theme model (hybrid): currency + Chatter Level/XP are GLOBAL (one per person,
 * on `players`); depth, tools and the collection are PER-THEME (tagged by theme
 * id, in `theme_progress` / `upgrades.theme` / `finds.theme`).
 */
export function openDb(filePath, opts = {}) {
  const levelFor = opts.levelFor || ((xp) => Math.floor(Math.max(0, xp) / (opts.xpPerLevel ?? 100)) + 1);
  const legacyTheme = String(opts.legacyTheme || 'dig').replace(/[^a-z0-9_-]/gi, '') || 'dig';
  const db = new DatabaseSync(filePath);

  db.exec(`
    CREATE TABLE IF NOT EXISTS players (
      user_id     TEXT PRIMARY KEY,
      username    TEXT,
      total_digs  INTEGER DEFAULT 0,
      currency    INTEGER DEFAULT 0,
      xp          INTEGER DEFAULT 0,
      level       INTEGER DEFAULT 1,
      depth       INTEGER DEFAULT 0,
      max_depth   INTEGER DEFAULT 0,
      last_dig_at INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS theme_progress (
      user_id   TEXT,
      theme     TEXT,
      depth     INTEGER DEFAULT 0,
      max_depth INTEGER DEFAULT 0,
      PRIMARY KEY (user_id, theme)
    );
    CREATE TABLE IF NOT EXISTS finds (
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id  TEXT,
      theme    TEXT,
      item     TEXT,
      rarity   TEXT,
      depth    INTEGER,
      value    INTEGER,
      found_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS upgrades (
      user_id    TEXT,
      theme      TEXT,
      upgrade_id TEXT,
      level      INTEGER DEFAULT 0,
      PRIMARY KEY (user_id, theme, upgrade_id)
    );
    CREATE TABLE IF NOT EXISTS meta (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // ---- migrations for databases created before the theme dimension ----
  const cols = (t) => new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));

  const pcols = cols('players');
  if (!pcols.has('depth')) db.exec('ALTER TABLE players ADD COLUMN depth INTEGER DEFAULT 0');
  if (!pcols.has('max_depth')) db.exec('ALTER TABLE players ADD COLUMN max_depth INTEGER DEFAULT 0');

  // finds.theme: add + backfill legacy finds to the legacy theme
  if (!cols('finds').has('theme')) {
    db.exec('ALTER TABLE finds ADD COLUMN theme TEXT');
    db.prepare('UPDATE finds SET theme = ? WHERE theme IS NULL').run(legacyTheme);
  }

  // upgrades.theme: rebuild the table with theme in the PK, tagging old rows legacy
  if (!cols('upgrades').has('theme')) {
    db.exec(`
      ALTER TABLE upgrades RENAME TO upgrades_old;
      CREATE TABLE upgrades (
        user_id TEXT, theme TEXT, upgrade_id TEXT, level INTEGER DEFAULT 0,
        PRIMARY KEY (user_id, theme, upgrade_id)
      );
      INSERT INTO upgrades (user_id, theme, upgrade_id, level)
        SELECT user_id, '${legacyTheme}', upgrade_id, level FROM upgrades_old;
      DROP TABLE upgrades_old;
    `);
  }

  // seed per-theme progress from any pre-theme player depth (one-time, idempotent)
  db.prepare(
    `INSERT OR IGNORE INTO theme_progress (user_id, theme, depth, max_depth)
     SELECT user_id, ?, depth, max_depth FROM players WHERE depth > 0 OR max_depth > 0`
  ).run(legacyTheme);

  // ---- statements ----
  const insertPlayer  = db.prepare('INSERT OR IGNORE INTO players (user_id, username) VALUES (?, ?)');
  const touchUsername = db.prepare('UPDATE players SET username = ? WHERE user_id = ?');
  const selectPlayer  = db.prepare('SELECT * FROM players WHERE user_id = ?');
  const insertFind    = db.prepare('INSERT INTO finds (user_id, theme, item, rarity, depth, value, found_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const bumpFind      = db.prepare('UPDATE players SET total_digs = total_digs + 1, currency = currency + ?, xp = xp + ?, level = ?, last_dig_at = ? WHERE user_id = ?');
  const bumpCaveIn    = db.prepare('UPDATE players SET total_digs = total_digs + 1, xp = xp + ?, level = ?, last_dig_at = ? WHERE user_id = ?');
  const addXpStmt     = db.prepare('UPDATE players SET xp = xp + ?, level = ? WHERE user_id = ?');
  const spendCurrency = db.prepare('UPDATE players SET currency = currency - ? WHERE user_id = ?');

  const selProgress   = db.prepare('SELECT depth, max_depth FROM theme_progress WHERE user_id = ? AND theme = ?');
  const upsertProgress = db.prepare(
    `INSERT INTO theme_progress (user_id, theme, depth, max_depth) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, theme) DO UPDATE SET depth = excluded.depth, max_depth = MAX(theme_progress.max_depth, excluded.max_depth)`
  );
  const setProgressDepth = db.prepare(
    `INSERT INTO theme_progress (user_id, theme, depth, max_depth) VALUES (?, ?, ?, 0)
     ON CONFLICT(user_id, theme) DO UPDATE SET depth = excluded.depth`
  );
  const resetProgressDepthAll = db.prepare('UPDATE theme_progress SET depth = 0');

  const selUpgrades   = db.prepare('SELECT upgrade_id, level FROM upgrades WHERE user_id = ? AND theme = ?');
  const selUpgradeLvl = db.prepare('SELECT level FROM upgrades WHERE user_id = ? AND theme = ? AND upgrade_id = ?');
  const upsertUpgrade = db.prepare('INSERT INTO upgrades (user_id, theme, upgrade_id, level) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, theme, upgrade_id) DO UPDATE SET level = excluded.level');
  const clearUpgrades = db.prepare('DELETE FROM upgrades');

  const selMeta    = db.prepare('SELECT value FROM meta WHERE key = ?');
  const upsertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

  // bag (collection) — global or theme-filtered
  const bagCountsAll   = db.prepare('SELECT rarity, COUNT(*) AS c FROM finds WHERE user_id = ? GROUP BY rarity');
  const bagCountsTheme = db.prepare('SELECT rarity, COUNT(*) AS c FROM finds WHERE user_id = ? AND theme = ? GROUP BY rarity');
  const bagTotalAll    = db.prepare('SELECT COUNT(*) AS c FROM finds WHERE user_id = ?');
  const bagTotalTheme  = db.prepare('SELECT COUNT(*) AS c FROM finds WHERE user_id = ? AND theme = ?');
  const bagBestAll     = db.prepare('SELECT item, rarity, value, depth FROM finds WHERE user_id = ? ORDER BY value DESC, found_at DESC LIMIT 1');
  const bagBestTheme   = db.prepare('SELECT item, rarity, value, depth FROM finds WHERE user_id = ? AND theme = ? ORDER BY value DESC, found_at DESC LIMIT 1');

  // leaderboards
  const LB_COLUMNS = new Set(['currency', 'level', 'total_digs']); // global metrics
  const topDepthStmt = db.prepare(
    `SELECT p.username AS username, tp.max_depth AS value
     FROM theme_progress tp JOIN players p ON p.user_id = tp.user_id
     WHERE tp.theme = ? AND tp.max_depth > 0 ORDER BY value DESC LIMIT ?`
  );
  // dashboard
  const listThemesStmt = db.prepare('SELECT theme FROM theme_progress WHERE theme IS NOT NULL UNION SELECT theme FROM finds WHERE theme IS NOT NULL');
  const totalsPlayers = db.prepare('SELECT COUNT(*) AS players, COALESCE(SUM(currency),0) AS currency, COALESCE(SUM(total_digs),0) AS digs FROM players');
  const totalsFinds = db.prepare('SELECT COUNT(*) AS finds FROM finds');
  const topFindsStmt = db.prepare(
    `SELECT pl.username AS username, f.item AS item, f.rarity AS rarity, f.value AS value, f.depth AS depth
     FROM finds f JOIN players pl ON pl.user_id = f.user_id
     WHERE (? IS NULL OR f.theme = ?) ORDER BY f.value DESC, f.found_at DESC LIMIT ?`
  );
  const topCollectorsStmt = db.prepare(
    `SELECT pl.username AS username, COUNT(*) AS value
     FROM finds f JOIN players pl ON pl.user_id = f.user_id
     WHERE (? IS NULL OR f.theme = ?) GROUP BY f.user_id ORDER BY value DESC LIMIT ?`
  );

  function mergedPlayer(userId, theme) {
    const p = selectPlayer.get(userId);
    const tp = selProgress.get(userId, theme) || { depth: 0, max_depth: 0 };
    return { ...p, depth: tp.depth, max_depth: tp.max_depth };
  }

  return {
    upsertPlayer(userId, username) {
      insertPlayer.run(userId, username);
      touchUsername.run(username, userId);
      return selectPlayer.get(userId);
    },
    getPlayer(userId) {
      return selectPlayer.get(userId);
    },
    getThemeProgress(userId, theme) {
      return selProgress.get(userId, theme) || { depth: 0, max_depth: 0 };
    },
    recordDig(userId, result, xpGain, now, newDepth, theme) {
      insertFind.run(userId, theme, result.item, result.rarity, newDepth, result.value, now);
      const p = selectPlayer.get(userId);
      const level = levelFor((p.xp || 0) + xpGain);
      bumpFind.run(result.value, xpGain, level, now, userId);
      upsertProgress.run(userId, theme, newDepth, newDepth);
      return mergedPlayer(userId, theme);
    },
    recordCaveIn(userId, newDepth, xpGain, now, theme) {
      const p = selectPlayer.get(userId);
      const level = levelFor((p.xp || 0) + xpGain);
      bumpCaveIn.run(xpGain, level, now, userId);
      setProgressDepth.run(userId, theme, newDepth);
      return mergedPlayer(userId, theme);
    },
    addXp(userId, amount) {
      const p = selectPlayer.get(userId);
      if (!p) return null;
      const level = levelFor((p.xp || 0) + amount);
      addXpStmt.run(amount, level, userId);
      return selectPlayer.get(userId);
    },
    /** Collection summary. Pass a theme to scope it; omit for the global collection. */
    bagStats(userId, theme) {
      const counts = theme ? bagCountsTheme.all(userId, theme) : bagCountsAll.all(userId);
      const byRarity = {};
      for (const row of counts) byRarity[row.rarity] = row.c;
      return {
        byRarity,
        totalFinds: (theme ? bagTotalTheme.get(userId, theme) : bagTotalAll.get(userId)).c,
        best: (theme ? bagBestTheme.get(userId, theme) : bagBestAll.get(userId)) || null
      };
    },
    /** Global leaderboard (currency | level | total_digs). */
    topBy(column, n = 5) {
      if (!LB_COLUMNS.has(column)) column = 'currency';
      return db.prepare(`SELECT username, ${column} AS value FROM players WHERE ${column} > 0 ORDER BY value DESC LIMIT ?`).all(n);
    },
    /** Per-theme deepest leaderboard. */
    topDepth(theme, n = 5) {
      return topDepthStmt.all(theme, n);
    },
    /** Dashboard helpers. */
    listThemes() {
      return listThemesStmt.all().map((r) => r.theme).filter(Boolean);
    },
    economyTotals() {
      const p = totalsPlayers.get();
      return { players: p.players, currency: p.currency, digs: p.digs, finds: totalsFinds.get().finds };
    },
    topFinds(theme, n = 5) {
      return topFindsStmt.all(theme ?? null, theme ?? null, n);
    },
    topCollectors(theme, n = 5) {
      return topCollectorsStmt.all(theme ?? null, theme ?? null, n);
    },
    getUpgrades(userId, theme) {
      const m = {};
      for (const row of selUpgrades.all(userId, theme)) m[row.upgrade_id] = row.level;
      return m;
    },
    getUpgradeLevel(userId, theme, upgradeId) {
      const row = selUpgradeLvl.get(userId, theme, upgradeId);
      return row ? row.level : 0;
    },
    purchaseUpgrade(userId, theme, upgradeId, newLevel, cost) {
      spendCurrency.run(cost, userId);
      upsertUpgrade.run(userId, theme, upgradeId, newLevel);
      return selectPlayer.get(userId);
    },
    getMeta(key) {
      const row = selMeta.get(key);
      return row ? row.value : null;
    },
    setMeta(key, value) {
      upsertMeta.run(key, String(value));
    },
    startNewSession(now, { resetDepth = true, resetTools = true } = {}) {
      const id = Number(this.getMeta('session_id') || 0) + 1;
      if (resetDepth) resetProgressDepthAll.run();
      if (resetTools) clearUpgrades.run();
      this.setMeta('session_id', id);
      this.setMeta('session_started_at', now);
      this.setMeta('last_seen_at', now);
      return { id, startedAt: now };
    },
    resumeSession(now) {
      this.setMeta('last_seen_at', now);
      return { id: Number(this.getMeta('session_id') || 1), startedAt: Number(this.getMeta('session_started_at') || now) };
    },
    touchSession(now) {
      this.setMeta('last_seen_at', now);
    },
    close() {
      db.close();
    }
  };
}
