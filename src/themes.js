import fs from 'node:fs';
import path from 'node:path';

const ID_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/;

export function themePath(dir, id) {
  return path.join(dir, `${id}.json`);
}

/** List theme packs in a directory (files starting with "_" are ignored). */
export function listThemes(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('_')); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      const id = t.id || path.basename(f, '.json');
      out.push({ id, displayName: t.displayName || id, command: t.command || '', unit: t.unit || 'm' });
    } catch { /* skip malformed */ }
  }
  return out.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export function loadTheme(dir, id) {
  return JSON.parse(fs.readFileSync(themePath(dir, id), 'utf8'));
}

/** Active-theme pointer (a small file, since it's read before the DB opens). */
export function getActive(settingsPath, fallback = 'dig') {
  try { return JSON.parse(fs.readFileSync(settingsPath, 'utf8')).id || fallback; } catch { return fallback; }
}
export function setActive(settingsPath, id) {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify({ id }, null, 2) + '\n');
}

function writeAtomic(p, obj) {
  const data = JSON.stringify(obj, null, 2) + '\n';
  try { if (fs.existsSync(p)) fs.copyFileSync(p, p + '.bak'); } catch { /* best-effort backup */ }
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, p);
}

/** Save editor fields into a theme (by id), preserving untouched fields. */
export function saveTheme(dir, id, fields, globalPath) {
  const errors = validateTheme(fields);
  if (errors.length) return { ok: false, errors };

  const p = themePath(dir, id);
  if (!fs.existsSync(p)) return { ok: false, errors: [`theme "${id}" not found`] };
  const theme = JSON.parse(fs.readFileSync(p, 'utf8'));

  for (const k of ['displayName', 'command', 'unit']) {
    if (typeof fields[k] === 'string' && fields[k].trim()) theme[k] = fields[k].trim();
  }
  if (fields.cooldownSeconds != null && Number.isFinite(Number(fields.cooldownSeconds))) {
    theme.cooldownSeconds = Number(fields.cooldownSeconds);
  }
  if (fields.flavor && typeof fields.flavor === 'object') theme.flavor = { ...theme.flavor, ...fields.flavor };
  if (fields.rarities) theme.rarities = fields.rarities;
  if (fields.depths) theme.depths = fields.depths;
  writeAtomic(p, theme);

  if (fields.global && globalPath) {
    let existing = { items: [] };
    try { existing = JSON.parse(fs.readFileSync(globalPath, 'utf8')); } catch {}
    writeAtomic(globalPath, { ...existing, items: fields.global.items });
  }
  return { ok: true };
}

/** Create a new theme by cloning an existing one. */
export function createTheme(dir, id, { from, displayName } = {}) {
  if (!ID_RE.test(id)) return { ok: false, error: 'id must be 2–32 chars: lowercase letters, numbers, - or _' };
  if (!from) return { ok: false, error: 'a source theme to clone is required' };
  const dest = themePath(dir, id);
  if (fs.existsSync(dest)) return { ok: false, error: `theme "${id}" already exists` };
  let base;
  try { base = JSON.parse(fs.readFileSync(themePath(dir, from), 'utf8')); } catch { return { ok: false, error: `source theme "${from}" not found` }; }
  base.id = id;
  base.displayName = displayName?.trim() || id;
  writeAtomic(dest, base);
  return { ok: true, id };
}

export function deleteTheme(dir, id) {
  const p = themePath(dir, id);
  if (!fs.existsSync(p)) return { ok: false, error: 'theme not found' };
  fs.rmSync(p, { force: true });
  try { fs.rmSync(p + '.bak', { force: true }); } catch {}
  return { ok: true };
}

/** Returns an array of human-readable error strings; empty = valid. */
export function validateTheme({ rarities, depths, global, command }) {
  const errors = [];
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  const rarityIds = new Set((rarities || []).map((r) => r.id));

  if (command != null && (typeof command !== 'string' || !command.trim())) errors.push('command must be a non-empty string (e.g. "!dig")');

  for (const r of rarities || []) {
    if (!r.id || !r.label) errors.push('a rarity is missing id/label');
    if (!num(r.weight) || r.weight < 0) errors.push(`rarity "${r.id}" weight must be a number ≥ 0`);
  }

  const checkItems = (items, where) => {
    for (const it of items || []) {
      if (!it.name) errors.push(`${where}: an item is missing a name`);
      if (!rarityIds.has(it.rarity)) errors.push(`${where}: item "${it.name || '?'}" has unknown rarity "${it.rarity}"`);
      if (!num(it.value) || it.value < 0) errors.push(`${where}: item "${it.name || '?'}" value must be a number ≥ 0`);
    }
  };
  for (const t of depths || []) {
    if (!t.id || !t.name) errors.push('a tier is missing id/name');
    for (const f of ['minDepth', 'minLevel', 'hazard']) if (!num(t[f])) errors.push(`tier "${t.id}" ${f} must be a number`);
    checkItems(t.items, `tier "${t.id}"`);
  }
  if (global) checkItems(global.items, 'global pool');

  return errors;
}
