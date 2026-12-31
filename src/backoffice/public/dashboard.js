// Dashboard — line icons (via ui.js), sentence case, tabular figures, amber used
// once per list (the leader). The per-theme section is a carousel: prev/next
// buttons name the adjacent theme and slide the rankings in.
let selectedTheme = null;
let themes = [];
let curIndex = 0;
let animating = false;

const n = (v) => Number(v || 0).toLocaleString();
const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

function board(title, iconName, rows, val, who = (r) => esc(r.username)) {
  const body = rows && rows.length
    ? rows.map((r, i) => `<li class="${i === 0 ? 'lead' : ''}"><span class="rank">${i + 1}</span><span class="who">${who(r)}</span><span class="val">${val(r)}</span></li>`).join('')
    : '<li class="empty">No data yet</li>';
  return `<div class="board"><h3>${icon(iconName)}${title}</h3><ol>${body}</ol></div>`;
}
function tile(iconName, label, value, lead) {
  return `<div class="tile${lead ? ' lead' : ''}"><div class="thead">${icon(iconName)}${label}</div><div class="tnum">${value}</div></div>`;
}

// the three per-theme boards for one theme's payload
function perThemeBoards(pt) {
  if (!pt) return '<p class="desc">No data for this theme yet</p>';
  return `<div class="boards">
    ${board('Deepest', 'depth', pt.deepest, (r) => `${n(r.value)}m`)}
    ${board('Biggest finds', 'gem', pt.topFinds, (r) => `${n(r.value)} · ${esc(r.username)}`, (r) => `${esc(r.item)} <small>${esc(r.rarity)}</small>`)}
    ${board('Top collectors', 'stack', pt.collectors, (r) => `${n(r.value)}`)}
  </div>`;
}

function render(d) {
  themes = d.themes || [];
  curIndex = Math.max(0, themes.indexOf(d.selectedTheme));
  selectedTheme = d.selectedTheme;
  const t = d.totals;

  const tiles = `<div class="tiles">
    ${tile('players', 'Players', n(t.players))}
    ${tile('coins', 'In circulation', n(t.currency), true)}
    ${tile('pickaxe', 'Total digs', n(t.digs))}
    ${tile('gem', 'Total finds', n(t.finds))}
  </div>`;

  const global = `<section class="card"><h2>Global</h2>
    <div class="split">
      ${board('Top balance', 'coins', d.global.balance, (r) => `${n(r.value)}`)}
      <div class="stack">
        ${board('Chatter level', 'gauge', d.global.level, (r) => `Lv ${r.value}`)}
        ${board('Most active', 'pickaxe', d.global.active, (r) => `${n(r.value)}`)}
      </div>
    </div>
  </section>`;

  let perTheme;
  if (!themes.length) {
    perTheme = '<section class="card"><p class="desc">No per-theme data yet — play a round and it shows up here</p></section>';
  } else {
    const multi = themes.length > 1;
    const prev = themes[(curIndex - 1 + themes.length) % themes.length];
    const next = themes[(curIndex + 1) % themes.length];
    perTheme = `<section class="card pt-card">
      <div class="pt-head"><div class="pt-left">${multi ? `<button class="pt-nav prev" title="previous theme">${icon('chevL')}<span class="pt-prevname">${esc(cap(prev))}</span></button>` : ''}</div>
        <h2 class="pt-title">${esc(cap(selectedTheme))}</h2>
        <div class="pt-right">${multi ? `<button class="pt-nav next" title="next theme"><span class="pt-nextname">${esc(cap(next))}</span>${icon('chevR')}</button>` : ''}</div>
      </div>
      <div class="pt-viewport"><div class="pt-slide">${perThemeBoards(d.perTheme)}</div></div>
    </section>`;
  }

  document.getElementById('dash').innerHTML = tiles + global + perTheme;
  const dash = document.getElementById('dash');
  dash.querySelector('.pt-nav.prev')?.addEventListener('click', () => navigate(-1));
  dash.querySelector('.pt-nav.next')?.addEventListener('click', () => navigate(1));
  document.getElementById('updated').textContent = `updated ${new Date().toLocaleTimeString()}`;
}

function updatePtHead() {
  const prev = themes[(curIndex - 1 + themes.length) % themes.length];
  const next = themes[(curIndex + 1) % themes.length];
  const q = (s) => document.querySelector(s);
  if (q('.pt-title')) q('.pt-title').textContent = cap(selectedTheme);
  if (q('.pt-prevname')) q('.pt-prevname').textContent = cap(prev);
  if (q('.pt-nextname')) q('.pt-nextname').textContent = cap(next);
}

async function navigate(dir) {
  if (animating || themes.length < 2) return;
  const target = themes[(curIndex + dir + themes.length) % themes.length];
  let d;
  try { d = await (await fetch(`/api/dashboard?theme=${encodeURIComponent(target)}`)).json(); } catch { return; }
  if (d.error) return;

  const vp = document.querySelector('.pt-viewport');
  const cur = vp.querySelector('.pt-slide');
  if (!vp || !cur) return;
  animating = true;

  vp.style.height = `${cur.offsetHeight}px`;
  const nextSlide = document.createElement('div');
  nextSlide.className = 'pt-slide';
  nextSlide.innerHTML = perThemeBoards(d.perTheme);
  vp.appendChild(nextSlide);

  // position both absolutely inside the viewport
  for (const s of [cur, nextSlide]) s.classList.add('abs');
  cur.style.transform = 'translateX(0)';
  nextSlide.style.transform = `translateX(${dir > 0 ? 100 : -100}%)`;
  void vp.offsetWidth; // reflow

  for (const s of [cur, nextSlide]) s.classList.add('anim');
  cur.style.transform = `translateX(${dir > 0 ? -100 : 100}%)`;
  nextSlide.style.transform = 'translateX(0)';

  const done = () => {
    cur.remove();
    nextSlide.classList.remove('abs', 'anim');
    nextSlide.style.transform = '';
    vp.style.height = '';
    curIndex = (curIndex + dir + themes.length) % themes.length;
    selectedTheme = target;
    updatePtHead();
    animating = false;
  };
  nextSlide.addEventListener('transitionend', done, { once: true });
  setTimeout(() => { if (animating) done(); }, 400); // fallback
}

async function load() {
  const q = selectedTheme ? `?theme=${encodeURIComponent(selectedTheme)}` : '';
  try {
    const d = await (await fetch(`/api/dashboard${q}`)).json();
    if (d.error) { document.getElementById('dash').innerHTML = `<p class="desc">${esc(d.error)}</p>`; return; }
    render(d);
  } catch {
    document.getElementById('dash').innerHTML = '<p class="desc">couldn\'t load stats</p>';
  }
}

load();
setInterval(() => { if (!animating) load(); }, 15000);
