import tmi from 'tmi.js';
import { EventEmitter } from 'node:events';

/**
 * Twitch chat adapter.
 *
 * Contract (shared by every chat adapter):
 *   - emits 'message' with { platform, channel, userId, username, text }
 *   - exposes async say(text) -> boolean (did we actually post?)
 *   - exposes async start()
 *
 * Kick, YouTube, etc. implement the same contract and drop straight in.
 *
 * Auth note: with no username/oauth we connect anonymously (read-only). The
 * game still works end to end; the bot just can't post replies back to chat.
 */
export class TwitchAdapter extends EventEmitter {
  constructor({ channel, username, oauth, getToken }) {
    super();
    if (!channel) throw new Error('TWITCH_CHANNEL is required for the twitch adapter');
    this.channel = channel.replace(/^#/, '');
    // getToken() returns a (possibly refreshed) access token on every (re)connect,
    // so a token refresh heals the connection without a restart.
    this.canSend = Boolean(username && (oauth || getToken));

    const opts = {
      channels: [this.channel],
      connection: { reconnect: true, secure: true }
    };
    if (this.canSend) opts.identity = { username, password: getToken || oauth };

    this.client = new tmi.Client(opts);
  }

  async start() {
    this.client.on('message', (channel, tags, message, self) => {
      if (self) return;
      this.emit('message', {
        platform: 'twitch',
        channel,
        userId: tags['user-id'] || tags.username,
        username: tags['display-name'] || tags.username,
        text: (message || '').trim(),
        isBroadcaster: Boolean(tags.badges?.broadcaster) || tags.username === this.channel,
        isMod: Boolean(tags.mod) || tags['user-type'] === 'mod'
      });
    });
    await this.client.connect();
  }

  async say(text) {
    if (!this.canSend) return false;
    await this.client.say(this.channel, text);
    return true;
  }

  async stop() {
    try { await this.client.disconnect(); } catch { /* already down */ }
    this.removeAllListeners();
  }
}
