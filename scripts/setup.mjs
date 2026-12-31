#!/usr/bin/env node
// Digsite setup: checks requirements, installs dependencies, prepares .env, and
// (on Windows) makes a desktop shortcut to the launcher. Cross-platform; uses
// only Node built-ins so it runs before `npm install`.
//   node scripts/setup.mjs          full setup
//   node scripts/setup.mjs --check  diagnose only (no changes)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const log = (m = '') => console.log(m);
const ok = (m) => log(`   ✓ ${m}`);
const bad = (m) => log(`   ✗ ${m}`);

log('\n⛏️  Digsite setup' + (check ? ' (check only)' : ''));

// 1. Node version (needs 24+ for the built-in SQLite)
const major = Number(process.versions.node.split('.')[0]);
log(`\n1. Node.js`);
if (major >= 24) {
  ok(`Node ${process.versions.node}`);
} else {
  bad(`Node ${process.versions.node} — Digsite needs Node 24 or newer.`);
  log(`     Install it from https://nodejs.org (the current/LTS build, as long as it's 24+),`);
  log(`     then run setup again.`);
  process.exit(1);
}

// 2. .env
log(`\n2. Settings file (.env)`);
const envPath = path.join(root, '.env');
if (fs.existsSync(envPath)) {
  ok('.env already present');
} else if (check) {
  bad('.env missing — setup will create it from .env.example');
} else {
  fs.copyFileSync(path.join(root, '.env.example'), envPath);
  ok('created .env from .env.example');
}

// 3. Dependencies
log(`\n3. Dependencies`);
const haveModules = fs.existsSync(path.join(root, 'node_modules'));
if (check) {
  haveModules ? ok('node_modules present') : bad('node_modules missing — setup will run npm install');
} else {
  log('   installing (npm install)…');
  const r = spawnSync('npm', ['install'], { cwd: root, stdio: 'inherit', shell: true });
  if (r.status !== 0) { bad('npm install failed — see the output above.'); process.exit(1); }
  ok('dependencies installed');
}

// 4. Windows launcher shortcut
if (process.platform === 'win32') {
  log(`\n4. Desktop shortcut`);
  const launcher = path.join(root, 'Digsite.bat');
  if (check) {
    ok(`launcher: ${launcher}`);
  } else {
    try {
      const lnk = path.join(os.homedir(), 'Desktop', 'Digsite.lnk');
      const ps = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk}');$s.TargetPath='${launcher}';$s.WorkingDirectory='${root}';$s.Save()`;
      execFileSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' });
      ok('created a "Digsite" shortcut on your Desktop');
    } catch {
      log('   (couldn\'t create a desktop shortcut — just run Digsite.bat in this folder)');
    }
  }
}

log(`\n${check ? '✔ Check complete.' : '✅ Setup complete!'}`);
log(`\nTo run Digsite:`);
log(`   • Windows: double-click Digsite.bat (or the Desktop shortcut)`);
log(`   • Any OS:  npm run live`);
log(`\nThen:`);
log(`   • Backoffice (connect Twitch/Kick, pick a theme): http://localhost:7374`);
log(`   • OBS Browser Source (the overlay):                http://localhost:7373`);
log('');
