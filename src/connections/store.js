import fs from 'node:fs';
import path from 'node:path';

/**
 * Platform-agnostic connection store. One JSON file, keyed by platform
 * ("twitch", later "kick", …). Holds app credentials + OAuth tokens.
 *
 * SECURITY: this file contains secrets and tokens — it is git-ignored and should
 * stay on the streamer's machine. Never log or transmit its contents.
 */
export function makeConnectionStore(filePath) {
  function readAll() {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return {};
    }
  }
  function writeAll(data) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  }
  return {
    get(platform) {
      return readAll()[platform] || null;
    },
    set(platform, value) {
      const all = readAll();
      all[platform] = value;
      writeAll(all);
      return all[platform];
    },
    patch(platform, partial) {
      const all = readAll();
      all[platform] = { ...(all[platform] || {}), ...partial };
      writeAll(all);
      return all[platform];
    },
    clear(platform) {
      const all = readAll();
      delete all[platform];
      writeAll(all);
    }
  };
}
