const stage = document.getElementById('stage');
const ticker = document.getElementById('ticker');
const status = document.getElementById('status');

const BIG = new Set(['rare', 'epic', 'mythic']); // these get the glow + shake treatment
const CARD_MS = 10000;       // base time a card stays on screen
const BIG_BONUS_MS = 4000;   // rare+ finds linger a little longer
const MAX_VISIBLE = 5;       // cap: a burst of cards never overflows the screen
const PILL_MAX = 8;          // hybrid: how many ticker pills to keep
const PILL_MS = 6000;        // hybrid: how long a ticker pill lingers

// Overlay mode: 'stack' (every find is a card) or 'hybrid' (commons tick, rare+ spotlight).
// URL ?mode= wins; otherwise the server tells us via the hello message.
const urlMode = new URLSearchParams(location.search).get('mode');
let MODE = urlMode || 'stack';

function applyMode(m) {
  MODE = m === 'hybrid' ? 'hybrid' : 'stack';
  document.body.classList.toggle('mode-hybrid', MODE === 'hybrid');
  document.body.classList.toggle('mode-stack', MODE !== 'hybrid');
}
applyMode(MODE);

function connect() {
  const ws = new WebSocket(`ws://${location.host}`);

  ws.onopen = () => (status.textContent = 'live');
  ws.onclose = () => {
    status.textContent = 'reconnecting…';
    setTimeout(connect, 1500);
  };
  ws.onmessage = (ev) => {
    let data;
    try { data = JSON.parse(ev.data); } catch { return; }
    if (data.type === 'hello' && !urlMode && data.mode) applyMode(data.mode);
    if (data.type === 'dig') showDig(data);
    if (data.type === 'caveIn') showCaveIn(data);
    if (data.type === 'purchase') showPurchase(data);
    if (data.type === 'session') showSession(data);
  };
}

function showDig({ username, result, player, tier, breakthrough, gated, gateInfo, levelUp }) {
  const r = result;
  const isBig = BIG.has(r.rarity);
  const notable = isBig || breakthrough || Boolean(levelUp);

  // Hybrid mode: common/junk/uncommon finds collapse into the bottom ticker;
  // rare+ finds, breakthroughs AND level-ups always get the full spotlight.
  if (MODE === 'hybrid' && !notable) {
    addTickerPill(username, r);
    return;
  }

  dirtBurst();

  const total = player ? fmt(player.currency) : null;
  const tierName = tier ? tier.name : '';

  const unlockedTier = levelUp && levelUp.unlockedTier ? levelUp.unlockedTier : null;
  const banner = breakthrough
    ? `💥 Broke into ${escapeHtml(tierName)}!`
    : (unlockedTier ? `🎉 Chatter Level ${levelUp.to}!` : '');
  const levelText = levelUp ? `⬆️ Lv ${levelUp.to}` : (player && player.level ? `Lv ${player.level}` : '');
  // If this dig just unlocked the tier we were gated at, say so positively instead
  // of still showing the lock hint for a level we just reached.
  const gateLine = unlockedTier
    ? `<div class="gate unlocked">🔓 You can now dig into ${escapeHtml(unlockedTier)}</div>`
    : (gated && gateInfo
      ? `<div class="gate">🔒 Reach Lv ${gateInfo.needLevel} to dig into ${escapeHtml(gateInfo.nextTier)}</div>`
      : '');

  const card = document.createElement('div');
  card.className = 'card' + (isBig ? ' big' : '') + (breakthrough ? ' breakthrough' : '') + (levelUp ? ' levelup' : '');
  card.style.setProperty('--rarity', r.rarityColor || '#888');
  card.innerHTML = `
    ${banner ? `<div class="banner">${banner}</div>` : ''}
    <div class="row">
      <div class="emoji">${itemVisual(r)}</div>
      <div class="text">
        <div class="who"><b>${escapeHtml(username)}</b> dug something up</div>
        <div class="item">${escapeHtml(r.item)}</div>
        <div class="meta">
          <span class="rarity">${escapeHtml(r.rarityLabel)}</span>
          <span class="depth">${r.depth}${r.unit || 'm'} · ${escapeHtml(tierName)}</span>
          <span class="value">+${r.value} 🪙</span>
        </div>
        ${player ? `<div class="total">💰 ${total} total${levelText ? ` · ${levelText}` : ''}</div>` : ''}
        ${gateLine}
      </div>
    </div>`;
  pushCard(card, CARD_MS + (notable ? BIG_BONUS_MS : 0));
}

function showCaveIn({ username, from, to, unit, tier }) {
  dirtBurst();
  const u = unit || 'm';
  const card = document.createElement('div');
  card.className = 'card cavein';
  card.innerHTML = `
    <div class="row">
      <div class="emoji">💥</div>
      <div class="text">
        <div class="who"><b>${escapeHtml(username)}</b> hit a</div>
        <div class="item">CAVE-IN!</div>
        <div class="meta">
          <span class="rarity">Collapse</span>
          <span class="depth">${from}${u} → ${to}${u} · ${escapeHtml(tier ? tier.name : '')}</span>
        </div>
      </div>
    </div>`;
  pushCard(card, CARD_MS);
}

function showPurchase({ username, emoji, name, level, toolName }) {
  const card = document.createElement('div');
  card.className = 'card purchase';
  card.innerHTML = `
    <div class="row">
      <div class="emoji">${emoji || '🛒'}</div>
      <div class="text">
        <div class="who"><b>${escapeHtml(username)}</b> upgraded</div>
        <div class="item">${escapeHtml(name)} → Lv ${level}</div>
        <div class="meta">
          <span class="rarity">Upgrade</span>
          ${toolName ? `<span class="depth">${escapeHtml(toolName)}</span>` : ''}
        </div>
      </div>
    </div>`;
  pushCard(card, CARD_MS);
}

function showSession({ id }) {
  const card = document.createElement('div');
  card.className = 'card session';
  card.innerHTML = `
    <div class="row">
      <div class="emoji">🔄</div>
      <div class="text">
        <div class="who">New dig session${id ? ` #${id}` : ''}</div>
        <div class="item">Fresh Shafts!</div>
        <div class="meta"><span class="depth">Depth + tools reset · balance kept</span></div>
      </div>
    </div>`;
  pushCard(card, CARD_MS);
}

// Insert a card newest-on-top, cap the stack, and schedule its removal.
function pushCard(card, ttl) {
  stage.insertBefore(card, stage.firstChild);
  const live = [...stage.children].filter((c) => !c._removing);
  while (live.length > MAX_VISIBLE) removeCard(live.pop()); // drop oldest (bottom)
  card._timer = setTimeout(() => removeCard(card), ttl);
}

function addTickerPill(username, r) {
  const pill = document.createElement('div');
  pill.className = 'pill';
  pill.style.setProperty('--rarity', r.rarityColor || '#888');
  pill.innerHTML =
    `<span class="pe">${itemVisual(r)}</span>` +
    `<span class="pu">${escapeHtml(username)}</span>`;
  ticker.appendChild(pill); // newest at the end (right)

  const live = [...ticker.children].filter((c) => !c._removing);
  while (live.length > PILL_MAX) removeCard(live.shift()); // drop oldest (leftmost)

  pill._timer = setTimeout(() => removeCard(pill), PILL_MS);
}

// Idempotent: a card/pill can be removed by its own timer OR by the cap, never both.
function removeCard(card) {
  if (!card || card._removing) return;
  card._removing = true;
  if (card._timer) clearTimeout(card._timer);
  card.classList.add('leaving');
  setTimeout(() => card.remove(), 450);
}

function fmt(n) {
  return Number(n || 0).toLocaleString();
}

function dirtBurst() {
  const burst = document.createElement('div');
  burst.className = 'burst';
  for (let i = 0; i < 14; i++) {
    const clod = document.createElement('div');
    clod.className = 'clod';
    const angle = Math.PI + Math.random() * Math.PI; // upward arc
    const dist = 60 + Math.random() * 120;
    clod.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    clod.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
    clod.style.left = `${(Math.random() - 0.5) * 40}px`;
    burst.appendChild(clod);
  }
  stage.appendChild(burst);
  setTimeout(() => burst.remove(), 900);
}

// an item shows its uploaded image if it has one, else its emoji
function itemVisual(r) {
  return r && r.image
    ? `<img class="item-img" src="/img/${encodeURIComponent(r.image)}" alt="">`
    : (r?.emoji || '⛏️');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

connect();
