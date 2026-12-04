'use strict';

// Pure settings logic: no Electron, no process state, unit-testable with `node --test`.
// The game writes the same file from its in-game F1 menu, so this module follows the same
// rules: KEY=VALUE lines, last one wins, and a save writes every shown row whose value the
// file does not already hold (a row with no line at all counts as not held).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const KEY_PATTERN = /^VICTORY_[A-Z0-9_]+$/;

// The key whose "off" state drags the held-frame limit with it.
const K_WAIT = 'VICTORY_PIPELINE_WAIT_ALL';
const K_HELD = 'VICTORY_HELD_FRAME_MS';

const KEEP_PREFIX = '\u0001';

const NEW_FILE_HEADER =
  '# Saved by ZeeX - VI Launcher. The in-game F1 menu writes this file too (an empty value: unset).';

function isVictoryKey(key) {
  return typeof key === 'string' && KEY_PATTERN.test(key);
}

function sha256(text) {
  return crypto.createHash('sha256').update(text == null ? '' : String(text), 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------------------
// victory-settings.txt, line preserving: every non-managed line (a comment, a blank, some
// other tool's key) is kept exactly as it was read.
// ---------------------------------------------------------------------------------------
class SettingsDocument {
  constructor(rawText, existed) {
    this.rawText = rawText || '';
    this.existed = !!existed;
    this.lines = [];
    const text = this.rawText.replace(/\r\n/g, '\n');
    if (text.length > 0) {
      const parts = text.split('\n');
      if (parts.length && parts[parts.length - 1] === '') parts.pop();
      for (const raw of parts) {
        this.lines.push(SettingsDocument.parseLine(raw));
      }
    }
  }

  static parseLine(raw) {
    const equals = raw.indexOf('=');
    if (equals <= 0) return { raw, key: null, value: null };
    const key = raw.slice(0, equals).trim();
    const value = raw.slice(equals + 1).trim();
    if (!isVictoryKey(key)) return { raw, key: null, value: null };
    return { raw, key, value };
  }

  static read(file) {
    try {
      return new SettingsDocument(fs.readFileSync(file, 'utf8'), true);
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
        return new SettingsDocument('', false);
      }
      throw error;
    }
  }

  static empty() {
    return new SettingsDocument('', false);
  }

  clone() {
    const copy = new SettingsDocument('', this.existed);
    copy.rawText = this.rawText;
    copy.lines = this.lines.map((line) => ({ ...line }));
    return copy;
  }

  get(key) {
    for (let i = this.lines.length - 1; i >= 0; i -= 1) {
      if (this.lines[i].key === key) return this.lines[i].value;
    }
    return null;
  }

  set(key, value) {
    const raw = `${key}=${value}`;
    for (let i = this.lines.length - 1; i >= 0; i -= 1) {
      if (this.lines[i].key === key) {
        this.lines[i] = { raw, key, value: String(value) };
        return;
      }
    }
    this.lines.push({ raw, key, value: String(value) });
  }

  remove(key) {
    for (let i = this.lines.length - 1; i >= 0; i -= 1) {
      if (this.lines[i].key === key) this.lines.splice(i, 1);
    }
  }

  values() {
    const all = {};
    for (const line of this.lines) {
      if (line.key) all[line.key] = line.value;
    }
    return all;
  }

  toText() {
    const lines = this.lines.map((line) => line.raw);
    if (!this.existed && lines.length > 0 && !lines[0].startsWith('#')) {
      lines.unshift(NEW_FILE_HEADER);
    }
    if (lines.length === 0) return '';
    return `${lines.join('\r\n')}\r\n`;
  }
}

// ---------------------------------------------------------------------------------------
// Rows: the file's token for what a row shows, and the value a save writes for it.
// ---------------------------------------------------------------------------------------
function tokenFor(kind, emptyIs, raw) {
  const text = raw == null ? '' : String(raw);
  if (kind === 'streams') {
    if (text.length === 0) return 'gamepad';
    if (/input_icons_kbm\.kbdonly\.gfx$/i.test(text)) return 'keyboard';
    if (/input_icons_kbm\.gfx$/i.test(text)) return 'both';
    return text;
  }
  if (kind === 'dump') {
    if (text.length === 0) return 'off';
    if (/shaders-dump$/i.test(text.replace(/[\\/]+$/, ''))) return 'on';
    return text;
  }
  if (text.length === 0 && emptyIs != null) return emptyIs;
  return text;
}

function streamsAtlasFor(token) {
  if (token === 'both') return 'input_icons_kbm.gfx';
  if (token === 'keyboard') return 'input_icons_kbm.kbdonly.gfx';
  return null;
}

// The value a save writes for a token; null means the line is left out entirely.
function writtenValue(kind, token, gameDir, victoryHome) {
  if (kind === 'streams') {
    const atlas = streamsAtlasFor(token);
    if (atlas != null) return `data.rpf@293433344=${path.join(victoryHome || '', atlas)}`;
    if (token === 'gamepad') return null;
    return token;
  }
  if (kind === 'dump') {
    if (token === 'off') return null;
    if (token === 'on') return gameDir ? path.join(gameDir, 'shaders-dump') : 'shaders-dump';
    return token;
  }
  if (token == null || token.length === 0) return null;
  return token;
}

function findChoice(row, token) {
  return row.choices.find((choice) => choice.value === token) || null;
}

function keepToken(value) {
  return KEEP_PREFIX + (value == null ? '' : value);
}

function isKeep(token) {
  return typeof token === 'string' && token.startsWith(KEEP_PREFIX);
}

function keepValue(token) {
  return isKeep(token) ? token.slice(KEEP_PREFIX.length) : token;
}

// The choice whose `set` matches every value the file holds for the row's keys.
function linkedToken(row, values) {
  for (const choice of row.choices) {
    const keys = Object.keys(choice.set || {});
    if (keys.length === 0) continue;
    if (keys.every((key) => values[key] === choice.set[key])) return choice.value;
  }
  return null;
}

// What the file holds for these keys (absent: empty), the way a linked row compares them.
function fileValues(doc, keys) {
  const values = {};
  for (const key of keys) {
    const raw = doc.get(key);
    values[key] = raw == null ? '' : tokenFor(null, null, raw);
  }
  return values;
}

// What the file holds for a row, as the row's own token; null when it holds no line at all.
// A linked row compares every key its choices write, so a combination no choice names comes
// back as the "keep what F1 saved" token instead of a choice.
function rowToken(doc, row) {
  const raw = doc.get(row.key);
  if (row.setKeys && row.setKeys.length > 0) {
    if (row.setKeys.every((key) => doc.get(key) == null)) return null;
    const matched = linkedToken(row, fileValues(doc, row.setKeys));
    if (matched != null) return matched;
    return keepToken(raw == null ? '' : tokenFor(row.kind, row.emptyIs, raw));
  }
  if (raw == null) return null;
  return tokenFor(row.kind, row.emptyIs, raw);
}

// The rows as the window opens them: the file's token, or the row's own default when it has
// no line (a row's default is what its absent line means to the game as well).
function loadValues(doc, rows) {
  const values = {};
  for (const row of rows) {
    const token = rowToken(doc, row);
    values[row.key] = token != null ? token : row.default;
  }
  return values;
}

// The file's token per row, null where it holds no line: a save compares the shown value
// against this, so the first save writes every visible row that has a concrete value.
function loadBaseline(doc, rows) {
  const baseline = {};
  for (const row of rows) baseline[row.key] = rowToken(doc, row);
  return baseline;
}

// A row with a `when` is shown only while its condition holds for the current values.
// Hidden rows are never written: their condition names what does not exist right now.
function isRowVisible(row, values) {
  const when = row && row.when;
  if (!when || !when.key) return true;
  const current = values ? values[when.key] : null;
  if (Array.isArray(when.in)) return when.in.includes(current);
  if (when.equals != null) return when.equals === current;
  return true;
}

// ---------------------------------------------------------------------------------------
// Compose: the file as a save would write it, or null when no row changed.
// ---------------------------------------------------------------------------------------
function compose({ doc, rows, values, baseline, gameDir, victoryHome, heldOwned, heldHash }) {
  const out = doc.clone();
  // The claim only holds while the file is still the text that write produced.
  let ownsHeld = !!heldOwned && !!heldHash && heldHash === sha256(doc.rawText);
  let changed = false;

  for (const row of rows) {
    if (!isRowVisible(row, values)) continue; // not on screen: its line is left alone
    if (values[row.key] === baseline[row.key]) continue; // already in the file: leave it
    if (row.setKeys && row.setKeys.length > 0) {
      const chosen = findChoice(row, values[row.key]);
      // The "keep what F1 saved" token names no choice, so it writes nothing at all.
      if (!chosen || Object.keys(chosen.set || {}).length === 0) continue;
      for (const [key, token] of Object.entries(chosen.set)) {
        const written = writtenValue(key === row.key ? row.kind : null, token, gameDir, victoryHome);
        const now = out.get(key);
        if (written === null ? !now : written === now) continue;
        changed = true;
        if (written === null) out.remove(key);
        else out.set(key, written);
      }
      continue;
    }
    const written = writtenValue(row.kind, values[row.key], gameDir, victoryHome);
    if (written === null ? !out.get(row.key) : written === out.get(row.key)) continue;
    changed = true;
    if (written === null) out.remove(row.key);
    else out.set(row.key, written);
  }

  // Waits off: a held frame has nothing bounding it, so 20000 is written and claimed.
  // Waits on: the line is removed again only when this launcher still owns the file text.
  // The file has to have held waits off for either to be a transition the user made; an
  // absent line (the new baseline is null) is not a switch away from anything.
  if (values[K_WAIT] !== undefined && values[K_WAIT] !== baseline[K_WAIT]) {
    if (values[K_WAIT] === '0') {
      if (out.get(K_HELD) !== '20000') {
        out.set(K_HELD, '20000');
        changed = true;
        ownsHeld = true;
      }
    } else if (baseline[K_WAIT] === '0') {
      if (ownsHeld && out.get(K_HELD) === '20000') {
        out.remove(K_HELD);
        changed = true;
      }
      ownsHeld = false;
    }
  }

  const heldOwnedAfter = ownsHeld && out.get(K_HELD) === '20000';
  if (!changed) return null;
  return { text: out.toText(), heldOwnedAfter };
}

// UTF-8 no BOM, CRLF, atomic: write beside the target, then move it into place.
function writeFileAtomic(file, text) {
  const folder = path.dirname(file);
  fs.mkdirSync(folder, { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, text, { encoding: 'utf8' });
  try {
    fs.renameSync(temporary, file);
  } catch (error) {
    if (error && (error.code === 'EEXIST' || error.code === 'EPERM' || error.code === 'EACCES')) {
      try {
        fs.unlinkSync(file);
      } catch (ignored) {
        // the rename below will report the real reason
      }
      fs.renameSync(temporary, file);
      return;
    }
    try {
      fs.unlinkSync(temporary);
    } catch (ignored) {
      // nothing to clean up
    }
    throw error;
  }
}

module.exports = {
  KEEP_PREFIX,
  K_HELD,
  K_WAIT,
  NEW_FILE_HEADER,
  SettingsDocument,
  compose,
  fileValues,
  findChoice,
  isKeep,
  isRowVisible,
  isVictoryKey,
  keepToken,
  keepValue,
  linkedToken,
  loadBaseline,
  loadValues,
  rowToken,
  sha256,
  streamsAtlasFor,
  tokenFor,
  writeFileAtomic,
  writtenValue,
};
