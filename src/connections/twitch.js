/**
 * Twitch OAuth — official Authorization Code flow against the streamer's OWN app
 * (Client ID + Secret from dev.twitch.tv/console/apps). No third party ever holds
 * the token. Tokens are minted here, stored locally, and auto-refreshed.
 */

const AUTHORIZE = 'https://id.twitch.tv/oauth2/authorize';
const TOKEN = 'https://id.twitch.tv/oauth2/token';
const VALIDATE = 'https://id.twitch.tv/oauth2/validate';

export const TWITCH_SCOPES = ['chat:read', 'chat:edit'];

/** Build the consent URL the streamer is sent to. */
export function authorizeUrl({ clientId, redirectUri, scopes = TWITCH_SCOPES, state, forceVerify = false }) {
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    state
  });
  if (forceVerify) p.set('force_verify', 'true');
  return `${AUTHORIZE}?${p.toString()}`;
}

/** Exchange an auth code for access + refresh tokens. */
export async function exchangeCode({ clientId, clientSecret, code, redirectUri }, fetchImpl = fetch) {
  const res = await fetchImpl(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri
    })
  });
  if (!res.ok) throw new Error(`token exchange failed (${res.status}): ${await safeText(res)}`);
  return res.json();
}

/** Trade a refresh token for a fresh access token. */
export async function refreshAccessToken({ clientId, clientSecret, refreshToken }, fetchImpl = fetch) {
  const res = await fetchImpl(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: refreshToken
    })
  });
  if (!res.ok) throw new Error(`token refresh failed (${res.status}): ${await safeText(res)}`);
  return res.json();
}

/** Validate a token and learn the login name + scopes it carries. */
export async function validateToken(accessToken, fetchImpl = fetch) {
  const res = await fetchImpl(VALIDATE, { headers: { authorization: `OAuth ${accessToken}` } });
  if (!res.ok) throw new Error(`validate failed (${res.status})`);
  return res.json(); // { login, user_id, client_id, scopes, expires_in }
}

async function safeText(res) {
  try { return await res.text(); } catch { return '?'; }
}

/**
 * Keeps a valid Twitch access token in the store, refreshing before expiry.
 * The chat adapter reads `current()` on every (re)connect, so refreshes heal
 * the connection automatically.
 */
export class TwitchTokenManager {
  constructor(store, { fetchImpl = fetch } = {}) {
    this.store = store;
    this.fetch = fetchImpl;
    this.timer = null;
  }

  conn() {
    return this.store.get('twitch');
  }
  isConnected() {
    const c = this.conn();
    return Boolean(c && c.accessToken && c.refreshToken);
  }
  current() {
    return this.conn()?.accessToken || null;
  }

  /** Persist a token response, learning the login name via validate(). */
  async saveTokens(tok) {
    const c = this.conn() || {};
    const expiresAt = Date.now() + (tok.expires_in ?? 3600) * 1000;
    let login = c.login;
    try { login = (await validateToken(tok.access_token, this.fetch)).login; } catch { /* keep old */ }
    return this.store.patch('twitch', {
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token ?? c.refreshToken,
      scope: tok.scope,
      expiresAt,
      login
    });
  }

  /** Return a valid access token, refreshing if it's within 5 min of expiry. */
  async ensureFresh() {
    const c = this.conn();
    if (!c?.refreshToken) return null;
    if (c.accessToken && Date.now() < (c.expiresAt || 0) - 5 * 60 * 1000) return c.accessToken;
    const tok = await refreshAccessToken(
      { clientId: c.clientId, clientSecret: c.clientSecret, refreshToken: c.refreshToken },
      this.fetch
    );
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
        console.error('[twitch] token refresh failed:', e.message);
      }
    }, 60 * 1000);
    this.timer.unref?.();
  }
  stopAutoRefresh() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Drop tokens but keep the app credentials + channel so reconnecting is easy. */
  disconnect() {
    const c = this.conn() || {};
    this.store.set('twitch', { clientId: c.clientId, clientSecret: c.clientSecret, channel: c.channel });
  }
}
