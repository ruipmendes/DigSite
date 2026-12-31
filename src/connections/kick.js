import crypto from 'node:crypto';

/**
 * Kick OAuth (official, OAuth 2.1 + PKCE) against the streamer's OWN Kick app.
 * Used to SEND chat. Reading chat is handled by the adapter over Kick's Pusher
 * socket (no auth), because Kick's only official read path is webhooks (which a
 * localhost app can't receive without a tunnel).
 *
 * Endpoints confirmed against docs.kick.com (2026-12-16).
 */

const AUTHORIZE = 'https://id.kick.com/oauth/authorize';
const TOKEN = 'https://id.kick.com/oauth/token';
const API = 'https://api.kick.com/public/v1';

export const KICK_SCOPES = ['chat:write', 'channel:read', 'user:read'];

/** PKCE verifier + S256 challenge. */
export function pkcePair() {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function authorizeUrl({ clientId, redirectUri, scopes = KICK_SCOPES, state, codeChallenge }) {
  const p = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: scopes.join(' '),
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256'
  });
  return `${AUTHORIZE}?${p.toString()}`;
}

export async function exchangeCode({ clientId, clientSecret, code, redirectUri, codeVerifier }, f = fetch) {
  const res = await f(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
      code
    })
  });
  if (!res.ok) throw new Error(`kick token exchange failed (${res.status}): ${await safeText(res)}`);
  return res.json();
}

export async function refreshAccessToken({ clientId, clientSecret, refreshToken }, f = fetch) {
  const res = await f(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: clientSecret
    })
  });
  if (!res.ok) throw new Error(`kick token refresh failed (${res.status}): ${await safeText(res)}`);
  return res.json();
}

// ---- official API helpers ----

export async function getSelfUser(accessToken, f = fetch) {
  const res = await f(`${API}/users`, { headers: { authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`kick /users failed (${res.status})`);
  return (await res.json()).data?.[0] || null; // { user_id, name, ... }
}

export async function getChannelBySlug(accessToken, slug, f = fetch) {
  const res = await f(`${API}/channels?slug=${encodeURIComponent(slug)}`, { headers: { authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new Error(`kick /channels failed (${res.status})`);
  return (await res.json()).data?.[0] || null; // { broadcaster_user_id, slug, ... }
}

export async function sendChat({ accessToken, content, type = 'user', broadcasterUserId, replyToMessageId }, f = fetch) {
  const safe = String(content).replace(/[\r\n]+/g, ' ').slice(0, 500); // Kick rejects newlines
  const body = { content: safe, type };
  if (type === 'user' && broadcasterUserId) body.broadcaster_user_id = broadcasterUserId;
  if (replyToMessageId) body.reply_to_message_id = replyToMessageId;
  const res = await f(`${API}/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`kick send failed (${res.status}): ${await safeText(res)}`);
  return res.json();
}

/**
 * Ask Kick's realtime negotiation endpoint for the CURRENT Pusher app key +
 * cluster. Kick rotates these periodically; fetching at runtime self-heals.
 * (Requesting the pusher provider explicitly — Kick defaults to Centrifugo.)
 */
export async function negotiateRealtime(f = fetch) {
  const res = await f('https://web.kick.com/api/v1/realtime/connection', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'Mozilla/5.0' },
    body: JSON.stringify({
      client: { id: crypto.randomUUID(), type: 'web' },
      capabilities: { accepted_providers: [{ provider: 'pusher' }] }
    })
  });
  if (!res.ok) throw new Error(`realtime negotiation failed (${res.status})`);
  const conn = (await res.json())?.data?.connections?.find((c) => c.provider === 'pusher');
  if (!conn?.credentials?.app_key) throw new Error('no pusher credentials in negotiation response');
  return { appKey: conn.credentials.app_key, cluster: conn.credentials.cluster || 'us2' };
}

/** Resolve a channel slug to its Pusher chatroom id (unofficial v2 endpoint). */
export async function resolveChatroomId(slug, f = fetch) {
  const res = await f(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`, {
    headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' }
  });
  if (!res.ok) throw new Error(`chatroom lookup failed (${res.status})`);
  return (await res.json()).chatroom?.id ?? null;
}

/**
 * Parse a raw Pusher frame into a normalized chat message, or null if it isn't
 * a chat message. Pure + testable: the ChatMessageEvent `data` is a JSON string.
 */
export function parseKickChatFrame(raw) {
  let frame;
  try { frame = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
  if (frame?.event !== 'App\\Events\\ChatMessageEvent') return null;
  let d;
  try { d = typeof frame.data === 'string' ? JSON.parse(frame.data) : frame.data; } catch { return null; }
  const sender = d?.sender || {};
  const badges = sender.identity?.badges || [];
  return {
    platform: 'kick',
    userId: String(sender.id ?? sender.slug ?? sender.username ?? 'unknown'),
    username: sender.username || sender.slug || 'kickuser',
    text: String(d?.content ?? '').trim(),
    isBroadcaster: badges.some((b) => b.type === 'broadcaster'),
    isMod: badges.some((b) => b.type === 'moderator')
  };
}

async function safeText(res) {
  try { return await res.text(); } catch { return '?'; }
}

/** Keeps a valid Kick access token in the store (same shape as the Twitch one). */
export class KickTokenManager {
  constructor(store, { fetchImpl = fetch } = {}) {
    this.store = store;
    this.fetch = fetchImpl;
    this.timer = null;
  }
  conn() { return this.store.get('kick'); }
  isConnected() { const c = this.conn(); return Boolean(c && c.accessToken && c.refreshToken); }
  current() { return this.conn()?.accessToken || null; }

  async saveTokens(tok) {
    const c = this.conn() || {};
    const expiresAt = Date.now() + (tok.expires_in ?? 7200) * 1000;
    let login = c.login, userId = c.userId;
    try {
      const u = await getSelfUser(tok.access_token, this.fetch);
      if (u) { login = u.name; userId = u.user_id; }
    } catch { /* keep old */ }
    return this.store.patch('kick', {
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token ?? c.refreshToken,
      scope: tok.scope,
      expiresAt, login, userId
    });
  }

  async ensureFresh() {
    const c = this.conn();
    if (!c?.refreshToken) return null;
    if (c.accessToken && Date.now() < (c.expiresAt || 0) - 5 * 60 * 1000) return c.accessToken;
    const tok = await refreshAccessToken({ clientId: c.clientId, clientSecret: c.clientSecret, refreshToken: c.refreshToken }, this.fetch);
    return (await this.saveTokens(tok)).accessToken;
  }

  startAutoRefresh(onRefresh) {
    this.stopAutoRefresh();
    this.timer = setInterval(async () => {
      try {
        const before = this.current();
        const t = await this.ensureFresh();
        if (t && t !== before && onRefresh) onRefresh(t);
      } catch (e) {
        console.error('[kick] token refresh failed:', e.message);
      }
    }, 60 * 1000);
    this.timer.unref?.();
  }
  stopAutoRefresh() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  disconnect() {
    const c = this.conn() || {};
    this.store.set('kick', { clientId: c.clientId, clientSecret: c.clientSecret, channel: c.channel, chatroomId: c.chatroomId });
  }
}
