import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDb } from './db/sqlite.js';
import { Engine } from './engine/game.js';
import { makeLevelFn } from './engine/leveling.js';
import { tierForDepth } from './engine/loot.js';
import { startOverlay } from './overlay/server.js';
import { TwitchAdapter } from './adapters/chat/twitch.js';
import { SimulatorAdapter } from './adapters/chat/simulator.js';
import { makeConnectionStore } from './connections/store.js';
import { TwitchTokenManager } from './connections/twitch.js';
import { KickTokenManager, resolveChatroomId, getChannelBySlug, getSelfUser } from './connections/kick.js';
import { KickAdapter } from './adapters/chat/kick.js';
import { startBackoffice } from './backoffice/server.js';
import { loadTheme, listThemes, getActive } from './themes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');

// ---- config ----
const args = process.argv.slice(2);
const argAdapter = (args.find((a) => a.startsWith('--adapter=')) || '').split('=')[1];
const ADAPTER = argAdapter || process.env.CHAT_ADAPTER || 'simulator';
const OVERLAY_PORT = Number(process.env.OVERLAY_PORT || 7373);
const OVERLAY_MODE = process.env.OVERLAY_MODE || 'stack'; // 'stack' | 'hybrid'
const THEMES_DIR = path.join(root, 'config', 'themes');
const GLOBAL_ITEMS_FILE = path.join(root, 'config', 'items.global.json');
const IMAGES_DIR = path.join(root, 'config', 'item-images');
const ACTIVE_FILE = process.env.ACTIVE_THEME_FILE || path.join(root, 'data', 'active-theme.json');
const DB_FILE = process.env.DB_FILE || path.join(root, 'data', 'digsite.db');

// cooldown override: --no-cooldown flag (testing) or COOLDOWN_SECONDS env; else theme value
const noCooldown = args.includes('--no-cooldown');
const cooldownSeconds = noCooldown ? 0
  : process.env.COOLDOWN_SECONDS !== undefined ? Number(process.env.COOLDOWN_SECONDS)
  : undefined;

// ---- theme pack (from the registry; active = env THEME | active-theme file | 'dig') ----
const activeThemeId = process.env.THEME || getActive(ACTIVE_FILE, 'dig');
let theme;
try {
  theme = loadTheme(THEMES_DIR, activeThemeId);
} catch {
  const list = listThemes(THEMES_DIR);
  if (!list.length) { console.error(`No themes found in ${THEMES_DIR}`); process.exit(1); }
  theme = loadTheme(THEMES_DIR, list[0].id);
  console.warn(`Active theme "${activeThemeId}" not found — falling back to "${theme.id}".`);
}
const command = (theme.command || '!dig').toLowerCase();
const shopCmd = (theme.shop?.commands?.shop || '!shop').toLowerCase();
const buyCmd = (theme.shop?.commands?.buy || '!buy').toLowerCase();
const newSessionCmd = (theme.session?.command || '!newsession').toLowerCase();
const bagCmd = (theme.commands?.bag || '!bag').toLowerCase();
const topCmd = (theme.commands?.top || '!top').toLowerCase();

// global item pool (cross-theme treasures) — optional file
let globalItems = [];
try {
  globalItems = JSON.parse(fs.readFileSync(GLOBAL_ITEMS_FILE, 'utf8')).items || [];
} catch { /* no global pool */ }

// item name -> emoji, for showing finds in !bag (theme items + global pool)
const itemEmoji = {};
for (const tier of theme.depths || []) for (const it of tier.items || []) itemEmoji[it.name] = it.emoji;
for (const it of globalItems) itemEmoji[it.name] = it.emoji;
const rarityLabel = Object.fromEntries((theme.rarities || []).map((r) => [r.id, r.label]));

// leaderboard metrics. Global boards use a players column; depth is per-theme.
const LEADERBOARD = {
  '': { column: 'currency', label: 'balance', fmt: (v) => `${Number(v).toLocaleString()}🪙` },
  coins: { column: 'currency', label: 'balance', fmt: (v) => `${Number(v).toLocaleString()}🪙` },
  balance: { column: 'currency', label: 'balance', fmt: (v) => `${Number(v).toLocaleString()}🪙` },
  depth: { depth: true, label: `depth (${theme.displayName})`, fmt: (v) => `${v}${theme.unit || 'm'}` },
  deepest: { depth: true, label: `depth (${theme.displayName})`, fmt: (v) => `${v}${theme.unit || 'm'}` },
  level: { column: 'level', label: 'level', fmt: (v) => `Lv${v}` },
  digs: { column: 'total_digs', label: 'digs', fmt: (v) => `${v}` }
};
const SESSION_GAP_HOURS = Number(process.env.SESSION_GAP_HOURS ?? theme.session?.gapHours ?? 3);
const sessionResetOpts = {
  resetDepth: theme.session?.resetDepth !== false,
  resetTools: theme.session?.resetTools !== false
};

// ---- core ----
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true }); // ensure data/ exists (fresh clone)
const db = openDb(DB_FILE, { levelFor: makeLevelFn(theme.leveling), legacyTheme: theme.id });
const engine = new Engine(theme, db, { cooldownSeconds, globalItems });
const overlay = startOverlay(OVERLAY_PORT, { mode: OVERLAY_MODE, imagesDir: IMAGES_DIR });

// ---- session: a "session" ~ a stream. Depth + tools reset at the start of a new
// one; currency + Chatter Level carry over. A new session begins when the app
// starts after an idle gap (or with --new-session), and can be forced with the
// broadcaster command. A quick crash+restart within the gap just resumes.
const bootNow = Date.now();
const lastSeen = Number(db.getMeta('last_seen_at') || 0);
const hasSession = db.getMeta('session_id') != null;
const forceNewSession = args.includes('--new-session');
let session;
let sessionWasReset = false;
if (forceNewSession || !hasSession || bootNow - lastSeen > SESSION_GAP_HOURS * 3600 * 1000) {
  session = db.startNewSession(bootNow, sessionResetOpts);
  sessionWasReset = true;
} else {
  session = db.resumeSession(bootNow);
}

// keep last_seen_at roughly current (coarse, for the idle-gap check) without a write per message
let lastTouch = bootNow;
function touch() {
  const t = Date.now();
  if (t - lastTouch > 60000) { db.touchSession(t); lastTouch = t; }
}

// ---- chat: one router, many platform adapters (twitch, kick, sim). Replies go
// back to the originating platform; an adapter can be swapped live (e.g. the
// backoffice upgrading a connection from anonymous → authenticated) ----
const adapters = new Map(); // platform -> adapter

async function onMessage(msg, adapter) {
  touch();
  const { platform = 'x', userId, username, text, isBroadcaster, isMod } = msg;
  const say = (t) => adapter.say(t);
  const id = `${platform}:${userId}`; // namespace so twitch/kick ids never collide
  const parts = (text || '').trim().split(/\s+/);
  const word = parts[0]?.toLowerCase();
  if (word === command) return void (await handleDig(id, username, say));
  if (word === shopCmd) return void (await handleShop(id, username, say));
  if (word === buyCmd) return void (await handleBuy(id, username, parts[1], say));
  if (word === newSessionCmd) return void (await handleNewSession(username, Boolean(isBroadcaster || isMod), say));
  if (word === bagCmd) return void (await handleBag(id, username, say));
  if (word === topCmd) return void (await handleTop(username, parts[1], say));
  engine.chatPresence(id, username); // presence XP for any other chat (silent)
}

async function setAdapter(platform, adapter) {
  const old = adapters.get(platform);
  if (old) await old.stop?.();
  adapters.set(platform, adapter);
  adapter.on('message', (m) => onMessage(m, adapter));
  await adapter.start();
}

async function handleBag(userId, username, say) {
  const p = db.upsertPlayer(userId, username);
  const prog = db.getThemeProgress(userId, theme.id);
  const stats = db.bagStats(userId, theme.id); // this theme's collection
  if (stats.totalFinds === 0) {
    await say(`🎒 ${username}, your ${theme.displayName} bag is empty — go dig with ${command}!`);
    return;
  }
  const tierNow = tierForDepth(theme, prog.depth).name;
  const breakdown = (theme.rarities || [])
    .filter((r) => stats.byRarity[r.id])
    .map((r) => `${r.label} ${stats.byRarity[r.id]}`)
    .join(' · ');
  const b = stats.best;
  const bestEmoji = itemEmoji[b.item] || '';
  const bestStr = `${bestEmoji} ${b.item} (${rarityLabel[b.rarity] || b.rarity}, ${b.value}🪙)`.trim();
  await say(
    `🎒 ${username} — Lv${p.level} · ${Number(p.currency).toLocaleString()}🪙 · now ${prog.depth}${theme.unit || 'm'} (${tierNow}), deepest ${prog.max_depth}${theme.unit || 'm'} · ${p.total_digs} digs | ${stats.totalFinds} ${theme.displayName} finds: ${breakdown} | Best: ${bestStr}`
  );
}

async function handleTop(username, arg, say) {
  const metric = LEADERBOARD[(arg || '').toLowerCase()] || LEADERBOARD[''];
  const rows = metric.depth ? db.topDepth(theme.id, 5) : db.topBy(metric.column, 5);
  if (!rows.length) {
    await say(`🏆 No diggers on the board yet — be the first with ${command}!`);
    return;
  }
  const medals = ['🥇', '🥈', '🥉'];
  const list = rows.map((r, i) => `${medals[i] || `${i + 1}.`} ${r.username} ${metric.fmt(r.value)}`).join(' · ');
  await say(`🏆 Top by ${metric.label}: ${list}`);
}

async function handleNewSession(username, privileged, say) {
  if (!privileged) {
    await say(`${username}, only the broadcaster or a mod can start a new session.`);
    return;
  }
  const s = db.startNewSession(Date.now(), sessionResetOpts);
  overlay.broadcast({ type: 'session', id: s.id });
  await say(fill(theme.flavor.newSession, { user: username, session: s.id }));
  console.log(`[session] new session #${s.id} started by ${username} (depth + tools reset)`);
}

async function handleShop(userId, username, say) {
  const player = engine.db.upsertPlayer(userId, username);
  const items = engine.getShop(userId).map((u) => {
    const price = u.nextCost == null ? 'MAX' : `${u.nextCost}🪙`;
    const tool = u.toolName ? ` ${u.toolName}` : '';
    return `${u.emoji} ${u.name} [${u.id}]${tool} Lv${u.level}/${u.maxLevel} → ${price}`;
  });
  await say(`🛒 ${username} has ${player.currency}🪙 · ${items.join('  ·  ')} · buy: ${buyCmd} <id>`);
}

async function handleBuy(userId, username, id, say) {
  if (!id) {
    await say(`${username}, usage: ${buyCmd} <id> — see ${shopCmd}`);
    return;
  }
  const res = engine.buy(userId, username, id);
  if (!res.ok) {
    if (res.reason === 'unknown') await say(fill(theme.flavor.buyUnknown, { user: username, shopCmd }));
    else if (res.reason === 'maxed') await say(fill(theme.flavor.buyMaxed, { user: username, emoji: res.def.emoji, name: res.def.name, level: res.level, maxLevel: res.def.maxLevel }));
    else if (res.reason === 'poor') await say(fill(theme.flavor.buyPoor, { user: username, emoji: res.def.emoji, name: res.def.name, cost: res.cost, have: res.have }));
    return;
  }
  const tool = res.toolName ? ` (${res.toolName})` : '';
  overlay.broadcast({ type: 'purchase', username, emoji: res.def.emoji, name: res.def.name, level: res.newLevel, toolName: res.toolName });
  await say(fill(theme.flavor.buyOk, { user: username, emoji: res.def.emoji, name: res.def.name, level: res.newLevel, tool, cost: res.cost, currency: res.currency }));
  console.log(`[buy] ${username} -> ${res.def.name} Lv${res.newLevel} (-${res.cost}, bal ${res.currency})`);
}

async function handleDig(userId, username, say) {
  const res = engine.dig(userId, username);

  if (!res.ok) {
    if (res.reason === 'cooldown') {
      await say(fill(theme.flavor.cooldown, { user: username, remaining: res.remaining }));
    }
    return;
  }

  const playerView = {
    currency: res.player.currency,
    level: res.player.level,
    depth: res.player.depth,
    maxDepth: res.player.max_depth,
    totalDigs: res.player.total_digs
  };

  if (res.event === 'caveIn') {
    overlay.broadcast({ type: 'caveIn', username, from: res.from, to: res.to, unit: res.unit, tier: res.tier, player: playerView });
    await say(fill(theme.flavor.caveIn, { user: username, from: res.from, to: res.to, unit: res.unit, tier: res.tier.name }));
    console.log(`[cave-in] ${username} -> fell ${res.from}${res.unit} -> ${res.to}${res.unit} in ${res.tier.name}`);
    return;
  }

  const r = res.result;
  const breakthrough = res.event === 'breakthrough';

  overlay.broadcast({
    type: 'dig', username, result: r, tier: res.tier, breakthrough,
    gated: res.gated, gateInfo: res.gateInfo, levelUp: res.levelUp, player: playerView
  });

  const tpl = breakthrough ? theme.flavor.breakthrough : theme.flavor.found;
  await say(fill(tpl, {
    user: username, emoji: r.emoji, item: r.item, depth: r.depth, unit: r.unit,
    rarity: r.rarityLabel, value: r.value, currency: res.player.currency, tier: res.tier.name
  }));

  // level-up celebration (its own short line; unlock wording when a tier opened)
  if (res.levelUp) {
    const lvTpl = res.levelUp.unlockedTier ? theme.flavor.unlock : theme.flavor.levelUp;
    await say(fill(lvTpl, { user: username, level: res.levelUp.to, tier: res.levelUp.unlockedTier || '' }));
  }

  const tag = res.gated ? ' [gated]' : '';
  console.log(`[${res.event}] ${username} -> ${r.rarityLabel} ${r.item} @${r.depth}${r.unit} (${res.tier.name}, +${r.value}, bal ${res.player.currency}, Lv${res.player.level})${tag}`);
}

function fill(tpl, vars) {
  return String(tpl ?? '').replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ''));
}

console.log('\n⛏️  Digsite is running');
console.log(`   theme:   ${theme.displayName}  (commands: ${command}, ${shopCmd}, ${buyCmd}, ${bagCmd}, ${topCmd})`);
console.log(`   adapter: ${ADAPTER}`);
console.log(`   overlay: ${overlay.url}   ← add this as an OBS Browser Source`);
console.log(`   mode:    ${OVERLAY_MODE}  (stack = every find stacks; hybrid = commons tick, rare+ spotlight)`);
console.log(`   cooldown:${engine.cooldownMs / 1000}s${noCooldown ? '  (--no-cooldown)' : ''}`);
console.log(`   session: #${session.id} ${sessionWasReset ? 'NEW — depth + tools reset (balance + level kept)' : 'resumed'}  ·  reset after ${SESSION_GAP_HOURS}h idle or ${newSessionCmd}`);

// ---- connect chat (+ backoffice) for live mode ----
let store = null;
let twitchTokens = null;
let kickTokens = null;

async function connectTwitchChat() {
  const conn = store?.get('twitch') || {};
  const channel = conn.channel || process.env.TWITCH_CHANNEL;
  if (!channel) {
    console.log('   twitch:  no channel yet — open the backoffice to set it up.');
    return;
  }
  let adapter, mode;
  if (twitchTokens?.isConnected()) {
    await twitchTokens.ensureFresh();
    adapter = new TwitchAdapter({ channel, username: conn.login, getToken: () => twitchTokens.current() });
    mode = `authenticated as ${conn.login}`;
  } else if (process.env.TWITCH_OAUTH) {
    adapter = new TwitchAdapter({ channel, username: process.env.TWITCH_BOT_USERNAME, oauth: process.env.TWITCH_OAUTH });
    mode = 'legacy .env token';
  } else {
    adapter = new TwitchAdapter({ channel }); // anonymous read-only
    mode = 'anonymous read-only — connect in the backoffice to reply in chat';
  }
  try {
    await setAdapter('twitch', adapter);
    console.log(`   twitch:  #${channel}  (${mode})`);
  } catch (e) {
    console.error(`   twitch:  connect failed (${e.message}) — backoffice still available to fix it.`);
  }
}

async function connectKickChat() {
  const conn = store?.get('kick') || {};
  const channel = conn.channel || process.env.KICK_CHANNEL;
  if (!channel) return; // Kick is optional — silent when not set up

  // chatroom id: use stored (manual) value, else try the unofficial lookup
  let chatroomId = conn.chatroomId;
  if (!chatroomId) {
    try {
      chatroomId = await resolveChatroomId(channel);
      if (chatroomId) store.patch('kick', { chatroomId });
    } catch (e) {
      console.error(`   kick:    couldn't auto-resolve chatroom id (${e.message}) — set it manually in the backoffice.`);
    }
  }
  if (!chatroomId) { console.log('   kick:    no chatroom id yet — set it in the backoffice to read chat.'); return; }

  let broadcasterUserId = null, mode = 'read-only — connect in the backoffice to reply';
  if (kickTokens?.isConnected()) {
    try {
      const at = await kickTokens.ensureFresh();
      const ch = await getChannelBySlug(at, channel);
      broadcasterUserId = ch?.broadcaster_user_id || null;
      mode = broadcasterUserId ? `authenticated as ${conn.login}` : 'authenticated (couldn\'t resolve channel id — replies off)';
    } catch (e) {
      // diagnose: does the token work at all? and what scopes did it get?
      let selfOk = false, selfErr = '';
      try { await getSelfUser(await kickTokens.ensureFresh()); selfOk = true; } catch (e2) { selfErr = e2.message; }
      const scope = Array.isArray(conn.scope) ? conn.scope.join(' ') : (conn.scope || '(unknown)');
      console.error(`   kick:    couldn't resolve channel id — ${e.message}`);
      console.error(`            → token valid for /users: ${selfOk ? 'YES' : 'NO (' + selfErr + ')'}  ·  granted scopes: ${scope}`);
      console.error(`            → ${selfOk
        ? 'token is fine but can\'t read this channel — authorize your OWN channel account (not a separate bot) in the backoffice.'
        : 'token rejected — in the backoffice: Kick → Disconnect, then Connect again and approve ALL permissions (needs chat:write, channel:read, user:read).'}`);
      console.error('            Reading still works; Kick bot replies stay OFF until this is fixed.');
    }
  }
  try {
    const adapter = new KickAdapter({ channel, chatroomId, tokens: kickTokens, broadcasterUserId, appKey: process.env.KICK_APP_KEY, debug: Boolean(process.env.KICK_DEBUG) });
    await setAdapter('kick', adapter);
    console.log(`   kick:    #${channel} (chatroom ${chatroomId})  (${mode})`);
  } catch (e) {
    console.error(`   kick:    connect failed (${e.message})`);
  }
}

if (ADAPTER === 'twitch') { // "live" mode — real platforms + backoffice
  const BACKOFFICE_PORT = Number(process.env.BACKOFFICE_PORT || 7374);
  const CONNECTIONS_FILE = process.env.CONNECTIONS_FILE || path.join(root, 'data', 'connections.json');
  const baseUrl = process.env.BACKOFFICE_URL || `http://localhost:${BACKOFFICE_PORT}`;
  store = makeConnectionStore(CONNECTIONS_FILE);
  twitchTokens = new TwitchTokenManager(store);
  kickTokens = new KickTokenManager(store);

  const themeConfig = { dir: THEMES_DIR, globalPath: GLOBAL_ITEMS_FILE, activeFile: ACTIVE_FILE };
  const backoffice = startBackoffice({
    port: BACKOFFICE_PORT, store, themeConfig, db, currentTheme: theme.id, imagesDir: IMAGES_DIR,
    platforms: {
      twitch: {
        tokens: twitchTokens, redirectUri: `${baseUrl}/auth/twitch/callback`,
        onConnected: async (login) => { console.log(`\n✅ Twitch connected as ${login} — upgrading to authenticated.`); try { await connectTwitchChat(); } catch (e) { console.error('reconnect failed:', e.message); } }
      },
      kick: {
        tokens: kickTokens, redirectUri: `${baseUrl}/auth/kick/callback`,
        onConnected: async (login) => { console.log(`\n✅ Kick connected as ${login} — upgrading to authenticated.`); try { await connectKickChat(); } catch (e) { console.error('reconnect failed:', e.message); } }
      }
    }
  });
  twitchTokens.startAutoRefresh();
  kickTokens.startAutoRefresh();

  console.log(`   backoffice: ${backoffice.url}   ← open to connect Twitch / Kick (official OAuth)`);
  await connectTwitchChat();
  await connectKickChat();
} else {
  await setAdapter('sim', new SimulatorAdapter({ command: theme.command || '!dig' }));
}
console.log('');

// record a clean last-seen on graceful shutdown so a quick restart resumes
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { db.touchSession(Date.now()); db.close(); } catch {}
    process.exit(0);
  });
}
