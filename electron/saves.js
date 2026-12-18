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
// A save container (manual or autosave): the same rule the Active saves list uses. Player and
// settings containers share the layout but are not saves.
const SAVE_CONTAINER = /^SARC\d{4}~[0-9a-fA-F]{16}$/;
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

// Whether the pid named by a lock still exists. `null` means the pid file is missing or not a
// usable pid; only provably gone is `false`, so a check that cannot be made keeps the lock.
function lockHolderAlive(holder) {
  if (!/^[0-9]+$/.test(holder)) return null;
  const pid = Number(holder);
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    return true;
  }
}

// Remove the lock without following a symlink: only a real directory is removed recursively.
function removeLockPath(lock) {
  let info;
  try {
    info = fs.lstatSync(lock);
  } catch (error) {
    return;
  }
  if (info.isSymbolicLink() || !info.isDirectory()) fs.unlinkSync(lock);
  else fs.rmSync(lock, { recursive: true, force: true });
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
  // The age is read on its own: a missing or unreadable pid file must never make an old lock
  // look fresh. Only a lock that does not exist at all counts as fresh here.
  let age = 0;
  let legacy = false;
  try {
    const info = fs.lstatSync(lock);
    age = Date.now() - info.mtimeMs;
    legacy = !info.isDirectory();
  } catch (error) {
    age = 0;
  }
  // A file, symlink, or anything that is not a real directory at .lock is the old flock-based
  // tool's lock. It cannot belong to a live writer of the mkdir scheme, so break it at once.
  if (legacy) {
    try {
      removeLockPath(lock);
    } catch (error) {
      // the mkdir below reports a lock that could not be broken
    }
    try {
      take();
    } catch (error) {
      return { ok: false, message: `Could not break the legacy lock at ${lock} (${error.message}).` };
    }
    return {
      ok: true,
      lock,
      stale: true,
      message: `The lock at ${lock} was a legacy file lock and was broken.`,
    };
  }
  let holder = '';
  try {
    holder = fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim();
  } catch (error) {
    holder = '';
  }
  const alive = lockHolderAlive(holder);
  if (age > LOCK_STALE_MS && alive !== true) {
    try {
      removeLockPath(lock);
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
// into place: a half-written snapshot never appears, and no copy lands in a finished one. With
// `replace`, the new tree takes over that existing snapshot's directory name and keeps its
// `created:` stamp: the old snapshot is moved aside first and put back if the swap cannot be made.
function writeSnapshot({ store, source, scope = '', base = '', title = '', replace = '' }) {
  const stamp = utcStamp();
  const token = `${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  const temporary = path.join(store, `.incoming-${token}`);
  fs.rmSync(temporary, { recursive: true, force: true });
  fs.mkdirSync(temporary, { recursive: true });
  try {
    fs.cpSync(source, temporary, {
      recursive: true,
      force: true,
      filter: (from) => path.basename(from) !== MANIFEST,
    });
    let created = stamp;
    if (replace) {
      const existing = readManifest(path.join(store, replace));
      if (existing.info && existing.info.created) created = existing.info.created;
    }
    writeManifest(temporary, { source, created, scope, title });
    if (replace) {
      const target = path.join(store, replace);
      const aside = path.join(store, `.replaced-${token}`);
      fs.renameSync(target, aside);
      try {
        fs.renameSync(temporary, target);
      } catch (error) {
        try {
          fs.renameSync(aside, target);
        } catch (ignored) {
          throw new Error(
            `${error.message} — the previous backup is kept at ${path.resolve(aside)}`
          );
        }
        throw error;
      }
      fs.rmSync(aside, { recursive: true, force: true });
      return { name: replace, stamp };
    }
    const name = uniqueName(store, base || stamp);
    fs.renameSync(temporary, path.join(store, name));
    return { name, stamp };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

// The save containers inside one snapshot, at any depth. Player and settings containers and
// anything else that is not a `SARC####~<hex16>` directory are ignored.
function snapshotSaveContainers(root) {
  const found = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (SAVE_CONTAINER.test(entry.name)) {
        found.push(full);
        continue;
      }
      walk(full);
    }
  };
  walk(root);
  return found;
}

// What one snapshot holds, read from its own files: the number of save containers and the
// highest valid completion among their newest version's `0` header. A legacy per-container
// snapshot has its version directories at the snapshot root; its manifest names the container.
// Never throws and never guesses: a missing/short/unreadable file leaves that completion out.
function snapshotSummary(dir, scope) {
  let containers;
  if (scope && scope.startsWith('container=')) {
    const name = scope.slice('container='.length);
    containers = SAVE_CONTAINER.test(name) ? [dir] : [];
  } else {
    containers = snapshotSaveContainers(dir);
  }
  let maxCompletion = null;
  for (const containerDir of containers) {
    const version = currentVersion(containerDir);
    if (!version) continue;
    const header = readHeader(path.join(version.dir, '0'));
    const value = header.completion;
    if (!Number.isFinite(value) || value < 0 || value > 100) continue;
    if (maxCompletion === null || value > maxCompletion) maxCompletion = value;
  }
  return { saves: containers.length, maxCompletion };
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
    const scope = check.info ? check.info.scope : 'tree';
    const summary = snapshotSummary(dir, scope);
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
      scope,
      saves: summary.saves,
      maxCompletion: summary.maxCompletion,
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

// A backup title is compared without case; an empty title never collides. Only timestamp-named
// snapshot directories count, the same rule `backups()` lists by.
function titleKey(text) {
  const clean = cleanTitle(text);
  return clean ? clean.toLowerCase() : '';
}

function findTitleSnapshot(store, title, except = '') {
  const wanted = titleKey(title);
  if (!wanted) return '';
  let entries;
  try {
    entries = fs.readdirSync(store, { withFileTypes: true });
  } catch (error) {
    return '';
  }
  const names = entries
    .filter((entry) => entry.isDirectory() && /^[0-9]/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    if (name === except) continue;
    const check = readManifest(path.join(store, name));
    if (check.info && titleKey(check.info.title) === wanted) return name;
  }
  return '';
}

// A snapshot name must be one folder directly inside the store: no separators, no `..`, no
// drive or root, so opening or deleting one can never step outside the store.
function directChildName(value) {
  if (typeof value !== 'string') return '';
  if (value.trim() === '' || value === '.' || value.includes('..')) return '';
  if (value.includes('/') || value.includes('\\')) return '';
  if (path.isAbsolute(value) || /^[A-Za-z]:/.test(value)) return '';
  if (/[\u0000-\u001f\u007f]/.test(value)) return '';
  if (value !== path.basename(value)) return '';
  return value;
}

// The launcher's own pre-restore copies are named `<snapshot>-prerestore` (with a numeric suffix
// when that name is taken); deleting one is allowed, but every message calls it what it is.
function isSafetyCopy(name) {
  return typeof name === 'string' && name.includes('-prerestore');
}

// The absolute folder of one snapshot in the store, for the row's Open folder button.
function snapshotFolder({ store, name } = {}) {
  if (!isPath(store)) return { ok: false, message: 'No save store is known.', path: '' };
  const target = directChildName(name);
  if (!target) {
    return {
      ok: false,
      message: 'That snapshot name is not a single folder inside the store — refusing.',
      path: '',
    };
  }
  const root = path.resolve(store);
  const dir = path.join(root, target);
  if (norm(path.dirname(dir)) !== norm(root)) {
    return {
      ok: false,
      message: 'That snapshot name is not a single folder inside the store — refusing.',
      path: '',
    };
  }
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) {
    return { ok: false, message: `There is no snapshot called ${target}.`, path: '' };
  }
  return { ok: true, message: '', path: dir };
}

// Removes one snapshot directory from the store under the store lock. It never touches the live
// saves. Only something that looks like a snapshot (a manifest or a timestamp name) is removed:
// a stray folder in the store is refused rather than swept up.
function deleteBackup({ store, name } = {}) {
  if (!isPath(store)) return { ok: false, message: 'No save store is known.' };
  const target = directChildName(name);
  if (!target) {
    return {
      ok: false,
      message: 'That snapshot name is not a single folder inside the store — refusing.',
    };
  }
  const root = path.resolve(store);
  const dir = path.join(root, target);
  if (norm(path.dirname(dir)) !== norm(root)) {
    return {
      ok: false,
      message: 'That snapshot name is not a single folder inside the store — refusing.',
    };
  }
  let present = false;
  try {
    present = fs.lstatSync(dir).isDirectory();
  } catch (error) {
    present = false;
  }
  if (!present) return { ok: false, message: `There is no snapshot called ${target}.` };
  const lock = lockStore(store);
  if (!lock.ok) return { ok: false, message: lock.message };
  try {
    let stat;
    try {
      stat = fs.lstatSync(dir);
    } catch (error) {
      stat = null;
    }
    if (!stat || !stat.isDirectory()) {
      return { ok: false, message: `There is no snapshot called ${target}.` };
    }
    const hasManifest = fs.existsSync(path.join(dir, MANIFEST));
    const timestamped = /^\d{8}T\d{4,6}Z/.test(target);
    if (!hasManifest && !timestamped) {
      return {
        ok: false,
        message: `${target} does not look like a save snapshot — nothing was deleted.`,
      };
    }
    const counted = totals(dir);
    fs.rmSync(dir, { recursive: true, force: true });
    const label = isSafetyCopy(target) ? `the safety copy ${target}` : `the snapshot ${target}`;
    const line = `Deleted ${label} (${counted.files} files, ${counted.bytes} bytes).`;
    return { ok: true, message: `${lock.message}${line}` };
  } catch (error) {
    return { ok: false, message: `Could not delete ${target} (${error.message}).` };
  } finally {
    releaseLock(lock.lock);
  }
}

// Rewrites one snapshot's display name, under the store lock. Only the manifest's `title:` line
// changes: every other line and every data file stays byte-identical. A manifest that had no
// title line gets one right after `bytes:`.
function renameBackup({ store, name, title } = {}) {
  if (!isPath(store)) return { ok: false, message: 'No save store is known.', title: '' };
  const target = directChildName(name);
  if (!target) {
    return {
      ok: false,
      message: 'That snapshot name is not a single folder inside the store — refusing.',
      title: '',
    };
  }
  const clean = cleanTitle(title);
  if (!clean) return { ok: false, message: 'Enter a backup name.', title: '' };
  const root = path.resolve(store);
  const dir = path.join(root, target);
  if (norm(path.dirname(dir)) !== norm(root)) {
    return {
      ok: false,
      message: 'That snapshot name is not a single folder inside the store — refusing.',
      title: '',
    };
  }
  let present = false;
  try {
    present = fs.lstatSync(dir).isDirectory();
  } catch (error) {
    present = false;
  }
  if (!present) return { ok: false, message: `There is no snapshot called ${target}.`, title: '' };
  const lock = lockStore(store);
  if (!lock.ok) return { ok: false, message: lock.message, title: '' };
  try {
    let stat;
    try {
      stat = fs.lstatSync(dir);
    } catch (error) {
      stat = null;
    }
    if (!stat || !stat.isDirectory()) {
      return { ok: false, message: `There is no snapshot called ${target}.`, title: '' };
    }
    const manifest = path.join(dir, MANIFEST);
    if (!fs.existsSync(manifest)) {
      return {
        ok: false,
        message: `${target} does not look like a save snapshot — nothing was renamed.`,
        title: '',
      };
    }
    const check = readManifest(dir);
    if (!check.ok) {
      return {
        ok: false,
        message: `${target} is not a usable snapshot (${check.why}) — nothing was renamed.`,
        title: '',
      };
    }
    const taken = findTitleSnapshot(store, clean, target);
    if (taken) {
      return {
        ok: false,
        exists: true,
        name: taken,
        title: clean,
        message: `A backup named "${clean}" already exists.`,
      };
    }
    const text = fs.readFileSync(manifest, 'utf8');
    const lines = text.split(/(?<=\n)/);
    const fallbackEol = text.includes('\r\n') ? '\r\n' : '\n';
    let replaced = false;
    let bytesAt = -1;
    for (let i = 0; i < lines.length; i += 1) {
      const body = lines[i].replace(/\r?\n$/, '');
      if (body.startsWith('title: ') && !replaced) {
        lines[i] = `title: ${clean}${lines[i].slice(body.length)}`;
        replaced = true;
      } else if (body.startsWith('bytes: ') && bytesAt < 0) {
        bytesAt = i;
      }
    }
    if (!replaced && bytesAt >= 0) {
      const ending = lines[bytesAt].endsWith('\r\n') ? '\r\n'
        : lines[bytesAt].endsWith('\n') ? '\n' : fallbackEol;
      if (!lines[bytesAt].endsWith('\n')) lines[bytesAt] += ending;
      lines.splice(bytesAt + 1, 0, `title: ${clean}${ending}`);
    }
    fs.writeFileSync(manifest, lines.join(''), 'utf8');
    const line = `Renamed the snapshot ${target} to "${clean}".`;
    return { ok: true, message: `${lock.message}${line}`, title: clean };
  } catch (error) {
    return { ok: false, message: `Could not rename ${target} (${error.message}).`, title: '' };
  } finally {
    releaseLock(lock.lock);
  }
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
// metadata: it names the snapshot in the manifest and is never checked against the tree, but a
// named backup is unique in the store (case-insensitively). A duplicate title refuses without
// writing anything unless `overwrite` is true, which replaces that snapshot in place and keeps
// its directory name.
function backup({ saves, store, title = '', overwrite = false, running = () => false } = {}) {
  const roots = guardRoots({ saves, store });
  if (roots) return { ok: false, message: roots, name: '' };
  const stopped = runningRefusal(running);
  if (stopped) return { ok: false, message: stopped, name: '' };
  if (flattened(saves)) return { ok: false, message: FLAT_MESSAGE, name: '' };
  const clean = cleanTitle(title);
  const lock = lockStore(store);
  if (!lock.ok) return { ok: false, message: lock.message, name: '' };
  try {
    const existing = findTitleSnapshot(store, clean);
    if (existing && !overwrite) {
      return {
        ok: false,
        exists: true,
        name: existing,
        title: clean,
        message: `A backup named "${clean}" already exists.`,
      };
    }
    const made = writeSnapshot({
      store,
      source: saves,
      title: clean,
      replace: existing,
    });
    const counted = totals(path.join(store, made.name));
    const line = existing
      ? `Overwrote the backup ${made.name} (${counted.files} files, ${counted.bytes} bytes).`
      : `Backed up the whole saves tree as ${made.name} ` +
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
  deleteBackup,
  isSafetyCopy,
  liveSaves,
  manifestText,
  readHeader,
  readManifest,
  readTitle,
  renameBackup,
  restore,
  snapshotFolder,
  verifySnapshot,
  writeManifest,
};
