import { EventEmitter } from 'node:events';
import readline from 'node:readline';

/**
 * Local test adapter. Reads lines from stdin so you can play the game without
 * a live Twitch channel. Same contract as the Twitch adapter.
 *
 *   alice: !dig        -> message from "alice"
 *   !dig               -> message from "tester"
 *   /burst 8           -> 8 different diggers fire the command at once
 *   /burst 5 !dig      -> same, explicit command
 *   /help              -> list sim commands
 *
 * Tip: run with  `npm run sim -- --no-cooldown`  to hammer !dig as one user.
 */
export class SimulatorAdapter extends EventEmitter {
  constructor({ command = '!dig' } = {}) {
    super();
    this.canSend = true;
    this.command = command;
  }

  async start() {
    this.rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    this.printHelp();
    this.rl.on('line', (line) => {
      line = line.trim();
      if (!line) return;

      if (line.startsWith('/')) return this.handleMeta(line);

      let username = 'tester';
      let text = line;
      const m = line.match(/^([\w]+)\s*:\s*(.*)$/);
      if (m) {
        username = m[1];
        text = m[2];
      }
      this.send(username, text);
    });
  }

  handleMeta(line) {
    const [cmd, ...args] = line.slice(1).split(/\s+/);
    if (cmd === 'help') return this.printHelp();
    if (cmd === 'burst') {
      const n = Math.max(1, Math.min(50, parseInt(args[0], 10) || 5));
      const text = args[1] || this.command;
      for (let i = 1; i <= n; i++) this.send(`digger${i}`, text); // all in this tick = simultaneous
      console.log(`\x1b[90m[sim] burst: ${n}x "${text}" from digger1..${n}\x1b[0m`);
      return;
    }
    console.log(`\x1b[90m[sim] unknown command "/${cmd}" — try /help\x1b[0m`);
  }

  send(username, text) {
    const u = username.toLowerCase();
    // local tool: treat the default "tester"/"broadcaster" as the streamer so
    // broadcaster-only commands (e.g. !newsession) are testable in the sim.
    this.emit('message', {
      platform: 'sim', channel: '#sim', userId: u, username, text,
      isBroadcaster: u === 'tester' || u === 'broadcaster', isMod: false
    });
  }

  printHelp() {
    console.log(
      '\x1b[90m[sim] commands:\n' +
      `   <user>: <msg>   send a message as <user>   (e.g.  alice: ${this.command})\n` +
      `   ${this.command}            send as "tester"\n` +
      '   /burst [n] [cmd]  fire n diggers at once (default 5) — tests the overlay stack\n' +
      '   /help           show this\n' +
      '   Ctrl+C          quit\x1b[0m'
    );
  }

  async say(text) {
    console.log(`\x1b[36m[bot] ${text}\x1b[0m`);
    return true;
  }

  async stop() {
    this.rl?.close();
    this.removeAllListeners();
  }
}
