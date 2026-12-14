'use strict';

// The saves the title keeps, and the copies kept outside them.
//
// Pure Node: every path is injected, nothing here imports Electron, so `node --test` drives it
// directly on a sandbox tree.
//
// The live saves are larp's: <saves>/<xuid>/<config>/<container>~<hex16>/v<N>/, where v<N> holds
// the slot's files (`0`, `1`, …, `manifest`, blobs). A container's `0` starts with the magic
// `ASAV`, and the UTF-16LE string inside its header is the title the game shows.
//
// The store is the one `ZeeX/scripts/zx-save-safe.sh` writes: the same folder, the same
// `<store>/.lock` directory, the same manifest.txt layout. The two tools read each other's
// snapshots:
//
//   source: <the tree or container this snapshot was copied from>
//   created: <UTC stamp, YYYYMMDDTHHMMZ>
//   files: <count, manifest.txt excluded>
//   bytes: <total, manifest.txt excluded>
//   title: <optional display name for a launcher backup>
//   scope: container=<container directory name>        (older launcher snapshots only)
//   <sha256>  <relative path>                          (sorted, one per file)
//
// A manifest with no `scope:` line is a whole-tree snapshot (the shell tool's own and every backup
// this build makes). A `scope: container=…` snapshot was made by the previous build: it holds one
// container and is still restored by the launcher only, in the slot it came from; the shell tool
// refuses it because restoring it would wipe the rest of the tree.
//
// Every function that reads or writes the live tree refuses while the game runs (the title writes
// the autosave as it plays, so a copy would be torn), refuses a flattened tree (one with no slot
// directory: the loader reports that as no saved games), and refuses a store that is, contains or
// sits inside the saves root. Failures are returned, never thrown, and always in a plain sentence.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// A container directory: the game's id, a tilde, sixteen hex digits.
const CONTAINER = /^(.+)~([0-9a-fA-F]{16})$/;
const VERSION = /^v(\d+)$/;
// The autosave's container: the title rewrites it as it plays.
const AUTOSAVE_CONTAINER = 'SARC0015';
const MANIFEST = 'manifest.txt';
const LOCK_NAME = '.lock';
// A lock older than ten minutes was left behind by a process that died; it is broken, and the
// caller is told so in the line it reports.
const LOCK_STALE_MS = 10 * 60 * 1000;
// The ASAV header: one read covers the title, saved time, slot identity and completion. The
// title scan keeps its old 0x120 window so later binary fields never decode as title text.
const TITLE_HEADER = 0x120;
const HEADER_READ = 0x160;
const SAVED_AT_OFFSET = 0x020;
const SLOT_NAME_OFFSET = 0x128;
const SLOT_NAME_END = 0x150;
const COMPLETION_OFFSET = 0x158;
const SLOT_NUMBER_OFFSET = 0x15c;
const TITLE_MAX = 120;

const RUNNING_MESSAGE = 'The game is running and is writing its saves — close it first.';
const UNKNOWN_MESSAGE = 'The running-process check could not be made — refusing to touch the live saves.';
const FLAT_MESSAGE = 'The saves folder has no slot directory in it: it is a flattened tree, ' +
  'which the game reads as no saved games — nothing was copied or replaced.';

// A backup name is cosmetic metadata in the manifest: strip control characters (including
// newlines), collapse whitespace, trim, and cap at 120 characters. Never validate it against the
// live tree — it only labels the snapshot.
function cleanTitle(text) {
  if (typeof text !== 'string') return '';
  const collapsed = text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(collapsed).slice(0, TITLE_MAX).join('').trim();
}

function isPath(value) {
  return typeof value === 'string' && value.trim() !== '';
}

// A guard that cannot run is a closed gate, not an open one. `null` means the check itself
// failed and the running state is unknown.
function runningRefusal(running) {
  let state;
  try {
    state = running();
  } catch (error) {
    return UNKNOWN_MESSAGE;
  }
  if (state === null) return UNKNOWN_MESSAGE;
  return state ? RUNNING_MESSAGE : '';
}

function norm(value) {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// `child` is the same directory as `parent` or sits inside it.
function within(child, parent) {
  const inner = norm(child);
  const outer = norm(parent);
  if (inner === outer) return true;
  const tail = outer.endsWith(path.sep) ? outer : `${outer}${path.sep}`;
  return inner.startsWith(tail);
}

// The store must sit outside the live tree and the live tree outside the store: a snapshot inside
// the tree would hold a snapshot, and a restore would move or delete the store it reads from.
function guardRoots({ saves, store }) {
  if (!isPath(saves)) return 'No live saves folder is known.';
  if (!isPath(store)) return 'No save store is known.';
  if (within(store, saves)) {
    return `The store ${store} is the live saves folder or inside it — refusing to touch either.`;
  }
  if (within(saves, store)) {
    return `The live saves ${saves} are inside the store ${store} — refusing to touch either.`;
  }
  return '';
}

function utcStamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}Z`;
}

function utcStampSeconds(date = new Date()) {
  return `${utcStamp(date).slice(0, -1)}${String(date.getUTCSeconds()).padStart(2, '0')}Z`;
}

function byPath(a, b) {
  if (a.path < b.path) return -1;
  if (a.path > b.path) return 1;
  return 0;
}

function byName(a, b) {
  if (a.name < b.name) return -1;
  if (a.name > b.name) return 1;
  return 0;
}

function walkFiles(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) found.push(full);
    }
  };
  walk(root);
  return found;
}

// The manifest is the store's own metadata: it is never counted, hashed or copied into a live
// tree, exactly as the shell tool excludes it.
function snapshotFiles(dir) {
  return walkFiles(dir).filter((file) => path.basename(file) !== MANIFEST);
}

function totals(dir) {
  const files = snapshotFiles(dir);
  let bytes = 0;
  for (const file of files) {
    try {
      bytes += fs.statSync(file).size;
    } catch (error) {
      // a file that vanished is not counted; the count check reports it
    }
  }
  return { files: files.length, bytes };
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function relative(dir, file) {
  return path.relative(dir, file).split(path.sep).join('/');
}

// The manifest text, in exactly the shell tool's layout: four header lines, an optional title
// line, an optional scope line, then one `<sha256>  <relative path>` line per file, sorted, and a
// final newline.
function manifestText({ source, created, files, scope = '', title = '' }) {
  const lines = [
    `source: ${source}`,
    `created: ${created}`,
    `files: ${files.length}`,
    `bytes: ${files.reduce((sum, item) => sum + item.bytes, 0)}`,
  ];
  const name = cleanTitle(title);
  if (name) lines.push(`title: ${name}`);
  if (scope) lines.push(`scope: ${scope}`);
  for (const item of files) lines.push(`${item.hash}  ${item.path}`);
  return `${lines.join('\n')}\n`;
}

// Written last, into a snapshot directory that already holds its files: a half-written snapshot
// never appears in the store. Exported so a test can prove the tree layout is byte-identical to
// the shell tool's.
function writeManifest(dir, { source, created, scope = '', title = '' }) {
  const files = snapshotFiles(dir).map((file) => {
    let bytes = 0;
    try {
      bytes = fs.statSync(file).size;
    } catch (error) {
      bytes = 0;
    }
    return { path: relative(dir, file), bytes, hash: sha256(file) };
  }).sort(byPath);
  const text = manifestText({ source, created, files, scope, title });
  fs.writeFileSync(path.join(dir, MANIFEST), text, 'utf8');
  return text;
}

// Parses a snapshot's manifest. Never throws: a snapshot that is not finished, or whose manifest
// names a path outside itself, comes back as `{ ok: false, why }`.
function readManifest(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, MANIFEST), 'utf8');
  } catch (error) {
    return { ok: false, why: 'no manifest.txt — not a finished snapshot', info: null };
  }
  const info = {
    source: '',
    created: '',
    files: null,
    bytes: null,
    title: '',
    scope: 'tree',
    entries: [],
  };
  let bad = '';
  for (const line of text.split(/\r?\n/)) {
    if (line === '') continue;
    if (line.startsWith('source: ')) {
      info.source = line.slice(8);
      continue;
    }
    if (line.startsWith('created: ')) {
      info.created = line.slice(9);
      continue;
    }
    if (line.startsWith('files: ')) {
      info.files = Number(line.slice(7));
      continue;
    }
    if (line.startsWith('bytes: ')) {
      info.bytes = Number(line.slice(7));
      continue;
    }
    if (line.startsWith('title: ')) {
      info.title = line.slice(7).trim();
      continue;
    }
    if (line.startsWith('scope: ')) {
      const value = line.slice(7);
      if (!/^container=.+$/.test(value)) {
        bad = `manifest has a scope this tool does not understand: ${value}`;
        break;
      }
      info.scope = value;
      continue;
    }
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (!match) {
      bad = `manifest has a line this tool does not understand: ${line}`;
      break;
    }
    info.entries.push({ hash: match[1], path: match[2] });
  }
  if (bad) return { ok: false, why: bad, info };
  if (!info.source || !info.created || !Number.isFinite(info.files) || !Number.isFinite(info.bytes)) {
    return { ok: false, why: 'manifest.txt has no source/created/files/bytes header', info };
  }
  if (info.entries.length !== info.files) {
    return {
      ok: false,
      why: `manifest says ${info.files} files but lists ${info.entries.length} hashes`,
      info,
    };
  }
  // The manifest is plain text in the store: a hand-edited one could name anything on the box.
  // Only relative paths that stay inside the snapshot are ever read.
  for (const entry of info.entries) {
    if (path.isAbsolute(entry.path) || /^[A-Za-z]:[\\/]/.test(entry.path) ||
      entry.path.split('/').includes('..')) {
      return { ok: false, why: `manifest lists a path outside the snapshot: ${entry.path}`, info };
    }
  }
  return { ok: true, why: '', info };
}

// A snapshot is usable only when its manifest's counts, its file list and — for a restore —
// every hash check out. Restoring a corrupt snapshot is worse than restoring nothing.
function verifySnapshot(dir, { hashes = false } = {}) {
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch (error) {
    return { ok: false, why: `no snapshot at ${dir}`, info: null };
  }
  if (!stat.isDirectory()) return { ok: false, why: `${dir} is not a directory`, info: null };
  const manifest = readManifest(dir);
  if (!manifest.ok) return manifest;
  const info = manifest.info;
  const present = totals(dir);
  if (present.files !== info.files) {
    return {
      ok: false,
      why: `manifest says ${info.files} files, the snapshot holds ${present.files}`,
      info,
    };
  }
  if (present.bytes !== info.bytes) {
    return {
      ok: false,
      why: `manifest says ${info.bytes} bytes, the snapshot holds ${present.bytes}`,
      info,
    };
  }
  for (const entry of info.entries) {
    const file = path.join(dir, ...entry.path.split('/'));
    let fileStat;
    try {
      fileStat = fs.statSync(file);
    } catch (error) {
      return { ok: false, why: `listed file is missing: ${entry.path}`, info };
    }
    if (!fileStat.isFile()) return { ok: false, why: `listed path is not a file: ${entry.path}`, info };
    if (hashes && sha256(file) !== entry.hash) {
      return { ok: false, why: `hash differs: ${entry.path}`, info };
    }
  }
  return { ok: true, why: '', info };
}

// ---------------------------------------------------------------------------------------
// The live tree
// ---------------------------------------------------------------------------------------

// Container directories anywhere under the saves root: `<container>~<hex16>`.
function findContainers(saves) {
  const found = [];
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (CONTAINER.test(entry.name)) {
        found.push(full);
        continue;
      }
      if (depth < 4) walk(full, depth + 1);
    }
  };
  walk(saves, 0);
  return found;
}

// The newest v<N> directory in a container: the slot as it is now.
function currentVersion(containerDir) {
  let entries;
  try {
    entries = fs.readdirSync(containerDir, { withFileTypes: true });
  } catch (error) {
    return null;
  }
  let best = null;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = VERSION.exec(entry.name);
    if (!match) continue;
    const number = Number(match[1]);
    if (best && best.number >= number) continue;
    const dir = path.join(containerDir, entry.name);
    let modified = '';
    try {
      modified = new Date(fs.statSync(dir).mtimeMs).toISOString();
    } catch (error) {
      modified = '';
    }
    best = { number, dir, modified };
  }
  return best;
}

// The fields the panel reads from a container's `0`: the file starts with `ASAV`, the title is
// the printable UTF-16LE string in its first 0x120 bytes, and the saved time (0x020, u64 Unix
// seconds), slot name (0x128, ASCII), completion percentage (0x158, f32) and slot number (0x15c,
// u32) follow. Everything comes from one header read; a missing, short or non-ASAV file reports
// `''`/`null`, never a guess.
//
// A run of decoded bytes counts as a title only when every character is text (ASCII, Latin-1 and
// Latin Extended, common punctuation) and it holds a letter or digit: binary noise decodes to
// control characters and CJK code points, which is what this keeps out.
function printable(value) {
  return /^[\x20-\x7e\u00a0-\u024f\u2010-\u2027\u20ac]+$/.test(value) && /[A-Za-z0-9]/.test(value);
}

function emptyHeader() {
  return { title: '', completion: null, savedAt: null, slotName: '', slotNumber: null };
}

function readHeader(file) {
  let buffer;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const chunk = Buffer.alloc(HEADER_READ);
      const read = fs.readSync(fd, chunk, 0, HEADER_READ, 0);
      buffer = chunk.subarray(0, read);
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return emptyHeader();
  }
  if (buffer.length < 4 || buffer.subarray(0, 4).toString('latin1') !== 'ASAV') {
    return emptyHeader();
  }
  const titleBytes = buffer.subarray(0, Math.min(buffer.length, TITLE_HEADER));
  // The string's own byte alignment is not known, so both offsets are tried and the longest
  // printable run wins.
  let title = '';
  for (const offset of [0, 1]) {
    for (const part of titleBytes.subarray(offset).toString('utf16le').split('\u0000')) {
      const value = part.trim();
      if (value.length < 3 || value === 'ASAV') continue;
      if (!printable(value)) continue;
      if (value.length > title.length) title = value;
    }
  }
  let completion = null;
  if (buffer.length >= COMPLETION_OFFSET + 4) {
    const value = buffer.readFloatLE(COMPLETION_OFFSET);
    if (Number.isFinite(value)) completion = value;
  }
  let savedAt = null;
  if (buffer.length >= SAVED_AT_OFFSET + 8) {
    const value = buffer.readBigUInt64LE(SAVED_AT_OFFSET);
    if (value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER)) savedAt = Number(value);
  }
  let slotName = '';
  if (buffer.length > SLOT_NAME_OFFSET) {
    const raw = buffer.subarray(SLOT_NAME_OFFSET, Math.min(buffer.length, SLOT_NAME_END));
    const zero = raw.indexOf(0);
    const text = (zero >= 0 ? raw.subarray(0, zero) : raw).toString('latin1');
    if (/^[\x20-\x7e]+$/.test(text)) slotName = text;
  }
  let slotNumber = null;
  if (buffer.length >= SLOT_NUMBER_OFFSET + 4) {
    slotNumber = buffer.readUInt32LE(SLOT_NUMBER_OFFSET);
  }
  return { title, completion, savedAt, slotName, slotNumber };
}

function readTitle(file) {
  return readHeader(file).title;
}

// A settings or player-profile container is named as such by the title; anything else is a
// manual save (SARC0015 is the autosave).
function containerKind(name) {
  const base = String(name).split('~')[0].toUpperCase();
  if (base === AUTOSAVE_CONTAINER) return 'autosave';
  if (base.includes('SETTING')) return 'settings';
  if (base.includes('PLAYER')) return 'player';
  return 'manual';
}

// A tree with no slot directory is flattened: the loader reports it as no saved games, so nothing
// is copied from it or restored over it.
function flattened(saves) {
  let entries;
  try {
    entries = fs.readdirSync(saves, { withFileTypes: true });
  } catch (error) {
    return false; // no tree at all is not a flattened one
  }
  return !entries.some((entry) => entry.isDirectory() && /^[0-9]/.test(entry.name));
}

function describeContainer(dir, version) {
  const name = path.basename(dir);
  const { files, bytes } = totals(version.dir);
  const header = readHeader(path.join(version.dir, '0'));
  return {
    dir,
    name,
    kind: containerKind(name),
    slotName: header.slotName || String(name).split('~')[0],
    slotNumber: header.slotNumber,
    version: version.number,
    title: header.title,
    completion: header.completion,
    savedAt: header.savedAt,
    files,
    bytes,
    modified: version.modified,
  };
}

// The containers the game is writing now: one row each, newest version only.
function liveSaves({ saves, running = () => false } = {}) {
  if (!isPath(saves)) return { ok: false, message: 'No live saves folder is known.', containers: [] };
  const stopped = runningRefusal(running);
  if (stopped) return { ok: false, message: stopped, containers: [] };
  if (flattened(saves)) return { ok: false, message: FLAT_MESSAGE, containers: [] };
  const containers = [];
  for (const dir of findContainers(saves)) {
    const version = currentVersion(dir);
    if (!version) continue;
    containers.push(describeContainer(dir, version));
  }
  containers.sort(byName);
  const message = containers.length === 0
    ? 'There are no saves in the live tree yet.'
    : `${containers.length} ${containers.length === 1 ? 'save is' : 'saves are'} in the live tree.`;
  return { ok: true, message, containers };
}

// ---------------------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------------------

function uniqueName(store, base) {
  let candidate = base;
  let suffix = 2;
  while (fs.existsSync(path.join(store, candidate))) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

function uniquePath(parent, base) {
  let candidate = path.join(parent, base);
  let suffix = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(parent, `${base}-${suffix}`);
    suffix += 1;
  }
  return candidate;
}

// One writer at a time, across both tools: `mkdir` succeeds or the lock is held. Node cannot
// flock, so the lock is a directory with a `pid` file inside; the shell tool uses the same path
// and the same rule.
function lockStore(store) {
  try {
    fs.mkdirSync(store, { recursive: true });
  } catch (error) {
    return { ok: false, message: `Could not make the store at ${store} (${error.message}).` };
  }
  const lock = path.join(store, LOCK_NAME);
  const take = () => {
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, 'pid'), `${process.pid}\n`, 'utf8');
  };
  try {
    take();
    return { ok: true, lock, stale: false, message: '' };
  } catch (error) {
    if (error.code !== 'EEXIST') {
      return { ok: false, message: `Could not take the store lock at ${lock} (${error.message}).` };
    }
  }
  let age = 0;
  let holder = '';
  try {
    age = Date.now() - fs.statSync(lock).mtimeMs;
    holder = fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim();
  } catch (error) {
    age = 0;
  }
  if (age > LOCK_STALE_MS) {
    try {
      fs.rmSync(lock, { recursive: true, force: true });
    } catch (error) {
      // the mkdir below reports a lock that could not be broken
    }
    try {
      take();
    } catch (error) {
      return { ok: false, message: `Could not break the stale lock at ${lock} (${error.message}).` };
    }
    const minutes = Math.max(1, Math.round(age / 60000));
    return {
      ok: true,
      lock,
      stale: true,
      message: `The lock at ${lock} was stale (${minutes} minutes old) and was broken.`,
    };
  }
  return {
    ok: false,
    message: `Another backup or restore is running${holder ? ` (pid ${holder})` : ''} — ` +
      `${lock} is held.`,
  };
}

function releaseLock(lock) {
  if (!lock) return;
  try {
    fs.rmSync(lock, { recursive: true, force: true });
  } catch (error) {
    // a lock left behind is stale in ten minutes and is broken then
  }
}

// Copy `source` into a temporary sibling of the store, write the manifest there, then move it
// into place: a half-written snapshot never appears, and no copy lands in a finished one.
function writeSnapshot({ store, source, scope = '', base = '', title = '' }) {
  const stamp = utcStamp();
  const temporary = path.join(store, `.incoming-${process.pid}-${crypto.randomBytes(3).toString('hex')}`);
  fs.rmSync(temporary, { recursive: true, force: true });
  fs.mkdirSync(temporary, { recursive: true });
  try {
    fs.cpSync(source, temporary, {
      recursive: true,
      force: true,
      filter: (from) => path.basename(from) !== MANIFEST,
    });
    writeManifest(temporary, { source, created: stamp, scope, title });
    const name = uniqueName(store, base || stamp);
    fs.renameSync(temporary, path.join(store, name));
    return { name, stamp };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

// The snapshots in the store, oldest name first. A directory without a manifest is listed as
// invalid with its reason — never hidden: a broken snapshot the player can see is better than one
// that silently is not there.
function backups({ store, running = () => false } = {}) {
  if (!isPath(store)) return { ok: false, message: 'No save store is known.', snapshots: [] };
  const stopped = runningRefusal(running);
  if (stopped) return { ok: false, message: stopped, snapshots: [] };
  let entries;
  try {
    entries = fs.readdirSync(store, { withFileTypes: true });
  } catch (error) {
    entries = [];
  }
  const snapshots = [];
  for (const entry of entries) {
    // Only timestamp-named directories are snapshots: kept restore-old-* trees are not.
    if (!entry.isDirectory() || !/^[0-9]/.test(entry.name)) continue;
    const dir = path.join(store, entry.name);
    const check = verifySnapshot(dir, { hashes: false });
    const present = totals(dir);
    let created = check.info && check.info.created ? check.info.created : '';
    if (!created) {
      try {
        created = new Date(fs.statSync(dir).mtimeMs).toISOString();
      } catch (error) {
        created = '';
      }
    }
    snapshots.push({
      name: entry.name,
      created,
      files: check.info && Number.isFinite(check.info.files) ? check.info.files : present.files,
      bytes: check.info && Number.isFinite(check.info.bytes) ? check.info.bytes : present.bytes,
      title: check.info && check.info.title ? check.info.title : '',
      scope: check.info ? check.info.scope : 'tree',
      legacy: !!(check.info && check.info.scope !== 'tree'),
      valid: check.ok,
      why: check.why,
    });
  }
  snapshots.sort(byName);
  const message = snapshots.length === 0
    ? 'Nothing has been backed up yet.'
    : `${snapshots.length} ${snapshots.length === 1 ? 'snapshot is' : 'snapshots are'} in the store.`;
  return { ok: true, message, snapshots };
}

// The container directory a name or a listed path refers to, or '' when it is not in the live
// tree any more.
function resolveContainer(saves, value) {
  if (!isPath(value)) return '';
  const named = path.basename(String(value).trim().replace(/[\\/]+$/, ''));
  if (!CONTAINER.test(named)) return '';
  return findContainers(saves).find((dir) => path.basename(dir) === named) || '';
}

// ---------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------

// The whole live tree, out of the saves folder and into the store. The title is cosmetic
// metadata only: it names the snapshot in the manifest and is never checked against the tree.
function backup({ saves, store, title = '', running = () => false } = {}) {
  const roots = guardRoots({ saves, store });
  if (roots) return { ok: false, message: roots, name: '' };
  const stopped = runningRefusal(running);
  if (stopped) return { ok: false, message: stopped, name: '' };
  if (flattened(saves)) return { ok: false, message: FLAT_MESSAGE, name: '' };
  const lock = lockStore(store);
  if (!lock.ok) return { ok: false, message: lock.message, name: '' };
  try {
    const made = writeSnapshot({
      store,
      source: saves,
      title: cleanTitle(title),
    });
    const counted = totals(path.join(store, made.name));
    const line = `Backed up the whole saves tree as ${made.name} ` +
      `(${counted.files} files, ${counted.bytes} bytes).`;
    return { ok: true, message: `${lock.message}${line}`, name: made.name };
  } catch (error) {
    return { ok: false, message: `Could not back up the saves tree (${error.message}).`, name: '' };
  } finally {
    releaseLock(lock.lock);
  }
}

function describeScope(scope) {
  if (!scope || scope === 'tree') return 'whole-tree';
  return `one-container (${scope.slice('container='.length)})`;
}

// Puts a snapshot back where it came from. A container snapshot replaces that container's
// directory; a whole-tree snapshot replaces the saves root. Either way the live copy is
// snapshotted first, the new tree is built in a dot-named sibling and swapped in by rename, and
// the tree it replaced is kept.
function restore({ saves, store, name, scope = '', running = () => false } = {}) {
  const roots = guardRoots({ saves, store });
  if (roots) return { ok: false, message: roots };
  const stopped = runningRefusal(running);
  if (stopped) return { ok: false, message: stopped };
  if (!isPath(name)) return { ok: false, message: 'No snapshot was named.' };
  const snapshot = path.join(store, path.basename(String(name)));
  const lock = lockStore(store);
  if (!lock.ok) return { ok: false, message: lock.message };
  let stage = '';
  try {
    // Every hash, under the lock: nothing in the store can change while it is checked.
    const check = verifySnapshot(snapshot, { hashes: true });
    if (!check.ok) {
      return {
        ok: false,
        message: `${path.basename(snapshot)} is not a usable snapshot (${check.why}) — nothing was restored.`,
      };
    }
    const info = check.info;
    if (scope && scope !== info.scope) {
      return {
        ok: false,
        message: `That snapshot is a ${describeScope(info.scope)} snapshot; it cannot be restored ` +
          `as a ${describeScope(scope)} one.`,
      };
    }
    if (fs.existsSync(saves) && flattened(saves)) return { ok: false, message: FLAT_MESSAGE };

    let target;
    if (info.scope === 'tree') {
      target = saves;
    } else {
      const container = info.scope.slice('container='.length);
      target = resolveContainer(saves, container);
      if (!target) {
        return {
          ok: false,
          message: `The container ${container} is not in the live tree, and a snapshot is only ` +
            'put back in the slot it came from — nothing was restored.',
        };
      }
    }

    let preRestore = '';
    if (fs.existsSync(target)) {
      const made = writeSnapshot({
        store,
        source: target,
        scope: info.scope === 'tree' ? '' : info.scope,
        base: `${path.basename(snapshot)}-prerestore`,
      });
      preRestore = made.name;
    }

    const parent = path.dirname(target);
    const base = path.basename(target);
    stage = path.join(parent, `.${base}.incoming-${process.pid}`);
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(parent, { recursive: true });
    // The stage is a dot-named sibling of the target, so the swap is always a rename on one
    // filesystem and the store may live on another one.
    fs.cpSync(snapshot, stage, {
      recursive: true,
      force: true,
      filter: (from) => path.basename(from) !== MANIFEST,
    });

    let kept = '';
    let outside = '';
    if (fs.existsSync(target)) {
      const stamp = utcStampSeconds();
      let sameDevice = false;
      try {
        sameDevice = fs.statSync(target).dev === fs.statSync(store).dev;
      } catch (error) {
        sameDevice = false;
      }
      if (sameDevice) {
        // Only this tool and the shell script write the store, so no consumer sweeps this away.
        kept = uniquePath(store, `restore-old-${stamp}`);
      } else {
        // A dot-named sibling: no "saves" in the name, so profile discovery and the slot filter
        // match neither it nor anything that walks the data folder.
        kept = uniquePath(parent, `.restore-old-${stamp}`);
        outside = ' (outside the store because the store is on another filesystem)';
      }
      try {
        fs.renameSync(target, kept);
      } catch (error) {
        fs.rmSync(stage, { recursive: true, force: true });
        stage = '';
        return {
          ok: false,
          message: `Could not move ${target} aside — nothing was written, the live saves are untouched.`,
        };
      }
    }
    try {
      fs.renameSync(stage, target);
      stage = '';
    } catch (error) {
      fs.rmSync(stage, { recursive: true, force: true });
      stage = '';
      if (kept) {
        try {
          fs.renameSync(kept, target);
          return {
            ok: false,
            message: `Could not move the restored save into ${target} — the old live tree was put back.`,
          };
        } catch (ignored) {
          return {
            ok: false,
            message: `Could not move the restored save into ${target}, and could not put the old ` +
              `tree back — it is at ${kept}.`,
          };
        }
      }
      return { ok: false, message: `Could not move the restored save into ${target} — nothing was written.` };
    }

    let line = `Restored ${path.basename(snapshot)} into ${target}.`;
    if (preRestore) line += ` The save that was there first was backed up as ${preRestore}.`;
    if (kept) line += ` The tree it replaced is kept at ${kept}${outside} — delete it when the restore is good.`;
    return { ok: true, message: `${lock.message}${line}` };
  } catch (error) {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    return { ok: false, message: `Could not restore ${path.basename(String(name))} (${error.message}).` };
  } finally {
    releaseLock(lock.lock);
  }
}

module.exports = {
  AUTOSAVE_CONTAINER,
  backup,
  backups,
  cleanTitle,
  containerKind,
  liveSaves,
  manifestText,
  readHeader,
  readManifest,
  readTitle,
  restore,
  verifySnapshot,
  writeManifest,
};
