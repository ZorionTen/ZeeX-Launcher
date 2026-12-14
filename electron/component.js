'use strict';

// The component rows: launcher state that installs files beside the engine instead of naming a
// LARP_* variable. A row like "Accelerated upscaler" is a measured, opt-in third-party path, so
// its on value copies a payload into <game>\zx\ at Play and its off value takes it out again.
//
// Nothing here touches Electron and nothing runs before Play: the first paint never waits on a
// filesystem call. Every step is wrapped, because a component that cannot be installed must never
// stop the game - it simply runs without it.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { engineDir } = require('./config');

// What each component puts in <game>\zx\, relative to it: the graphics proxy the layer loads, the
// kernels it replaces, and the folder those kernels sit in.
const COMPONENTS = {
  upscaler: {
    files: ['dxgi.dll', 'dlssg_sm86.ini'],
    dirs: ['dlssg_sm86'],
  },
};

// The small file inside each folder that identifies it. Hashing the whole kernels tree (hundreds
// of megabytes) is not worth the wait before a launch, so one marker inside the folder is hashed
// and the rest of the folder is compared by size only.
const MARKERS = {
  dlssg_sm86: [path.join('backend', 'sm86_backend.dll')],
};

// The receipt records what the launcher itself put in the engine folder, so turning the row off
// removes exactly that and leaves every other file (the engine's own, the game's, another tool's)
// alone. It is named after the launcher and the component so a reader can tell whose record it is.
const RECEIPT_SUFFIX = '.json';

// The payload the launcher ships beside the game, laid out exactly as it lands in zx\.
function payloadDir(home) {
  return path.join(home, 'upscaler');
}

function receiptFile(gameDir, id = 'upscaler') {
  return path.join(engineDir(gameDir), `.zeex-${id}${RECEIPT_SUFFIX}`);
}

// The names in the order install and removal treat them: files first, then folders.
function names(component) {
  return [...component.files, ...component.dirs];
}

// A component id this build knows, or null: a row that names one that is not here is skipped,
// never guessed at. The own-property test keeps a name like "constructor" from finding a match.
function componentOf(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(COMPONENTS, id)
    ? COMPONENTS[id]
    : null;
}

// One name inside zx\ only: a receipt edited by hand must never point at something outside it
// (a drive-relative name like "C:x" is refused too, since it leaves the folder just as surely).
function plainName(name) {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' &&
    !name.includes('/') && !name.includes('\\') && !name.includes(':');
}

function exists(target) {
  try {
    return fs.existsSync(target);
  } catch (error) {
    return false;
  }
}

// The receipt, or null when there is none (or it is not ours): a receipt that cannot be read is
// the same as an install the launcher did not record.
function readReceipt(gameDir, id = 'upscaler') {
  try {
    const parsed = JSON.parse(fs.readFileSync(receiptFile(gameDir, id), 'utf8'));
    if (!parsed || parsed.component !== id || !Array.isArray(parsed.files)) return null;
    return { component: id, files: parsed.files.filter(plainName) };
  } catch (error) {
    return null;
  }
}

function writeReceipt(gameDir, id, files) {
  const file = receiptFile(gameDir, id);
  fs.writeFileSync(file, `${JSON.stringify({ component: id, files }, null, 2)}\n`, 'utf8');
  return file;
}

function presentNames(target, list) {
  return list.filter((name) => exists(path.join(target, name)));
}

// installed: every file and folder is there and the receipt names them. partial: some are there.
// absent: none are. The receipt is part of "installed" so a folder that is only half ours is never
// reported as the launcher's own install.
function state(gameDir, id = 'upscaler') {
  const component = componentOf(id);
  if (!gameDir || !component) return 'absent';
  const target = engineDir(gameDir);
  const all = names(component);
  const here = presentNames(target, all).length;
  if (here === all.length && readReceipt(gameDir, id)) return 'installed';
  if (here === 0) return 'absent';
  return 'partial';
}

// A folder is removed whole; a file is unlinked. Only a path a receipt (or the component's own
// list) named ever reaches here.
function remove(target) {
  const info = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!info) return false;
  if (info.isDirectory()) fs.rmSync(target, { recursive: true, force: true });
  else fs.unlinkSync(target);
  return true;
}

// ---------------------------------------------------------------------------------------
// Is what is already in zx\ the payload's own copy?
// ---------------------------------------------------------------------------------------
// A machine that had the payload installed by hand before this launcher existed, and a copy that
// a crash, a full disk or a locked file left half done, both look like "files in zx\ with no
// receipt". Refusing them would break the first real Play, so every item that is present is
// compared with the payload instead: the same bytes are ours, different bytes are somebody
// else's and are never overwritten.
function sha256(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (error) {
    return null;
  }
}

function fileInfo(target) {
  try {
    return fs.statSync(target, { throwIfNoEntry: false });
  } catch (error) {
    return null;
  }
}

function sameSize(from, to) {
  const left = fileInfo(from);
  const right = fileInfo(to);
  return !!left && !!right && left.isFile() && right.isFile() && left.size === right.size;
}

function sameFile(from, to) {
  if (!sameSize(from, to)) return false;
  const digest = sha256(from);
  return digest != null && digest === sha256(to);
}

// A folder is the payload's own when its top-level files are the payload's size and one small
// marker inside it is byte for byte the same. Only one level is walked and only the marker is
// hashed: the kernels below it are hundreds of megabytes.
function folderIsPayload(payloadFolder, installed, name) {
  let entries;
  try {
    entries = fs.readdirSync(payloadFolder, { withFileTypes: true });
  } catch (error) {
    return false;
  }
  let compared = 0;
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!sameSize(path.join(payloadFolder, entry.name), path.join(installed, entry.name))) return false;
    compared += 1;
  }
  for (const marker of MARKERS[name] || []) {
    if (!exists(path.join(payloadFolder, marker))) continue;
    if (!sameFile(path.join(payloadFolder, marker), path.join(installed, marker))) return false;
    compared += 1;
  }
  // Nothing compared means nothing proven: a folder that cannot be checked is not adopted.
  return compared > 0;
}

function isPayloadCopy(payload, target, name, component) {
  const from = path.join(payload, name);
  const to = path.join(target, name);
  if (component.files.includes(name)) return sameFile(from, to);
  return folderIsPayload(from, to, name);
}

// On: the payload is copied in and the receipt written. Already installed is a no-op, a missing
// payload is named rather than guessed at, and an item in zx\ that is not the payload's own copy
// is never overwritten - the names are common ones for graphics proxies.
function install({ gameDir, home, target, notes, id = 'upscaler' }) {
  const component = COMPONENTS[id];
  if (state(gameDir, id) === 'installed') return { notes, error: null };

  const payload = payloadDir(home);
  const required = component.files[0];
  if (!exists(path.join(payload, required))) {
    return {
      notes,
      error: `The accelerated upscaler is not in ${payload}, so it was not installed - ` +
        'the game runs unaccelerated.',
    };
  }

  // Adoption first: an install of this same payload that is already in place (by hand, or half
  // done by an interrupted copy) is ours, and the loop below fills in whatever is still missing.
  const all = names(component);
  const foreign = presentNames(target, all)
    .find((name) => !isPayloadCopy(payload, target, name, component));
  if (foreign) {
    return {
      notes,
      error: `${path.join(target, foreign)} was put there by something else, so the accelerated ` +
        'upscaler was not installed - the game runs unaccelerated.',
    };
  }

  try {
    fs.mkdirSync(target, { recursive: true });
  } catch (error) {
    return { notes, error: `Could not make ${target}: ${error.message}` };
  }

  for (const name of all) {
    // An item already sitting there as this payload's own copy is left alone: only what is
    // missing gets written, so a repeat run after an interruption copies the gap, not 230 MB.
    if (isPayloadCopy(payload, target, name, component)) continue;
    const from = path.join(payload, name);
    const to = path.join(target, name);
    try {
      fs.cpSync(from, to, { recursive: true, force: true });
    } catch (error) {
      return { notes, error: `Could not copy ${from} into ${to}: ${error.message}` };
    }
  }

  try {
    writeReceipt(gameDir, id, all);
  } catch (error) {
    return { notes, error: `Could not write ${receiptFile(gameDir, id)}: ${error.message}` };
  }
  notes.push(`Installed ${all.join(', ')} into ${target}.`);
  return { notes, error: null };
}

// Off: only what the receipt names comes out, then the receipt itself. An install the launcher did
// not record still has its three known names, so those are removed - and nothing else is looked at,
// which is why a folder the receipt does not mention is left where it is.
function uninstall({ gameDir, target, notes, id = 'upscaler' }) {
  const component = COMPONENTS[id];
  const receipt = readReceipt(gameDir, id);
  let wanted;
  if (receipt) {
    wanted = receipt.files;
  } else {
    const known = presentNames(target, names(component));
    wanted = known.length > 0 ? names(component) : [];
  }

  const removed = [];
  for (const name of wanted) {
    const here = path.join(target, name);
    try {
      if (remove(here)) removed.push(name);
    } catch (error) {
      return { notes, error: `Could not remove ${here}: ${error.message}` };
    }
  }

  if (receipt) {
    const file = receiptFile(gameDir, id);
    try {
      fs.unlinkSync(file);
    } catch (error) {
      return { notes, error: `Could not remove ${file}: ${error.message}` };
    }
  }

  if (removed.length > 0) notes.push(`Removed ${removed.join(', ')} from ${target}.`);
  if (!receipt && removed.length > 0) notes.push('There was no record of the install.');
  return { notes, error: null };
}

// applied? -> the notes worth showing and an error worth reporting, never a throw. The caller
// launches the game either way. `id` names the component the row's `component` field points at:
// a row naming one this build does not have is skipped with a note.
function sync({ gameDir = '', home = '', enabled = false, id = 'upscaler' } = {}) {
  const notes = [];
  const component = componentOf(id);
  if (!component) {
    return { notes: [`There is no ${id} component in this launcher, so it was not applied.`], error: null };
  }
  if (!gameDir) {
    return { notes, error: 'The game folder is not chosen, so the accelerated upscaler was not touched.' };
  }
  const target = engineDir(gameDir);
  try {
    return enabled
      ? install({ gameDir, home, target, notes, id })
      : uninstall({ gameDir, target, notes, id });
  } catch (error) {
    return { notes, error: `Could not change ${target}: ${error.message}` };
  }
}

module.exports = {
  COMPONENTS,
  hasComponent: (id) => componentOf(id) != null,
  payloadDir,
  state,
  sync,
};
