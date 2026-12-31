const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function flash(msg, kind) {
  const el = document.getElementById('flash');
  el.textContent = msg; el.className = `flash ${kind}`; el.hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function api(path, opts) { return (await fetch(path, opts)).json(); }

function badge(t) {
  if (t.active && t.running) return '<span class="badge ok">active · running</span>';
  if (t.active) return '<span class="badge ok">active · restart to run</span>';
  if (t.running) return '<span class="badge soon-badge">running now</span>';
  return '';
}

function render(d) {
  const list = document.getElementById('list');
  list.innerHTML = d.themes.map((t) => `
    <div class="card theme-row">
      <div class="card-head">
        <h2>${esc(t.displayName)} <small class="muted">${esc(t.id)} · ${esc(t.command || '')}</small></h2>
        ${badge(t)}
      </div>
      <div class="actions">
        <a class="btn primary" href="/items?id=${encodeURIComponent(t.id)}">Edit</a>
        ${t.active ? '' : `<button class="btn" data-act="activate" data-id="${esc(t.id)}">Set active</button>`}
        <button class="btn" data-act="dup" data-id="${esc(t.id)}">Duplicate</button>
        ${t.active || t.running ? '' : `<button class="btn ghost" data-act="del" data-id="${esc(t.id)}">Delete</button>`}
      </div>
    </div>`).join('');

  const from = document.getElementById('from');
  from.innerHTML = d.themes.map((t) => `<option value="${esc(t.id)}">${esc(t.displayName)}</option>`).join('');

  list.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => action(b.dataset.act, b.dataset.id)));
}

async function action(act, id) {
  if (act === 'activate') {
    const r = await api('/api/themes/active', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
    if (r.ok) { flash(`"${id}" is now the active theme — restart the app to run it`, 'ok'); load(); }
    else flash(r.error || 'could not set active', 'err');
  } else if (act === 'dup') {
    document.getElementById('from').value = id;
    document.getElementById('newid').value = `${id}-copy`;
    document.getElementById('newname').value = '';
    document.getElementById('newid').focus();
    document.getElementById('create').scrollIntoView({ behavior: 'smooth' });
  } else if (act === 'del') {
    if (!confirm(`Delete theme "${id}"? This removes its theme file (its player data stays in the DB).`)) return;
    const r = await api('/api/themes/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
    if (r.ok) { flash(`Deleted "${id}"`, 'ok'); load(); }
    else flash(r.error || 'could not delete', 'err');
  }
}

document.getElementById('create').addEventListener('click', async () => {
  const id = document.getElementById('newid').value.trim().toLowerCase();
  const from = document.getElementById('from').value;
  const displayName = document.getElementById('newname').value.trim();
  const r = await api('/api/themes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, from, displayName }) });
  if (r.ok) { flash(`Created "${id}" — opening the editor…`, 'ok'); location.href = `/items?id=${encodeURIComponent(id)}`; }
  else flash(r.error || 'could not create', 'err');
});

async function load() { render(await api('/api/themes')); }
load();
