async function api(path, opts) {
  const res = await fetch(path, opts);
  return res.json();
}

function flash(msg, kind) {
  const el = document.getElementById('flash');
  el.textContent = msg;
  el.className = `flash ${kind}`;
  el.hidden = false;
}

const cards = [...document.querySelectorAll('[data-platform]')];

function cfgBody(card) {
  const get = (sel) => card.querySelector(`[data-${sel}]`)?.value ?? '';
  const body = {
    channel: get('channel'),
    clientId: get('clientid'),
    clientSecret: get('clientsecret')
  };
  const cr = card.querySelector('[data-chatroomid]');
  if (cr) body.chatroomId = cr.value;
  return body;
}

function renderCard(card, s) {
  const platform = card.dataset.platform;
  const badge = card.querySelector('[data-badge]');
  if (s.connected) {
    badge.textContent = `Connected${s.login ? ` · ${s.login}` : ''}`;
    badge.className = 'badge ok';
  } else {
    badge.textContent = s.configured ? 'Not connected' : 'Not set up';
    badge.className = 'badge off';
  }
  card.querySelector('[data-redirect]').textContent = s.redirectUri;
  const channel = card.querySelector('[data-channel]');
  if (s.channel && !channel.value) channel.value = s.channel;
  const cr = card.querySelector('[data-chatroomid]');
  if (cr && s.chatroomId && !cr.value) cr.value = s.chatroomId;
  if (s.clientIdSet) card.querySelector('[data-clientid]').placeholder = '•••• saved (blank = keep)';
  if (s.secretSet) card.querySelector('[data-clientsecret]').placeholder = '•••• saved (blank = keep)';
  card.querySelector('[data-connect]').textContent = s.connected ? 'Reconnect' : `Connect ${platform[0].toUpperCase()}${platform.slice(1)}`;
  card.querySelector('[data-disconnect]').hidden = !s.connected;
}

function render(status) {
  for (const card of cards) {
    const s = status[card.dataset.platform];
    if (s) renderCard(card, s);
  }
}

async function load() {
  render(await api('/api/status'));
}

for (const card of cards) {
  const platform = card.dataset.platform;

  card.querySelector('[data-save]')?.addEventListener('click', async () => {
    render(await api(`/api/${platform}/config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cfgBody(card)) }));
    card.querySelector('[data-clientsecret]').value = '';
    flash('Saved', 'ok');
  });

  card.querySelector('[data-connect]')?.addEventListener('click', async () => {
    await api(`/api/${platform}/config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cfgBody(card)) });
    window.location = `/auth/${platform}/start`;
  });

  card.querySelector('[data-disconnect]')?.addEventListener('click', async () => {
    render(await api(`/api/${platform}/disconnect`, { method: 'POST' }));
    flash('Disconnected — app credentials kept, connect any time', 'ok');
  });

  card.querySelector('[data-copy]')?.addEventListener('click', (e) => {
    navigator.clipboard?.writeText(card.querySelector('[data-redirect]').textContent);
    e.target.textContent = 'copied';
    setTimeout(() => (e.target.textContent = 'copy'), 1200);
  });
}

// flash from OAuth redirect (?connected=<platform> or ?error=…)
const params = new URLSearchParams(location.search);
if (params.get('connected')) {
  const p = params.get('connected');
  flash(`${p[0].toUpperCase()}${p.slice(1)} connected — the bot is live`, 'ok');
}
if (params.get('error')) {
  const e = params.get('error');
  flash(e === 'configure_first' ? 'Enter your Client ID and Secret, then Save'
    : e === 'bad_state' ? 'Auth session expired — try Connect again'
    : `Connect failed: ${e}`, 'err');
}
if (params.has('connected') || params.has('error')) history.replaceState({}, '', '/');

load();
