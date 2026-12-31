import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as twitch from '../connections/twitch.js';
import * as kick from '../connections/kick.js';
import * as themes from '../themes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// item-image uploads
const IMG_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const IMG_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const MAX_IMG = 3 * 1024 * 1024; // 3 MB

// per-platform OAuth wiring (Twitch = no PKCE, Kick = PKCE)
const OAUTH = {
  twitch: { authorizeUrl: twitch.authorizeUrl, exchange: twitch.exchangeCode, scopes: twitch.TWITCH_SCOPES, pkce: false },
  kick: { authorizeUrl: kick.authorizeUrl, exchange: kick.exchangeCode, scopes: kick.KICK_SCOPES, pkce: true }
};

/**
 * The backoffice: a LOCAL-ONLY admin app (binds to 127.0.0.1). It holds secrets
 * and can act as your bot, so it must never be exposed publicly.
 *
 * `platforms` = { twitch: { tokens, redirectUri, onConnected }, kick: {...} }.
 * Each is optional; only wired-up platforms get routes + status.
 */
export function startBackoffice({ port, store, platforms, themeConfig, db, currentTheme, imagesDir }) {
  const pending = new Map(); // state -> { platform, verifier? }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    try {
      if (req.method === 'GET' && url.pathname === '/api/status') return json(res, status());

      // ---- item images ----
      if (url.pathname.startsWith('/img/') && imagesDir) {
        const file = path.join(imagesDir, path.basename(url.pathname)); // basename blocks traversal
        return fs.readFile(file, (err, data) => {
          if (err) { res.writeHead(404); res.end('not found'); return; }
          res.writeHead(200, { 'content-type': IMG_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
          res.end(data);
        });
      }
      if (req.method === 'POST' && url.pathname === '/api/upload') {
        if (!imagesDir) return json(res, { error: 'uploads not enabled' }, 404);
        const ext = IMG_EXT[(req.headers['content-type'] || '').split(';')[0].trim()];
        if (!ext) return json(res, { ok: false, error: 'only PNG, JPEG, GIF or WebP images' }, 400);
        const buf = await readBuffer(req, MAX_IMG);
        if (!buf) return json(res, { ok: false, error: 'image too large (max 3 MB)' }, 400);
        fs.mkdirSync(imagesDir, { recursive: true });
        const filename = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
        fs.writeFileSync(path.join(imagesDir, filename), buf);
        return json(res, { ok: true, filename, url: `/img/${filename}` });
      }

      // ---- dashboard (read-only stats) ----
      if (req.method === 'GET' && url.pathname === '/api/dashboard') {
        if (!db) return json(res, { error: 'dashboard not enabled' }, 404);
        const themes = db.listThemes();
        const sel = url.searchParams.get('theme');
        const theme = sel && themes.includes(sel) ? sel
          : (currentTheme && themes.includes(currentTheme) ? currentTheme : (themes[0] || null));
        return json(res, {
          themes, currentTheme, selectedTheme: theme,
          totals: db.economyTotals(),
          global: {
            balance: db.topBy('currency', 5),
            level: db.topBy('level', 5),
            active: db.topBy('total_digs', 5)
          },
          perTheme: theme ? {
            theme,
            deepest: db.topDepth(theme, 5),
            topFinds: db.topFinds(theme, 5),
            collectors: db.topCollectors(theme, 5)
          } : null
        });
      }

      // ---- themes registry (list / create / activate / delete) ----
      if (url.pathname === '/api/themes') {
        if (!themeConfig) return json(res, { error: 'not enabled' }, 404);
        if (req.method === 'GET') {
          const active = themes.getActive(themeConfig.activeFile, currentTheme);
          const list = themes.listThemes(themeConfig.dir).map((t) => ({ ...t, active: t.id === active, running: t.id === currentTheme }));
          return json(res, { themes: list, active, running: currentTheme });
        }
        if (req.method === 'POST') { // create by clone
          const body = await readJson(req);
          const result = themes.createTheme(themeConfig.dir, String(body.id || '').trim().toLowerCase(), { from: body.from, displayName: body.displayName });
          return json(res, result, result.ok ? 200 : 400);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/themes/active') {
        if (!themeConfig) return json(res, { error: 'not enabled' }, 404);
        const body = await readJson(req);
        if (!themes.listThemes(themeConfig.dir).some((t) => t.id === body.id)) return json(res, { ok: false, error: 'theme not found' }, 400);
        themes.setActive(themeConfig.activeFile, body.id);
        return json(res, { ok: true, active: body.id, running: currentTheme });
      }
      if (req.method === 'POST' && url.pathname === '/api/themes/delete') {
        if (!themeConfig) return json(res, { error: 'not enabled' }, 404);
        const body = await readJson(req);
        const active = themes.getActive(themeConfig.activeFile, currentTheme);
        if (body.id === active || body.id === currentTheme) return json(res, { ok: false, error: "can't delete the active/running theme" }, 400);
        const result = themes.deleteTheme(themeConfig.dir, body.id);
        return json(res, result, result.ok ? 200 : 400);
      }

      // ---- theme editor (a single theme by id) ----
      if (url.pathname === '/api/theme') {
        if (!themeConfig) return json(res, { error: 'editor not enabled' }, 404);
        const id = url.searchParams.get('id') || currentTheme;
        if (req.method === 'GET') {
          let theme;
          try { theme = themes.loadTheme(themeConfig.dir, id); } catch { return json(res, { error: `theme "${id}" not found` }, 404); }
          let global = { items: [] };
          try { global = JSON.parse(fs.readFileSync(themeConfig.globalPath, 'utf8')); } catch {}
          return json(res, {
            id, displayName: theme.displayName, command: theme.command, unit: theme.unit, cooldownSeconds: theme.cooldownSeconds,
            rarities: theme.rarities || [], depths: theme.depths || [], flavor: theme.flavor || {},
            global: { items: global.items || [] }
          });
        }
        if (req.method === 'POST') {
          const body = await readJson(req);
          const result = themes.saveTheme(themeConfig.dir, id, body, themeConfig.globalPath);
          return json(res, result, result.ok ? 200 : 400);
        }
      }

      const m = url.pathname.match(/^\/(?:api|auth)\/(twitch|kick)\/(\w+)$/);
      if (m) {
        const [, platform, action] = m;
        const pc = platforms[platform];
        if (!pc) return json(res, { error: 'platform not enabled' }, 404);

        if (req.method === 'POST' && action === 'config') {
          const body = await readJson(req);
          const patch = {};
          if (isStr(body.clientId)) patch.clientId = body.clientId.trim();
          if (isStr(body.clientSecret)) patch.clientSecret = body.clientSecret.trim();
          if (typeof body.channel === 'string') patch.channel = body.channel.trim().replace(/^#/, '').toLowerCase();
          if (platform === 'kick' && typeof body.chatroomId === 'string') patch.chatroomId = body.chatroomId.trim() || undefined;
          store.patch(platform, patch);
          return json(res, status());
        }
        if (req.method === 'POST' && action === 'disconnect') {
          pc.tokens.disconnect();
          return json(res, status());
        }
        if (req.method === 'GET' && action === 'start') return startOAuth(res, platform, pc);
        if (req.method === 'GET' && action === 'callback') return callbackOAuth(res, url, platform, pc);
      }

      return serveStatic(res, url.pathname);
    } catch (e) {
      console.error('[backoffice] error:', e.message);
      if (url.pathname.startsWith('/auth/')) return redirect(res, `/?error=${encodeURIComponent(e.message)}`);
      return json(res, { error: e.message }, 500);
    }
  });

  server.listen(port, '127.0.0.1'); // loopback ONLY

  function startOAuth(res, platform, pc) {
    const conn = store.get(platform);
    if (!conn?.clientId) return redirect(res, '/?error=configure_first');
    const o = OAUTH[platform];
    const state = crypto.randomBytes(16).toString('hex');
    const entry = { platform };
    let codeChallenge;
    if (o.pkce) {
      const pair = kick.pkcePair();
      entry.verifier = pair.verifier;
      codeChallenge = pair.challenge;
    }
    pending.set(state, entry);
    return redirect(res, o.authorizeUrl({ clientId: conn.clientId, redirectUri: pc.redirectUri, scopes: o.scopes, state, codeChallenge, forceVerify: true }));
  }

  async function callbackOAuth(res, url, platform, pc) {
    const err = url.searchParams.get('error');
    if (err) return redirect(res, `/?error=${encodeURIComponent(url.searchParams.get('error_description') || err)}`);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const entry = state && pending.get(state);
    if (!code || !entry || entry.platform !== platform) return redirect(res, '/?error=bad_state');
    pending.delete(state);

    const conn = store.get(platform);
    const tok = await OAUTH[platform].exchange({
      clientId: conn.clientId, clientSecret: conn.clientSecret, code,
      redirectUri: pc.redirectUri, codeVerifier: entry.verifier
    });
    const saved = await pc.tokens.saveTokens(tok);
    try { pc.onConnected?.(saved.login); } catch (e) { console.error('[backoffice] onConnected error:', e.message); }
    return redirect(res, `/?connected=${platform}`);
  }

  function status() {
    const out = {};
    for (const [platform, pc] of Object.entries(platforms)) {
      const c = store.get(platform) || {};
      out[platform] = {
        enabled: true,
        configured: Boolean(c.clientId && c.clientSecret),
        clientIdSet: Boolean(c.clientId),
        secretSet: Boolean(c.clientSecret),
        connected: pc.tokens.isConnected(),
        login: c.login || null,
        channel: c.channel || null,
        chatroomId: c.chatroomId || null,
        scopes: c.scope || null,
        redirectUri: pc.redirectUri
      };
    }
    return out;
  }

  return { url: `http://localhost:${port}`, status, close: () => server.close() };
}

const isStr = (v) => typeof v === 'string' && v.trim();

function serveStatic(res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  if (!path.extname(p)) p += '.html'; // pretty URLs: /items -> items.html
  const file = path.join(PUBLIC, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}
function json(res, obj, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}
function redirect(res, location) {
  res.writeHead(302, { location });
  res.end();
}
function readJson(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}
function readBuffer(req, max) {
  // Drain the whole body even when over-limit (discarding it), then reject on
  // 'end' — destroying mid-stream resets the socket before we can send a 400.
  return new Promise((resolve) => {
    let chunks = []; let size = 0; let over = false;
    req.on('data', (c) => { size += c.length; if (size > max) { over = true; chunks = []; return; } chunks.push(c); });
    req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}
