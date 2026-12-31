import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

import { sendChat, parseKickChatFrame, negotiateRealtime } from '../../connections/kick.js';

// Kick chat rides on Pusher. Public chatrooms need no auth to READ. Kick rotates
// the app key periodically (last seen 2026-10-13), so we fetch the current key +
// cluster from Kick's realtime negotiation endpoint at startup AND re-negotiate if
// Pusher rejects the key (error 4001/4003). These are the offline fallbacks.
// NOTE: this is Kick's PUBLIC client-side app key — Pusher keys are public by
// design (they identify the app to the browser), NOT a secret/credential. Kick
// ships this same value in its own frontend JS.
const DEFAULT_APP_KEY = '34bf7a0ff419a2a775b9'; // public Kick Pusher key, not a secret
const DEFAULT_CLUSTER = 'us2';
const pusherUrl = (key, cluster) => `wss://ws-${cluster}.pusher.com/app/${key}?protocol=7&client=js&version=8.4.0&flavour=web`;

/**
 * Kick chat adapter. Same contract as the Twitch one:
 *   - emits 'message' { platform:'kick', userId, username, text, isBroadcaster, isMod }
 *   - say(text) sends via the official Kick API (OAuth)
 *
 * Read = unofficial Pusher socket (works from localhost, no auth).
 * Send = official api.kick.com (your own OAuth app).
 */
export class KickAdapter extends EventEmitter {
  constructor({ channel, chatroomId, tokens, broadcasterUserId, appKey, debug }) {
    super();
    if (!chatroomId) throw new Error('KickAdapter needs a chatroomId (auto-resolved or set in the backoffice)');
    this.channel = channel;
    this.chatroomId = chatroomId;
    this.tokens = tokens || null;                    // KickTokenManager, for sending
    this.broadcasterUserId = broadcasterUserId || null; // the target channel's id
    this.appKeyOverride = appKey || process.env.KICK_APP_KEY || null; // forced key = no negotiation
    this.appKey = this.appKeyOverride || DEFAULT_APP_KEY;
    this.cluster = process.env.KICK_CLUSTER || DEFAULT_CLUSTER;
    this.debug = Boolean(debug);
    this.canSend = Boolean(tokens?.isConnected() && broadcasterUserId);
    this.ws = null;
    this._stopped = false;
    this._healing = false;
  }

  async start() {
    await this._resolveConfig();
    this._connect();
  }

  /** Learn the current Pusher key/cluster (unless forced via override). */
  async _resolveConfig() {
    if (this.appKeyOverride) return;
    try {
      const c = await negotiateRealtime();
      this.appKey = c.appKey;
      this.cluster = c.cluster;
      console.log(`[kick] realtime key ${c.appKey} (${c.cluster})`);
    } catch (e) {
      console.warn(`[kick] key negotiation failed (${e.message}) — using fallback ${this.appKey}`);
    }
  }

  async _rotateAndReconnect() {
    if (this._healing || this.appKeyOverride) return;
    this._healing = true;
    try {
      const c = await negotiateRealtime();
      if (c.appKey !== this.appKey || c.cluster !== this.cluster) {
        console.log(`[kick] key rotated → ${c.appKey} (${c.cluster}); reconnecting`);
        this.appKey = c.appKey;
        this.cluster = c.cluster;
      }
    } catch (e) {
      console.warn(`[kick] re-negotiation failed (${e.message})`);
    } finally {
      this._healing = false;
      try { this.ws?.close(); } catch {} // 'close' handler reconnects with the new key
    }
  }

  _connect() {
    this.ws = new WebSocket(pusherUrl(this.appKey, this.cluster));
    this.ws.on('open', () => console.log('[kick] socket open — waiting for Pusher handshake…'));
    this.ws.on('message', (raw) => this._onRaw(raw.toString()));
    this.ws.on('error', (e) => console.error(`[kick] socket error: ${e.message}`));
    this.ws.on('close', () => {
      if (!this._stopped) { console.log('[kick] socket closed — reconnecting in 2s'); setTimeout(() => this._connect(), 2000); }
    });
  }

  _subscribe() {
    const channel = `chatrooms.${this.chatroomId}.v2`;
    this.ws.send(JSON.stringify({ event: 'pusher:subscribe', data: { auth: '', channel } }));
    console.log(`[kick] connected — subscribing to ${channel}`);
  }

  _onRaw(raw) {
    let frame;
    try { frame = JSON.parse(raw); } catch { return; }

    switch (frame.event) {
      case 'pusher:connection_established':
        // MUST wait for this before subscribing — Pusher drops earlier subscribes
        return this._subscribe();
      case 'pusher_internal:subscription_succeeded':
        console.log(`[kick] subscribed to ${frame.channel} — reading chat ✓`);
        return;
      case 'pusher:error': {
        const data = typeof frame.data === 'string' ? safeParse(frame.data) : frame.data;
        console.error(`[kick] pusher error: ${JSON.stringify(data)}`);
        if (data?.code === 4001 || data?.code === 4003) this._rotateAndReconnect(); // key/cluster rotated → self-heal
        return;
      }
      case 'pusher:ping':
        try { this.ws.send(JSON.stringify({ event: 'pusher:pong', data: {} })); } catch {}
        return;
    }

    const msg = parseKickChatFrame(frame);
    if (msg) {
      if (this.debug) console.log(`[kick] <${msg.username}> ${msg.text}`);
      this.emit('message', { ...msg, channel: this.channel });
    }
  }

  async say(text) {
    if (!this.canSend || !this.tokens || !this.broadcasterUserId) return false;
    const accessToken = await this.tokens.ensureFresh();
    if (!accessToken) return false;
    // post into the target channel as the authorized user (DigiDeck-proven pattern)
    await sendChat({ accessToken, content: text, type: 'user', broadcasterUserId: this.broadcasterUserId });
    return true;
  }

  async stop() {
    this._stopped = true;
    try { this.ws?.close(); } catch {}
    this.removeAllListeners();
  }
}

function safeParse(s) {
  try { return JSON.parse(s); } catch { return {}; }
}
