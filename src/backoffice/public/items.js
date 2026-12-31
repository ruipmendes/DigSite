const themeId = new URLSearchParams(location.search).get('id') || '';
const state = { id: themeId, displayName: '', command: '', unit: 'm', cooldownSeconds: 20, flavor: {}, rarities: [], depths: [], global: { items: [] } };

// tiny DOM helper
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v != null) el.setAttribute(k, v);
  }
  for (const kid of kids) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function flash(msg, kind) {
  const el = document.getElementById('flash');
  el.textContent = msg;
  el.className = `flash ${kind}`;
  el.hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

const txt = (obj, key, ph = '') => {
  const i = h('input', { value: obj[key] ?? '', placeholder: ph });
  i.addEventListener('input', () => (obj[key] = i.value));
  return i;
};
const num = (obj, key) => {
  const i = h('input', { type: 'number', class: 'n', value: obj[key] ?? 0 });
  i.addEventListener('input', () => (obj[key] = i.value === '' ? 0 : Number(i.value)));
  return i;
};
const color = (obj, key) => {
  const i = h('input', { type: 'color', value: obj[key] || '#888888' });
  i.addEventListener('input', () => (obj[key] = i.value));
  return i;
};
const raritySelect = (obj) => {
  const s = h('select');
  for (const r of state.rarities) {
    const o = h('option', { value: r.id }, r.label);
    if (r.id === obj.rarity) o.selected = true;
    s.append(o);
  }
  s.addEventListener('change', () => (obj.rarity = s.value));
  return s;
};

async function uploadImage(file) {
  return (await fetch('/api/upload', { method: 'POST', headers: { 'content-type': file.type }, body: file })).json();
}

function imageCell(it) {
  const cell = h('div', { class: 'imgcell' });
  if (it.image) {
    cell.append(
      h('img', { class: 'thumb', src: `/img/${encodeURIComponent(it.image)}`, title: it.image }),
      h('button', { class: 'mini del', title: 'remove image', onclick: () => { it.image = null; render(); } }, '✕'));
  } else {
    const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: 'display:none' });
    file.addEventListener('change', async () => {
      const f = file.files[0]; if (!f) return;
      const r = await uploadImage(f);
      if (r.ok) { it.image = r.filename; render(); flash('Image uploaded', 'ok'); }
      else flash(r.error || 'upload failed', 'err');
    });
    cell.append(h('button', { class: 'mini', title: 'upload image (overrides emoji on the overlay)', onclick: () => file.click() }, 'upload'), file);
  }
  return cell;
}

function itemsTable(list) {
  const wrap = h('div', { class: 'items' });
  wrap.append(h('div', { class: 'irow head' },
    h('span', {}, 'Name'), h('span', {}, 'Emoji'), h('span', {}, 'Image'), h('span', {}, 'Rarity'), h('span', {}, 'Value'), h('span', {}, '')));
  for (const it of list) {
    wrap.append(h('div', { class: 'irow' },
      txt(it, 'name', 'name'),
      txt(it, 'emoji', '🙂'),
      imageCell(it),
      raritySelect(it),
      num(it, 'value'),
      h('button', { class: 'mini del', onclick: () => { list.splice(list.indexOf(it), 1); render(); } }, '✕')));
  }
  wrap.append(h('button', {
    class: 'mini add',
    onclick: () => { list.push({ name: '', rarity: state.rarities[0]?.id || 'common', emoji: '', value: 1 }); render(); }
  }, '+ add item'));
  return wrap;
}

function iconNode(name) {
  const s = document.createElement('span');
  s.innerHTML = icon(name); // from ui.js
  return s.firstChild;
}

function render() {
  const ed = document.getElementById('editor');
  ed.innerHTML = '';

  // identity
  ed.append(h('section', { class: 'card' }, h('h2', {}, iconNode('tag'), 'Identity'),
    h('div', { class: 'meta-grid' },
      h('label', {}, 'Display name', txt(state, 'displayName')),
      h('label', {}, 'Command', txt(state, 'command')),
      h('label', {}, 'Unit', txt(state, 'unit')),
      h('label', {}, 'Cooldown (s)', num(state, 'cooldownSeconds')))));

  // messages (flavor)
  const fl = h('section', { class: 'card' }, h('h2', {}, iconNode('message'), 'Messages'),
    h('p', { class: 'desc' }, 'Chat & overlay text. Keep the {placeholders} — e.g. {user}, {item}, {depth}, {tier}, {value}.'));
  for (const key of Object.keys(state.flavor)) {
    fl.append(h('label', { class: 'flavor-row' }, h('code', {}, key), txt(state.flavor, key)));
  }
  ed.append(fl);

  // rarities
  const rar = h('section', { class: 'card' }, h('h2', {}, iconNode('sliders'), 'Rarities'),
    h('p', { class: 'desc' }, 'Higher weight = more common. Id is fixed (items reference it).'));
  const rhead = h('div', { class: 'rrow head' }, h('span', {}, 'Id'), h('span', {}, 'Label'), h('span', {}, 'Color'), h('span', {}, 'Weight'));
  rar.append(rhead);
  for (const r of state.rarities) rar.append(h('div', { class: 'rrow' }, h('code', {}, r.id), txt(r, 'label'), color(r, 'color'), num(r, 'weight')));
  ed.append(rar);

  // tiers
  for (const t of state.depths) {
    ed.append(h('section', { class: 'card' },
      h('h2', {}, iconNode('layers'), t.name || t.id),
      h('div', { class: 'meta-grid' },
        h('label', {}, 'Name', txt(t, 'name')),
        h('label', {}, `Min depth (${state.unit})`, num(t, 'minDepth')),
        h('label', {}, 'Min level', num(t, 'minLevel')),
        h('label', {}, 'Hazard (0–1)', num(t, 'hazard'))),
      itemsTable(t.items)));
  }

  // global pool
  ed.append(h('section', { class: 'card global' },
    h('h2', {}, iconNode('globe'), 'Global pool'),
    h('p', { class: 'desc' }, 'Treasures any theme can drop — but only at a rarity the current tier offers, so depth scaling still holds.'),
    itemsTable(state.global.items)));
}

async function load() {
  const j = await (await fetch(`/api/theme${themeId ? `?id=${encodeURIComponent(themeId)}` : ''}`)).json();
  if (j.error) { document.getElementById('editor').innerHTML = `<p class="desc">${j.error}</p>`; return; }
  Object.assign(state, {
    id: j.id, rarities: j.rarities, depths: j.depths, global: j.global || { items: [] },
    unit: j.unit || 'm', displayName: j.displayName, command: j.command || '',
    cooldownSeconds: j.cooldownSeconds ?? 20, flavor: j.flavor || {}
  });
  document.querySelector('header .sub').innerHTML = `<a href="/themes">← Themes</a> · editing <b>${j.displayName}</b> (<code>${j.id}</code>) · applies on next app start`;
  render();
}

document.getElementById('save').addEventListener('click', async () => {
  const res = await fetch(`/api/theme${state.id ? `?id=${encodeURIComponent(state.id)}` : ''}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      displayName: state.displayName, command: state.command, unit: state.unit, cooldownSeconds: state.cooldownSeconds,
      flavor: state.flavor, rarities: state.rarities, depths: state.depths, global: state.global
    })
  });
  const j = await res.json();
  if (j.ok) flash('Saved — restart to apply the new loot', 'ok');
  else flash('Not saved — ' + (j.errors || [j.error]).join(' · '), 'err');
});

load();
