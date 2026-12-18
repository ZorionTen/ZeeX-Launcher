'use strict';

// The Save manager's own module, on sandboxes: a live tree, a store and a container are built
// under /tmp/opencode, and nothing here reads or writes the real saves or the real store.

const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const saves = require('../electron/saves');
const game = require('../electron/game');

// The sandbox root the task names; the system temp folder is only a fallback.
const BASE = process.platform === 'win32'
  ? path.join(os.tmpdir(), 'opencode')
  : '/tmp/opencode';

const MANUAL = 'SARC0007~abcdef0123456789';
const OTHER = 'SARC0008~0123456789abcdef';
const AUTOSAVE = 'SARC0015~0011223344556677';
const PLAYER = 'Player~1111222233334444';
const SETTINGS = 'SettingsProfileSettings~5555666677778888';
const SHELL_SCRIPT = path.resolve(__dirname, '..', '..', 'ZeeX', 'scripts', 'zx-save-safe.sh');

// Every sandbox this file made, removed when the last test is done.
const made = [];

function sandbox() {
  fs.mkdirSync(BASE, { recursive: true });
  const root = fs.mkdtempSync(path.join(BASE, 'zeex-saves-'));
  made.push(root);
  return {
    root,
    saves: path.join(root, 'larp', 'data', 'ABCD1234', 'saves'),
    store: path.join(root, 'victory', 'save-safe'),
  };
}

test.after(() => {
  for (const root of made) fs.rmSync(root, { recursive: true, force: true });
});

// A container's `0`: the ASAV magic, saved time at 0x020, display title as UTF-16LE at 0x028,
// slot name as ASCII at 0x128, slot number at 0x15c and completion f32 at 0x158.
function asav(title, { savedAt, completion, slotName, slotNumber } = {}) {
  const header = Buffer.alloc(0x160);
  header.write('ASAV', 0, 'latin1');
  if (Number.isFinite(savedAt)) header.writeBigUInt64LE(BigInt(savedAt), 0x20);
  if (title) header.write(`${title}\u0000`, 0x28, 'utf16le');
  if (slotName) header.write(slotName, 0x128, 'latin1');
  if (Number.isFinite(completion)) header.writeFloatLE(completion, 0x158);
  if (Number.isFinite(slotNumber)) header.writeUInt32LE(slotNumber, 0x15c);
  return header;
}

// One container with one version: the slot files the game writes.
function container(box, name, version, options = {}) {
  const { title = '', ...header } = options;
  const dir = path.join(box.saves, '0000000000000001', 'cfg', name);
  const versionDir = path.join(dir, `v${version}`);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(versionDir, '0'),
    title || Object.keys(header).length > 0 ? asav(title, header) : Buffer.from('plain'));
  fs.writeFileSync(path.join(versionDir, '1'), Buffer.from(`blob ${name} v${version}`));
  fs.writeFileSync(path.join(versionDir, 'manifest'), Buffer.from('{"slot":1}'));
  return { dir, versionDir };
}

// A snapshot in the store: copy `source` under `name` and write its manifest.
function stageSnapshot(box, name, source, { scope = '', title = '' } = {}) {
  const dir = path.join(box.store, name);
  fs.mkdirSync(box.store, { recursive: true });
  fs.cpSync(source, dir, { recursive: true });
  saves.writeManifest(dir, { source, created: name, scope, title });
  return dir;
}

// Every file under a directory, by relative path: what a restore must leave byte-identical.
function tree(dir) {
  const out = {};
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = fs.readFileSync(full).toString('base64');
    }
  };
  walk(dir);
  return out;
}

function hash(body) {
  return crypto.createHash('sha256').update(body).digest('hex');
}

function shellEnv(box) {
  return {
    ...process.env,
    LARP_HOME_DIR: path.join(box.root, 'larp'),
    VICTORY_DIR: path.join(box.root, 'victory'),
    ZX_SAFE: box.store,
    TASKLIST: '/bin/true',
  };
}

test('saves:list reads a container: ASAV title, kind, slot, completion, saved time, version, bytes', () => {
  const box = sandbox();
  container(box, AUTOSAVE, 2, {
    title: '(Autosave) Building a Life',
    savedAt: 1797259382,
    completion: 16.83,
    slotName: 'SARC0015',
    slotNumber: 15,
  });
  container(box, MANUAL, 1, { title: 'A Life', slotName: 'SARC0000', slotNumber: 0 });
  // An older version beside the newest one: the list shows the newest only.
  fs.mkdirSync(path.join(box.saves, '0000000000000001', 'cfg', AUTOSAVE, 'v1'));
  fs.writeFileSync(path.join(box.saves, '0000000000000001', 'cfg', AUTOSAVE, 'v1', '0'), 'old');

  const listed = saves.liveSaves({ saves: box.saves, running: () => false });
  assert.equal(listed.ok, true, listed.message);
  const autosave = listed.containers.find((item) => item.name === AUTOSAVE);
  assert.equal(autosave.kind, 'autosave');
  assert.equal(autosave.version, 2);
  assert.equal(autosave.title, '(Autosave) Building a Life');
  assert.equal(autosave.savedAt, 1797259382);
  assert.ok(Math.abs(autosave.completion - 16.83) < 0.001);
  assert.equal(autosave.slotName, 'SARC0015');
  assert.equal(autosave.slotNumber, 15);
  assert.ok(autosave.bytes > 0);
  assert.match(autosave.modified, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.equal(autosave.dir, path.join(box.saves, '0000000000000001', 'cfg', AUTOSAVE));
  const manual = listed.containers.find((item) => item.name === MANUAL);
  assert.equal(manual.kind, 'manual');
  assert.equal(manual.title, 'A Life');
  assert.equal(manual.slotName, 'SARC0000');
  assert.equal(manual.slotNumber, 0);
});

test('liveSaves parses completion and savedAt from the ASAV header, null when not ASAV', () => {
  const box = sandbox();
  container(box, MANUAL, 1, {
    title: 'A Life',
    savedAt: 1797259382,
    completion: 42.5,
    slotName: 'SARC0000',
    slotNumber: 3,
  });
  // A short ASAV file has no fields past the magic: report null, never a guess.
  container(box, OTHER, 1);
  fs.writeFileSync(path.join(box.saves, '0000000000000001', 'cfg', OTHER, 'v1', '0'), 'ASAV');
  container(box, AUTOSAVE, 1);
  fs.writeFileSync(path.join(box.saves, '0000000000000001', 'cfg', AUTOSAVE, 'v1', '0'), Buffer.from('0'));

  const listed = saves.liveSaves({ saves: box.saves });
  assert.equal(listed.ok, true, listed.message);
  const manual = listed.containers.find((item) => item.name === MANUAL);
  assert.equal(manual.savedAt, 1797259382);
  assert.equal(manual.completion, 42.5);
  assert.equal(manual.slotNumber, 3);
  const short = listed.containers.find((item) => item.name === OTHER);
  assert.equal(short.savedAt, null);
  assert.equal(short.completion, null);
  assert.equal(short.title, '');
  const plain = listed.containers.find((item) => item.name === AUTOSAVE);
  assert.equal(plain.savedAt, null);
  assert.equal(plain.completion, null);
  assert.equal(plain.title, '');
});

test('Active saves lists only manual and autosave containers, not Player or Settings', async () => {
  const { activeSaveContainers } = await import('../src/save-list.mjs');
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });
  container(box, PLAYER, 1, { title: 'Player' });
  container(box, SETTINGS, 1, { title: 'Settings' });

  const listed = saves.liveSaves({ saves: box.saves, running: () => false });
  assert.equal(listed.ok, true, listed.message);
  assert.equal(listed.containers.length, 4, 'liveSaves still knows every container in the tree');
  const kinds = Object.fromEntries(listed.containers.map((item) => [item.name, item.kind]));
  assert.equal(kinds[PLAYER], 'player');
  assert.equal(kinds[SETTINGS], 'settings');

  const active = activeSaveContainers(listed.containers);
  assert.equal(active.length, 2, 'exactly two Active saves rows');
  assert.deepEqual(active.map((item) => item.name).sort(), [MANUAL, AUTOSAVE].sort());
});

test('snapshots holding Player and Settings containers still verify and restore', () => {
  const box = sandbox();
  const player = container(box, PLAYER, 1, { title: 'Player' });
  container(box, MANUAL, 1, { title: 'A Life' });
  container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });
  container(box, SETTINGS, 1, { title: 'Settings' });
  const original = tree(box.saves);

  // The whole-tree snapshot the shell tool wrote, with all four kinds of container in it.
  const treeName = '20261214T1443Z';
  stageSnapshot(box, treeName, box.saves);
  const treeDir = path.join(box.store, treeName);
  assert.equal(saves.verifySnapshot(treeDir, { hashes: true }).ok, true);
  const listed = saves.backups({ store: box.store });
  assert.equal(listed.snapshots.find((item) => item.name === treeName).valid, true);

  fs.writeFileSync(path.join(player.versionDir, '1'), 'changed');
  const restoredTree = saves.restore({ saves: box.saves, store: box.store, name: treeName, scope: 'tree' });
  assert.equal(restoredTree.ok, true, restoredTree.message);
  assert.deepEqual(tree(box.saves), original, 'Player and Settings came back with the whole tree');

  // A per-container snapshot made earlier for Player verifies and restores in place too.
  const backedName = '20260101T0002Z';
  stageSnapshot(box, backedName, player.dir, { scope: `container=${PLAYER}` });
  assert.equal(saves.verifySnapshot(path.join(box.store, backedName), { hashes: true }).ok, true);
  fs.writeFileSync(path.join(player.versionDir, '1'), 'changed again');
  const restoredOne = saves.restore({
    saves: box.saves,
    store: box.store,
    name: backedName,
    scope: `container=${PLAYER}`,
  });
  assert.equal(restoredOne.ok, true, restoredOne.message);
  assert.deepEqual(tree(box.saves), original);
});

test('a container whose 0 is not ASAV has no title, not a guess', () => {
  const box = sandbox();
  container(box, MANUAL, 1);
  const listed = saves.liveSaves({ saves: box.saves });
  assert.equal(listed.containers[0].title, '');
});

test('cleanTitle strips control characters and newlines, collapses whitespace and caps length', () => {
  assert.equal(saves.cleanTitle('  My\r\n\t backup\u0007  name  '), 'My backup name');
  assert.equal(saves.cleanTitle('line one\nline two'), 'line one line two');
  assert.equal(saves.cleanTitle('\u0000\u0001'), '');
  assert.equal(saves.cleanTitle(null), '');
  assert.equal(saves.cleanTitle('x'.repeat(200)).length, 120);
  assert.equal(saves.cleanTitle(`${'a'.repeat(120)}\n\nbbb`), 'a'.repeat(120));
});

test('a whole-tree backup writes the shell tool\'s layout with a sanitised title line', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });
  container(box, PLAYER, 1, { title: 'Player' });
  const result = saves.backup({
    saves: box.saves,
    store: box.store,
    title: '  Building\r\n\t a Life\u0007  ',
  });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.name, fs.readdirSync(box.store).find((name) => /^\d/.test(name)));
  assert.match(result.name, /^\d{8}T\d{4}Z$/);

  const text = fs.readFileSync(path.join(box.store, result.name, 'manifest.txt'), 'utf8');
  assert.ok(text.endsWith('\n'));
  assert.ok(!text.endsWith('\n\n'), 'one trailing newline, no blank line');
  const lines = text.split('\n').slice(0, -1);
  assert.match(lines[0], /^source: /);
  assert.match(lines[1], /^created: \d{8}T\d{4}Z$/);
  assert.match(lines[2], /^files: \d+$/);
  assert.match(lines[3], /^bytes: \d+$/);
  assert.equal(lines[4], 'title: Building a Life');
  const hashes = lines.slice(5);
  assert.equal(hashes.length, Number(lines[2].slice('files: '.length)));
  for (const line of hashes) assert.match(line, /^[0-9a-f]{64} {2}\S/);
  const paths = hashes.map((line) => line.slice(66));
  assert.deepEqual(paths, [...paths].sort(), 'hash lines are sorted by relative path');
  assert.ok(paths.includes(`0000000000000001/cfg/${MANUAL}/v1/0`));
  assert.ok(paths.includes(`0000000000000001/cfg/${AUTOSAVE}/v1/0`), 'the autosave is in the tree');
  assert.ok(paths.includes(`0000000000000001/cfg/${PLAYER}/v1/0`), 'Player is in the tree');
  assert.ok(!paths.includes('manifest.txt'), 'the store manifest is never hashed');
  assert.equal(text.includes('scope:'), false, 'a whole-tree snapshot has no scope line');
  assert.equal(text.includes('manifest.txt'), false);

  const check = saves.verifySnapshot(path.join(box.store, result.name), { hashes: true });
  assert.equal(check.ok, true, check.why);
  assert.equal(check.info.title, 'Building a Life');
  assert.equal(check.info.scope, 'tree');
  const listed = saves.backups({ store: box.store }).snapshots[0];
  assert.equal(listed.title, 'Building a Life');
  assert.equal(listed.scope, 'tree');
  assert.equal(listed.legacy, false);
  assert.ok(made.versionDir);
});

test('a tree manifest without a title is byte-identical to the shell tool\'s layout', () => {
  const box = sandbox();
  const treeDir = path.join(box.root, 'tree');
  fs.mkdirSync(path.join(treeDir, 'a'), { recursive: true });
  fs.writeFileSync(path.join(treeDir, 'a', 'x'), 'one');
  fs.writeFileSync(path.join(treeDir, 'b'), 'two');
  const text = saves.writeManifest(treeDir, { source: '/saves', created: '20260101T0000Z' });
  assert.equal(text,
    'source: /saves\n' +
    'created: 20260101T0000Z\n' +
    'files: 2\n' +
    'bytes: 6\n' +
    `${hash('one')}  a/x\n` +
    `${hash('two')}  b\n`);
  // A manifest without a scope line is the whole tree, as the shell tool's are.
  assert.equal(saves.readManifest(treeDir).info.scope, 'tree');
  assert.equal(saves.readManifest(treeDir).info.title, '');
});

test('a title-bearing manifest round-trips through the launcher and the shell verifier', (t) => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const result = saves.backup({
    saves: box.saves,
    store: box.store,
    title: 'Name: with colon and spaces',
  });
  assert.equal(result.ok, true, result.message);
  const snapDir = path.join(box.store, result.name);

  assert.equal(saves.verifySnapshot(snapDir, { hashes: true }).ok, true);
  assert.equal(saves.readManifest(snapDir).info.title, 'Name: with colon and spaces');

  if (process.platform === 'win32' || !fs.existsSync(SHELL_SCRIPT)) {
    t.skip('the shell verifier is not available beside this checkout');
    return;
  }
  const listed = execFileSync('bash', [SHELL_SCRIPT, 'list'], { env: shellEnv(box), encoding: 'utf8' });
  assert.match(listed, /title: Name: with colon and spaces/);

  // The shell tool accepts the manifest and restores the snapshot over the live tree.
  const before = tree(box.saves);
  fs.writeFileSync(path.join(box.saves, '0000000000000001', 'cfg', MANUAL, 'v1', '1'), 'changed');
  const restored = execFileSync('bash', [SHELL_SCRIPT, 'restore', result.name], {
    env: shellEnv(box),
    encoding: 'utf8',
  });
  assert.match(restored, /restored/);
  assert.deepEqual(tree(box.saves), before);
});

test('a legacy container snapshot is listed and marked, and still restores per-container', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  const other = container(box, OTHER, 1, { title: 'Other' });
  const before = tree(made.versionDir);
  const otherBefore = tree(other.versionDir);

  const name = '20260101T0001Z';
  stageSnapshot(box, name, made.dir, { scope: `container=${MANUAL}` });
  const listed = saves.backups({ store: box.store }).snapshots.find((item) => item.name === name);
  assert.equal(listed.valid, true);
  assert.equal(listed.legacy, true);
  assert.equal(listed.scope, `container=${MANUAL}`);
  assert.equal(listed.title, '');
  fs.writeFileSync(path.join(made.versionDir, '1'), 'played on');

  const result = saves.restore({
    saves: box.saves,
    store: box.store,
    name,
    scope: `container=${MANUAL}`,
  });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(tree(made.versionDir), before, 'the container is back as it was');
  assert.deepEqual(tree(other.versionDir), otherBefore, 'the other container is untouched');

  // The live save that was replaced is kept, as the pre-restore snapshot, and the tree it
  // replaced is reported with its exact path.
  assert.match(result.message, /was backed up as /);
  const kept = /kept at (.+?)(?: \(| —)/.exec(result.message);
  assert.ok(kept, `the kept tree is named: ${result.message}`);
  assert.ok(fs.existsSync(kept[1]), `the kept tree is there: ${kept[1]}`);
  assert.ok(!path.basename(kept[1]).includes('saves'), 'the kept tree is not a saves name');
  const snapshots = saves.backups({ store: box.store }).snapshots;
  assert.ok(snapshots.some((item) => /-prerestore$/.test(item.name)));
});

test('a whole-tree snapshot is restored over the saves root, and only as one', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  const whole = tree(box.saves);
  // The shell tool's real-shaped untitled snapshot: the whole saves tree, no title line.
  const name = '20261214T1443Z';
  stageSnapshot(box, name, box.saves);
  const listed = saves.backups({ store: box.store }).snapshots.find((item) => item.name === name);
  assert.equal(listed.title, '');
  assert.equal(listed.scope, 'tree');
  assert.equal(listed.legacy, false);
  fs.writeFileSync(path.join(made.versionDir, '1'), 'played on');

  const mismatch = saves.restore({ saves: box.saves, store: box.store, name, scope: `container=${MANUAL}` });
  assert.equal(mismatch.ok, false);
  assert.match(mismatch.message, /whole-tree snapshot/);
  assert.match(mismatch.message, /cannot be restored as a one-container/);

  const result = saves.restore({ saves: box.saves, store: box.store, name, scope: 'tree' });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(tree(box.saves), whole);
  assert.match(result.message, /was backed up as /);
});

test('restore works on a title-bearing backup snapshot', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });
  const whole = tree(box.saves);
  const backup = saves.backup({ saves: box.saves, store: box.store, title: 'Before the heist' });
  assert.equal(backup.ok, true, backup.message);
  assert.equal(saves.readManifest(path.join(box.store, backup.name)).info.title, 'Before the heist');
  fs.writeFileSync(path.join(made.versionDir, '1'), 'played on');

  const result = saves.restore({ saves: box.saves, store: box.store, name: backup.name, scope: 'tree' });
  assert.equal(result.ok, true, result.message);
  assert.deepEqual(tree(box.saves), whole);
});

test('a snapshot whose bytes changed is refused, and nothing is restored', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const backup = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(backup.ok, true, backup.message);
  const before = tree(box.saves);
  const blob = path.join(box.store, backup.name, '0000000000000001', 'cfg', MANUAL, 'v1', '1');
  const bytes = fs.readFileSync(blob);
  bytes[0] = bytes[0] === 0x41 ? 0x42 : 0x41;
  fs.writeFileSync(blob, bytes);

  const result = saves.restore({ saves: box.saves, store: box.store, name: backup.name });
  assert.equal(result.ok, false);
  assert.match(result.message, /not a usable snapshot/);
  assert.match(result.message, /hash differs: 0000000000000001\/cfg\/SARC0007~abcdef0123456789\/v1\/1/);
  assert.deepEqual(tree(box.saves), before, 'the live saves are untouched');
});

test('a manifest that names a path outside the snapshot is refused', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const name = '20260101T0001Z';
  const dir = path.join(box.store, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'v1'), 'x');

  const write = (entry) => fs.writeFileSync(path.join(dir, 'manifest.txt'),
    `source: x\ncreated: ${name}\nfiles: 1\nbytes: 1\n${hash('x')}  ${entry}\n`);

  write('../../evil');
  const dotdot = saves.restore({ saves: box.saves, store: box.store, name });
  assert.equal(dotdot.ok, false);
  assert.match(dotdot.message, /outside the snapshot/);

  write('/etc/passwd');
  const absolute = saves.restore({ saves: box.saves, store: box.store, name });
  assert.equal(absolute.ok, false);
  assert.match(absolute.message, /outside the snapshot/);
});

test('an invalid snapshot is listed with its reason, never hidden', () => {
  const box = sandbox();
  fs.mkdirSync(path.join(box.store, '20260101T0000Z'), { recursive: true });
  fs.writeFileSync(path.join(box.store, '20260101T0000Z', 'v1'), 'x');
  const listed = saves.backups({ store: box.store });
  assert.equal(listed.ok, true);
  assert.equal(listed.snapshots.length, 1);
  assert.equal(listed.snapshots[0].valid, false);
  assert.match(listed.snapshots[0].why, /no manifest\.txt/);
  const refused = saves.restore({ saves: box.saves, store: box.store, name: '20260101T0000Z' });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /not a usable snapshot/);
});

test('a failed pre-restore snapshot leaves the live tree untouched and reports it', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const backup = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(backup.ok, true, backup.message);
  fs.writeFileSync(path.join(box.saves, '0000000000000001', 'cfg', MANUAL, 'v1', '1'), 'played on');
  const before = tree(box.saves);
  const storeBefore = fs.readdirSync(box.store).sort();

  const realCpSync = fs.cpSync;
  const stub = mock.method(fs, 'cpSync', (source, destination, options) => {
    if (String(destination).startsWith(box.store) &&
      path.basename(String(destination)).startsWith('.incoming-')) {
      throw new Error('disk full');
    }
    return realCpSync(source, destination, options);
  });
  let result;
  try {
    result = saves.restore({
      saves: box.saves,
      store: box.store,
      name: backup.name,
      scope: 'tree',
    });
  } finally {
    stub.mock.restore();
  }
  assert.equal(result.ok, false);
  assert.match(result.message, /Could not restore/);
  assert.match(result.message, /disk full/);
  assert.deepEqual(tree(box.saves), before, 'nothing was written to the live tree');
  assert.deepEqual(fs.readdirSync(box.store).sort(), storeBefore, 'no half snapshot was left behind');
});

test('a failed final rename rolls the old live tree back byte-identically', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const backup = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(backup.ok, true, backup.message);
  fs.writeFileSync(path.join(box.saves, '0000000000000001', 'cfg', MANUAL, 'v1', '1'), 'played on');
  const before = tree(box.saves);
  const stage = path.join(path.dirname(box.saves), `.saves.incoming-${process.pid}`);

  const realRename = fs.renameSync;
  let failed = 0;
  const stub = mock.method(fs, 'renameSync', (from, to) => {
    if (from === stage && to === box.saves) {
      failed += 1;
      throw new Error('rename denied');
    }
    return realRename(from, to);
  });
  let result;
  try {
    result = saves.restore({
      saves: box.saves,
      store: box.store,
      name: backup.name,
      scope: 'tree',
    });
  } finally {
    stub.mock.restore();
  }
  assert.equal(failed, 1);
  assert.equal(result.ok, false);
  assert.match(result.message, /put back/);
  assert.deepEqual(tree(box.saves), before, 'the old live tree is back byte-identical');
  assert.equal(fs.existsSync(stage), false, 'the staging tree is cleaned up');
});

test('a failed process query is "cannot tell" and refuses every save action', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });
  const backup = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(backup.ok, true, backup.message);
  const before = tree(box.saves);

  const gameDir = path.join(box.root, 'game');
  const query = () => { throw new Error('powershell.exe failed'); };
  assert.equal(game.gameProcesses(gameDir, { platform: 'win32', query }), null);
  const state = game.gameRunning(gameDir, { platform: 'win32', query });
  assert.equal(state, null, 'a failed query is "cannot tell", not "not running"');
  const running = () => state;

  const results = [
    saves.liveSaves({ saves: box.saves, running }),
    saves.backups({ store: box.store, running }),
    saves.backup({ saves: box.saves, store: box.store, title: 'A Life', running }),
    saves.restore({
      saves: box.saves,
      store: box.store,
      name: backup.name,
      scope: 'tree',
      running,
    }),
  ];
  for (const result of results) {
    assert.equal(result.ok, false);
    assert.match(result.message, /could not be made/);
  }
  assert.deepEqual(tree(box.saves), before, 'nothing in the live tree was touched');
});

test('the process query sees numbered deploys like ZX2.exe only inside the game folder', () => {
  const dir = path.join(BASE, 'zeex-game-process');
  const query = () => JSON.stringify([
    { Name: 'ZX2.exe', ProcessId: 101, ExecutablePath: path.join(dir, 'zx', 'ZX2.exe') },
    { Name: 'zx-update.exe', ProcessId: 102, ExecutablePath: path.join(dir, 'zx', 'zx-update.exe') },
    { Name: 'ZX.exe', ProcessId: 103, ExecutablePath: path.join(BASE, 'elsewhere', 'zx', 'ZX.exe') },
    { Name: 'notzx.exe', ProcessId: 104, ExecutablePath: path.join(dir, 'zx', 'notzx.exe') },
  ]);
  assert.deepEqual(game.gameProcesses(dir, { platform: 'win32', query }), [101, 102]);
  assert.equal(game.gameRunning(dir, { platform: 'win32', query }), true);
});

test('every save action refuses while the game runs', () => {
  const box = sandbox();
  const made = container(box, AUTOSAVE, 1, { title: 'Auto' });
  const running = () => true;
  assert.equal(saves.liveSaves({ saves: box.saves, running }).ok, false);
  assert.equal(saves.backups({ store: box.store, running }).ok, false);
  assert.equal(saves.backup({ saves: box.saves, store: box.store, title: 'x', running }).ok, false);
  assert.equal(saves.restore({ saves: box.saves, store: box.store, name: 'x', running }).ok, false);
  // A guard that cannot run is a closed gate, not an open one.
  assert.equal(saves.liveSaves({ saves: box.saves, running: () => { throw new Error('no'); } }).ok, false);
  assert.equal(fs.existsSync(made.versionDir), true);
});

test('the store lock is a shared directory: a second writer refuses, a stale one is broken', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  fs.mkdirSync(path.join(box.store, '.lock'), { recursive: true });
  fs.writeFileSync(path.join(box.store, '.lock', 'pid'), '999999\n');

  const refused = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /\.lock is held/);
  assert.match(refused.message, /pid 999999/);
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), true, 'the held lock is left alone');

  const old = new Date(Date.now() - 20 * 60 * 1000);
  fs.utimesSync(path.join(box.store, '.lock'), old, old);
  const broken = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(broken.ok, true, broken.message);
  assert.match(broken.message, /stale/);
  assert.match(broken.message, /was broken/);
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false, 'the lock is released after the write');
});

test('a legacy file lock at .lock is broken at once and the action succeeds', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const lock = path.join(box.store, '.lock');
  fs.mkdirSync(box.store, { recursive: true });
  fs.writeFileSync(lock, '');
  const old = new Date(Date.now() - 20 * 60 * 1000);
  fs.utimesSync(lock, old, old);

  const result = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(result.ok, true, result.message);
  assert.match(result.message, /legacy/);
  assert.match(result.message, /was broken/);
  assert.equal(fs.existsSync(lock), false, 'the legacy lock is gone and the new lock was released');
  assert.ok(fs.existsSync(path.join(box.store, result.name, 'manifest.txt')));
});

test('a directory lock with no pid and an old mtime is still broken as stale', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const lock = path.join(box.store, '.lock');
  fs.mkdirSync(lock, { recursive: true });
  const old = new Date(Date.now() - 20 * 60 * 1000);
  fs.utimesSync(lock, old, old);

  const result = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(result.ok, true, result.message);
  assert.match(result.message, /stale/);
  assert.match(result.message, /was broken/);
  assert.equal(fs.existsSync(lock), false, 'the lock is released after the write');
});

test('a fresh directory lock with a pid refuses and names the pid', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const lock = path.join(box.store, '.lock');
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'pid'), '424242\n');

  const refused = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /\.lock is held/);
  assert.match(refused.message, /pid 424242/);
});

test('a stale directory lock held by a live pid is not broken and refuses naming the pid', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  try {
    const lock = path.join(box.store, '.lock');
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'pid'), `${child.pid}\n`);
    const old = new Date(Date.now() - 20 * 60 * 1000);
    fs.utimesSync(lock, old, old);

    const refused = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
    assert.equal(refused.ok, false);
    assert.match(refused.message, /\.lock is held/);
    assert.match(refused.message, new RegExp(`pid ${child.pid}\\b`));
    assert.equal(fs.existsSync(lock), true, 'the live lock is left alone');
    assert.equal(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim(), String(child.pid));
  } finally {
    child.kill();
  }
});

test('a symlink at .lock is removed as a link and its target directory keeps its files', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const outside = path.join(box.root, 'outside-lock');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'precious');
  fs.mkdirSync(box.store, { recursive: true });
  const lock = path.join(box.store, '.lock');
  fs.symlinkSync(outside, lock, 'dir');

  const result = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(result.ok, true, result.message);
  assert.match(result.message, /legacy/);
  assert.equal(fs.lstatSync(outside).isDirectory(), true, 'the target directory still exists');
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'precious');
  assert.deepEqual(fs.readdirSync(outside), ['keep.txt']);
  assert.equal(fs.existsSync(lock), false, 'the symlink and the new lock are gone');
});

test('a fresh lock is not broken by another writer', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const lock = path.join(box.store, '.lock');
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'pid'), '515151\n');

  const first = saves.backup({ saves: box.saves, store: box.store, title: 'A Life' });
  assert.equal(first.ok, false);
  assert.equal(fs.existsSync(lock), true, 'the fresh lock directory is left alone');
  assert.equal(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim(), '515151');

  const second = saves.deleteBackup({ store: box.store, name: '20260101T0001Z' });
  assert.equal(second.ok, false);
  assert.equal(fs.existsSync(lock), true, 'still not broken by a second attempt');
  assert.equal(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim(), '515151');
});

test('deleteBackup removes only the named snapshot and leaves the live saves and the rest alone', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });
  const liveBefore = tree(box.saves);
  const first = stageSnapshot(box, '20260101T0001Z', box.saves, { title: 'First' });
  const second = stageSnapshot(box, '20260102T0002Z', box.saves, { title: 'Second' });

  const result = saves.deleteBackup({ store: box.store, name: '20260101T0001Z' });
  assert.equal(result.ok, true, result.message);
  assert.match(result.message, /Deleted the snapshot 20260101T0001Z/);
  assert.equal(fs.existsSync(first), false, 'the named snapshot is gone');
  assert.equal(fs.existsSync(second), true, 'the other snapshot is untouched');
  assert.deepEqual(tree(box.saves), liveBefore, 'the live saves are untouched');
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false, 'the lock is released');
});

test('deleteBackup refuses traversal names, paths and unknown snapshots', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const dir = stageSnapshot(box, '20260101T0001Z', box.saves);
  const names = [
    '../20260101T0001Z',
    'sub/20260101T0001Z',
    'sub\\20260101T0001Z',
    '..',
    '.',
    '/etc',
    path.join(box.store, '20260101T0001Z'),
    '',
  ];
  for (const name of names) {
    const result = saves.deleteBackup({ store: box.store, name });
    assert.equal(result.ok, false, `refuses ${JSON.stringify(name)}`);
  }
  const unknown = saves.deleteBackup({ store: box.store, name: '20200101T0000Z' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.message, /no snapshot called/);
  assert.equal(fs.existsSync(dir), true, 'the snapshot survived every refusal');
});

test('deleteBackup refuses while the store lock is held', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const dir = stageSnapshot(box, '20260101T0001Z', box.saves);
  const lock = path.join(box.store, '.lock');
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'pid'), '999999\n');

  const refused = saves.deleteBackup({ store: box.store, name: '20260101T0001Z' });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /\.lock is held/);
  assert.match(refused.message, /pid 999999/);
  assert.equal(fs.existsSync(dir), true);
  assert.equal(fs.existsSync(lock), true, 'the held lock is left alone');
});

test('deleteBackup refuses a folder that does not look like a snapshot', () => {
  const box = sandbox();
  const stray = path.join(box.store, 'not-a-snapshot');
  fs.mkdirSync(stray, { recursive: true });
  fs.writeFileSync(path.join(stray, 'keep.txt'), 'x');

  const result = saves.deleteBackup({ store: box.store, name: 'not-a-snapshot' });
  assert.equal(result.ok, false);
  assert.match(result.message, /does not look like a save snapshot/);
  assert.equal(fs.existsSync(path.join(stray, 'keep.txt')), true, 'the stray folder is untouched');
});

test('renameBackup rewrites only the title line and leaves hashes and data files byte-identical', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const name = '20260101T0001Z';
  const dir = stageSnapshot(box, name, box.saves, { title: 'First' });
  const manifestPath = path.join(dir, 'manifest.txt');
  const manifestBefore = fs.readFileSync(manifestPath, 'utf8');
  const filesBefore = tree(dir);
  delete filesBefore['manifest.txt'];

  const result = saves.renameBackup({ store: box.store, name, title: '  A  new\nname  ' });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.title, 'A new name');
  assert.match(result.message, /Renamed the snapshot 20260101T0001Z/);
  const manifestAfter = fs.readFileSync(manifestPath, 'utf8');
  const withoutTitle = (text) => text.split('\n').filter((line) => !line.startsWith('title: ')).join('\n');
  assert.equal(withoutTitle(manifestAfter), withoutTitle(manifestBefore),
    'the whole manifest minus the title line is unchanged');
  assert.match(manifestAfter, /^title: A new name$/m);
  const filesAfter = tree(dir);
  delete filesAfter['manifest.txt'];
  assert.deepEqual(filesAfter, filesBefore, 'every data file is byte-identical');
  assert.equal(saves.verifySnapshot(dir, { hashes: true }).ok, true);
  const listed = saves.backups({ store: box.store });
  assert.equal(listed.snapshots[0].title, 'A new name');
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false, 'the lock is released');
});

test('renameBackup adds a title line after bytes when the manifest had none', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const scope = `container=${MANUAL}`;
  const dir = stageSnapshot(box, '20260101T0001Z', box.saves, { scope });
  const manifestPath = path.join(dir, 'manifest.txt');
  const before = fs.readFileSync(manifestPath, 'utf8');
  assert.doesNotMatch(before, /^title: /m);
  const filesBefore = tree(dir);
  delete filesBefore['manifest.txt'];

  const result = saves.renameBackup({ store: box.store, name: '20260101T0001Z', title: 'Named later' });
  assert.equal(result.ok, true, result.message);
  const after = fs.readFileSync(manifestPath, 'utf8');
  const afterLines = after.split('\n');
  const beforeLines = before.split('\n');
  const titleAt = afterLines.findIndex((line) => line.startsWith('title: '));
  assert.equal(titleAt, 4, 'the title line sits right after bytes:');
  assert.equal(afterLines[titleAt], 'title: Named later');
  assert.equal(afterLines[3].startsWith('bytes: '), true);
  assert.equal(afterLines[titleAt + 1], `scope: ${scope}`);
  assert.deepEqual(
    [...afterLines.slice(0, titleAt), ...afterLines.slice(titleAt + 1)],
    beforeLines,
    'every other line is unchanged',
  );
  const filesAfter = tree(dir);
  delete filesAfter['manifest.txt'];
  assert.deepEqual(filesAfter, filesBefore, 'every data file is byte-identical');
});

test('renameBackup refuses an empty or whitespace title', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const dir = stageSnapshot(box, '20260101T0001Z', box.saves, { title: 'Keep me' });
  const manifestPath = path.join(dir, 'manifest.txt');
  const before = fs.readFileSync(manifestPath, 'utf8');
  for (const title of ['', '   ', '\n\t', ' \u0007 ']) {
    const result = saves.renameBackup({ store: box.store, name: '20260101T0001Z', title });
    assert.equal(result.ok, false, `refuses ${JSON.stringify(title)}`);
    assert.match(result.message, /name/i);
    assert.equal(fs.readFileSync(manifestPath, 'utf8'), before);
  }
  const missing = saves.renameBackup({ store: box.store, name: '20260101T0001Z' });
  assert.equal(missing.ok, false);
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false);
});

test('renameBackup refuses a snapshot whose manifest is missing its bytes: header', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const name = '20260101T0001Z';
  const dir = stageSnapshot(box, name, box.saves, { title: 'Keep me' });
  const manifestPath = path.join(dir, 'manifest.txt');
  const before = fs.readFileSync(manifestPath, 'utf8');
  const stripped = before.split('\n').filter((line) => !line.startsWith('bytes: ')).join('\n');
  assert.notEqual(stripped, before);
  fs.writeFileSync(manifestPath, stripped, 'utf8');
  const filesBefore = tree(dir);

  const result = saves.renameBackup({ store: box.store, name, title: 'New' });
  assert.equal(result.ok, false);
  assert.match(result.message, /not a usable snapshot/);
  assert.match(result.message, /bytes/);
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), stripped, 'the manifest is unchanged');
  assert.deepEqual(tree(dir), filesBefore, 'the whole snapshot is unchanged');
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false, 'the lock is released');
});

test('rename then delete of the same snapshot succeeds and leaves no trace', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const name = '20260101T0001Z';
  stageSnapshot(box, name, box.saves, { title: 'First' });

  const renamed = saves.renameBackup({ store: box.store, name, title: 'Renamed' });
  assert.equal(renamed.ok, true, renamed.message);
  assert.equal(renamed.title, 'Renamed');
  const deleted = saves.deleteBackup({ store: box.store, name });
  assert.equal(deleted.ok, true, deleted.message);

  const listed = saves.backups({ store: box.store });
  assert.equal(listed.ok, true, listed.message);
  assert.deepEqual(listed.snapshots, []);
  assert.deepEqual(fs.readdirSync(box.store), [], 'no snapshot directory or lock is left behind');
});

test('renameBackup refuses traversal names, paths and unknown snapshots', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const name = '20260101T0001Z';
  const dir = stageSnapshot(box, name, box.saves, { title: 'Keep me' });
  const manifestPath = path.join(dir, 'manifest.txt');
  const before = fs.readFileSync(manifestPath, 'utf8');
  const names = [
    `../${name}`,
    `sub/${name}`,
    `sub\\${name}`,
    '..',
    '.',
    '/etc',
    path.join(box.store, name),
    '',
  ];
  for (const bad of names) {
    const result = saves.renameBackup({ store: box.store, name: bad, title: 'New' });
    assert.equal(result.ok, false, `refuses ${JSON.stringify(bad)}`);
  }
  const unknown = saves.renameBackup({ store: box.store, name: '20200101T0000Z', title: 'New' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.message, /no snapshot called/);
  const stray = path.join(box.store, 'not-a-snapshot');
  fs.mkdirSync(stray, { recursive: true });
  fs.writeFileSync(path.join(stray, 'keep.txt'), 'x');
  const notSnapshot = saves.renameBackup({ store: box.store, name: 'not-a-snapshot', title: 'New' });
  assert.equal(notSnapshot.ok, false);
  assert.match(notSnapshot.message, /does not look like a save snapshot/);
  assert.equal(fs.existsSync(path.join(stray, 'keep.txt')), true, 'the stray folder is untouched');
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), before);
});

test('renameBackup refuses while the store lock is held', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const name = '20260101T0001Z';
  const dir = stageSnapshot(box, name, box.saves, { title: 'Keep me' });
  const manifestPath = path.join(dir, 'manifest.txt');
  const before = fs.readFileSync(manifestPath, 'utf8');
  const lock = path.join(box.store, '.lock');
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'pid'), '999999\n');

  const refused = saves.renameBackup({ store: box.store, name, title: 'Changed' });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /\.lock is held/);
  assert.match(refused.message, /pid 999999/);
  assert.equal(fs.readFileSync(manifestPath, 'utf8'), before);
  assert.equal(fs.existsSync(lock), true, 'the held lock is left alone');
});

test('a pre-restore safety copy can be deleted and the message names it as the safety copy', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const name = '20260101T0001Z-prerestore';
  const dir = stageSnapshot(box, name, box.saves);
  const result = saves.deleteBackup({ store: box.store, name });
  assert.equal(result.ok, true, result.message);
  assert.match(result.message, /safety copy/);
  assert.match(result.message, new RegExp(name));
  assert.equal(fs.existsSync(dir), false);
});

test('snapshotFolder returns the absolute path inside the store and refuses traversal', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const dir = stageSnapshot(box, '20260101T0001Z', box.saves);
  const found = saves.snapshotFolder({ store: box.store, name: '20260101T0001Z' });
  assert.equal(found.ok, true, found.message);
  assert.equal(found.path, dir);
  assert.equal(path.isAbsolute(found.path), true);
  assert.equal(path.dirname(found.path), path.resolve(box.store));

  for (const name of ['../larp', 'sub/x', '..', '/etc', path.join(box.store, '20260101T0001Z')]) {
    const refused = saves.snapshotFolder({ store: box.store, name });
    assert.equal(refused.ok, false, `refuses ${JSON.stringify(name)}`);
    assert.equal(refused.path, '');
  }
  const missing = saves.snapshotFolder({ store: box.store, name: '20250101T0000Z' });
  assert.equal(missing.ok, false);
  assert.equal(missing.path, '');
});

test('a flattened tree is refused everywhere it is read', () => {
  const box = sandbox();
  // A container directly under saves, with no slot directory above it.
  const flat = path.join(box.saves, MANUAL);
  fs.mkdirSync(path.join(flat, 'v1'), { recursive: true });
  fs.writeFileSync(path.join(flat, 'v1', '0'), 'x');

  const listed = saves.liveSaves({ saves: box.saves });
  assert.equal(listed.ok, false);
  assert.match(listed.message, /flattened tree/);
  const backed = saves.backup({ saves: box.saves, store: box.store, title: 'x' });
  assert.equal(backed.ok, false);
  assert.match(backed.message, /flattened tree/);
});

test('a store inside the saves tree, or a saves tree inside the store, is refused', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });

  const insideSaves = saves.backup({
    saves: box.saves,
    store: path.join(box.saves, 'store'),
    title: 'A Life',
  });
  assert.equal(insideSaves.ok, false);
  assert.match(insideSaves.message, /inside it/);

  const same = saves.restore({ saves: box.saves, store: box.saves, name: 'x' });
  assert.equal(same.ok, false);
  assert.match(same.message, /is the live saves folder or inside it/);

  const box2 = sandbox();
  const store = path.join(box2.root, 'store');
  const nested = path.join(store, 'saves');
  fs.mkdirSync(path.join(nested, '0000000000000001', 'cfg', MANUAL), { recursive: true });
  const other = saves.backup({ saves: nested, store, title: 'x' });
  assert.equal(other.ok, false);
  assert.match(other.message, /are inside the store/);
});

test('an empty store lists nothing and says so, without making one', () => {
  const box = sandbox();
  const listed = saves.backups({ store: box.store });
  assert.equal(listed.ok, true);
  assert.deepEqual(listed.snapshots, []);
  assert.match(listed.message, /Nothing has been backed up/);
  assert.equal(fs.existsSync(box.store), false);
});

test('the prefilled backup name is the latest save title and local saved time, with a now fallback', async () => {
  const { defaultBackupTitle, latestActiveSave } = await import('../src/save-list.mjs');
  const saved = new Date(2026, 11, 14, 14, 43, 10);
  const now = new Date(2026, 11, 15, 9, 5, 0);
  const save = {
    kind: 'manual',
    title: 'Building a Life',
    savedAt: Math.floor(saved.getTime() / 1000),
  };
  assert.equal(defaultBackupTitle(save, now), 'Building a Life — 2026-12-14 14:43');
  assert.equal(defaultBackupTitle({ title: 'A Life', savedAt: null }, now), 'A Life — 2026-12-15 09:05');
  assert.equal(defaultBackupTitle({ title: '', savedAt: 0 }, now), 'Save — 2026-12-15 09:05');
  assert.equal(defaultBackupTitle(null, now), 'Save — 2026-12-15 09:05');

  const containers = [
    { kind: 'manual', title: 'Older', savedAt: 100 },
    { kind: 'autosave', title: 'Newest', savedAt: 200 },
    { kind: 'player', title: 'Player', savedAt: 999 },
  ];
  assert.equal(latestActiveSave(containers).title, 'Newest');
});

test('backup refuses a duplicate title case-insensitively, writes nothing and releases the lock', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const first = saves.backup({ saves: box.saves, store: box.store, title: 'My Backup' });
  assert.equal(first.ok, true, first.message);
  const before = tree(box.store);
  fs.writeFileSync(path.join(box.saves, 'not-copied.txt'), 'new live data');

  const duplicate = saves.backup({ saves: box.saves, store: box.store, title: '  my   BACKUP  ' });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.exists, true);
  assert.equal(duplicate.name, first.name);
  assert.equal(duplicate.title, 'my BACKUP');
  assert.equal(duplicate.message, 'A backup named "my BACKUP" already exists.');
  assert.deepEqual(tree(box.store), before, 'the store is byte-identical after a refusal');
  assert.deepEqual(
    fs.readdirSync(box.store).filter((name) => name.startsWith('.')),
    [],
    'no lock or temporary folder is left behind',
  );
});

test('backup overwrite replaces only that snapshot in place and keeps its directory name', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });
  const first = saves.backup({ saves: box.saves, store: box.store, title: 'Alpha' });
  assert.equal(first.ok, true, first.message);
  const other = saves.backup({ saves: box.saves, store: box.store, title: 'Beta' });
  assert.equal(other.ok, true, other.message);
  const otherBefore = tree(path.join(box.store, other.name));
  const firstDir = path.join(box.store, first.name);
  const manifestFile = path.join(firstDir, 'manifest.txt');
  fs.writeFileSync(manifestFile,
    fs.readFileSync(manifestFile, 'utf8').replace(/^created: .*$/m, 'created: 20200102T0304Z'));
  const orderBefore = saves.backups({ store: box.store }).snapshots.map((snapshot) => snapshot.name);

  fs.writeFileSync(path.join(made.versionDir, '1'), 'played on');
  fs.writeFileSync(path.join(box.saves, 'marker.txt'), 'new tree');
  const overwritten = saves.backup({
    saves: box.saves,
    store: box.store,
    title: 'Alpha',
    overwrite: true,
  });
  assert.equal(overwritten.ok, true, overwritten.message);
  assert.equal(overwritten.name, first.name, 'the snapshot keeps its folder name');
  assert.match(overwritten.message, /Overwrote/);
  assert.equal(saves.verifySnapshot(firstDir, { hashes: true }).ok, true);
  assert.equal(saves.readManifest(firstDir).info.title, 'Alpha');
  assert.equal(saves.readManifest(firstDir).info.created, '20200102T0304Z',
    'the snapshot keeps its created stamp');
  assert.equal(fs.existsSync(path.join(firstDir, 'marker.txt')), true, 'the new tree is in place');
  assert.equal(
    fs.readFileSync(path.join(firstDir, '0000000000000001', 'cfg', MANUAL, 'v1', '1'), 'utf8'),
    'played on',
  );
  assert.deepEqual(tree(path.join(box.store, other.name)), otherBefore,
    'the other snapshot is byte-identical');
  const listed = saves.backups({ store: box.store }).snapshots;
  assert.deepEqual(listed.map((snapshot) => snapshot.name), orderBefore,
    'the list order is unchanged');
  const titled = listed.filter((snapshot) => snapshot.title.toLowerCase() === 'alpha');
  assert.equal(titled.length, 1, 'exactly one snapshot carries that title');
  assert.equal(titled[0].created, '20200102T0304Z',
    'the row still shows the original created stamp');
  assert.deepEqual(fs.readdirSync(box.store).filter((name) => name.startsWith('.')), [],
    'no lock or temporary folder is left behind');
});

test('backups counts save containers in a snapshot and reports the highest completion', () => {
  const box = sandbox();
  const source = path.join(box.root, 'source');
  const cfg = path.join(source, 'profile', 'xuid', 'cfg');
  const manualDir = path.join(cfg, 'SARC0000~abcdef0123456789');
  const autoDir = path.join(cfg, AUTOSAVE);
  const put = (dir, version, completion) => {
    fs.mkdirSync(path.join(dir, `v${version}`), { recursive: true });
    fs.writeFileSync(path.join(dir, `v${version}`, '0'), asav('x', { completion }));
    fs.writeFileSync(path.join(dir, `v${version}`, '1'), Buffer.from('blob'));
  };
  put(manualDir, 11, 17);
  put(autoDir, 270, 99); // an older version: only the numeric-highest vN counts
  put(autoDir, 281, 17.8);
  put(path.join(cfg, PLAYER), 1, 100);
  put(path.join(cfg, SETTINGS), 1, 100);

  const name = '20261214T1443Z';
  stageSnapshot(box, name, source);
  const listed = saves.backups({ store: box.store }).snapshots.find((item) => item.name === name);
  assert.equal(listed.valid, true, listed.why);
  assert.equal(listed.saves, 2);
  assert.ok(Math.abs(listed.maxCompletion - 17.8) < 0.001);
});

test('backups reports zero saves and no completion when a snapshot holds only Player and Settings', () => {
  const box = sandbox();
  const source = path.join(box.root, 'source');
  const cfg = path.join(source, 'profile', 'xuid', 'cfg');
  for (const [name, completion] of [[PLAYER, 60], [SETTINGS, 80]]) {
    const dir = path.join(cfg, name, 'v1');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '0'), asav('x', { completion }));
  }
  const name = '20261214T1443Z';
  stageSnapshot(box, name, source);
  const listed = saves.backups({ store: box.store }).snapshots.find((item) => item.name === name);
  assert.equal(listed.saves, 0);
  assert.equal(listed.maxCompletion, null);
});

test('backups leaves an unreadable 0 as a null completion without failing the list', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life', completion: 42.5 });
  stageSnapshot(box, '20261214T1443Z', box.saves);

  const source = path.join(box.root, 'bad-source');
  const badDir = path.join(source, 'profile', 'xuid', 'cfg', 'SARC0000~abcdef0123456789', 'v1');
  fs.mkdirSync(badDir, { recursive: true });
  fs.writeFileSync(path.join(badDir, '0'), Buffer.from('ASAV'));
  fs.writeFileSync(path.join(badDir, '1'), Buffer.from('blob'));
  stageSnapshot(box, '20261214T1444Z', source);

  const listed = saves.backups({ store: box.store });
  assert.equal(listed.ok, true, listed.message);
  assert.equal(listed.snapshots.length, 2);
  const good = listed.snapshots.find((item) => item.name === '20261214T1443Z');
  const bad = listed.snapshots.find((item) => item.name === '20261214T1444Z');
  assert.ok(Math.abs(good.maxCompletion - 42.5) < 0.001);
  assert.equal(bad.maxCompletion, null);
});

test('a legacy single-container snapshot reports one save and its completion', () => {
  const box = sandbox();
  const name = 'SARC0000~abcdef0123456789';
  const made = container(box, name, 11, { title: 'A Life', completion: 17 });
  const snapshot = '20260101T0001Z';
  stageSnapshot(box, snapshot, made.dir, { scope: `container=${name}` });
  const listed = saves.backups({ store: box.store }).snapshots.find((item) => item.name === snapshot);
  assert.equal(listed.legacy, true);
  assert.equal(listed.saves, 1);
  assert.equal(listed.maxCompletion, 17);
});

test('untitled and whitespace-only backups never collide with each other or old snapshots', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  stageSnapshot(box, '20260101T0001Z', box.saves);

  const first = saves.backup({ saves: box.saves, store: box.store });
  assert.equal(first.ok, true, first.message);
  const second = saves.backup({ saves: box.saves, store: box.store, title: '   ' });
  assert.equal(second.ok, true, second.message);
  const third = saves.backup({ saves: box.saves, store: box.store, title: '\n\t' });
  assert.equal(third.ok, true, third.message);
  assert.equal(new Set([first.name, second.name, third.name]).size, 3);
  const listed = saves.backups({ store: box.store }).snapshots;
  assert.equal(listed.length, 4);
  for (const snapshot of listed) assert.equal(snapshot.title, '');
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false);
});

test('renameBackup refuses another snapshot\'s title and accepts its own title', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const keep = '20260101T0001Z';
  const other = '20260102T0002Z';
  stageSnapshot(box, keep, box.saves, { title: 'Keep me' });
  stageSnapshot(box, other, box.saves, { title: 'Other' });
  const before = tree(box.store);

  const refused = saves.renameBackup({ store: box.store, name: other, title: '  keep   me ' });
  assert.equal(refused.ok, false);
  assert.equal(refused.exists, true);
  assert.equal(refused.name, keep);
  assert.equal(refused.message, 'A backup named "keep me" already exists.');
  assert.deepEqual(tree(box.store), before, 'both snapshots stay byte-identical');
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false, 'the lock is released');

  const own = saves.renameBackup({ store: box.store, name: keep, title: 'Keep me' });
  assert.equal(own.ok, true, own.message);
  assert.equal(saves.readManifest(path.join(box.store, keep)).info.title, 'Keep me');
  assert.equal(saves.readManifest(path.join(box.store, other)).info.title, 'Other');
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false);
});

test('a failed overwrite leaves the existing snapshot untouched and no temporary folders', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const first = saves.backup({ saves: box.saves, store: box.store, title: 'Alpha' });
  assert.equal(first.ok, true, first.message);
  const before = tree(box.store);

  const realCpSync = fs.cpSync;
  const stub = mock.method(fs, 'cpSync', (source, destination, options) => {
    if (String(destination).startsWith(box.store) &&
      path.basename(String(destination)).startsWith('.incoming-')) {
      throw new Error('disk full');
    }
    return realCpSync(source, destination, options);
  });
  let result;
  try {
    result = saves.backup({
      saves: box.saves,
      store: box.store,
      title: 'Alpha',
      overwrite: true,
    });
  } finally {
    stub.mock.restore();
  }
  assert.equal(result.ok, false);
  assert.match(result.message, /Could not back up/);
  assert.match(result.message, /disk full/);
  assert.deepEqual(tree(box.store), before, 'the old snapshot is unchanged');
  assert.deepEqual(fs.readdirSync(box.store).filter((name) => name.startsWith('.')), [],
    'no lock or temporary folder is left behind');
});

test('a failed swap during overwrite puts the old snapshot back and leaves no temporary folders', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const first = saves.backup({ saves: box.saves, store: box.store, title: 'Alpha' });
  assert.equal(first.ok, true, first.message);
  const target = path.join(box.store, first.name);
  const before = tree(target);
  const storeBefore = tree(box.store);

  const realRenameSync = fs.renameSync;
  const stub = mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(String(from)).startsWith('.incoming-') &&
      path.resolve(path.dirname(String(to))) === path.resolve(box.store) &&
      path.basename(String(to)) === first.name) {
      throw new Error('swap blocked');
    }
    return realRenameSync(from, to);
  });
  let result;
  try {
    result = saves.backup({
      saves: box.saves,
      store: box.store,
      title: 'Alpha',
      overwrite: true,
    });
  } finally {
    stub.mock.restore();
  }
  assert.equal(result.ok, false);
  assert.match(result.message, /Could not back up/);
  assert.match(result.message, /swap blocked/);
  assert.deepEqual(tree(target), before, 'the old snapshot is back under its original name');
  assert.deepEqual(tree(box.store), storeBefore, 'the store is byte-identical');
  assert.deepEqual(
    fs.readdirSync(box.store).filter((name) => name.startsWith('.incoming-') ||
      name.startsWith('.replaced-')),
    [],
    'no incoming or replaced folder is left behind',
  );
  const listed = saves.backups({ store: box.store });
  assert.equal(listed.ok, true, listed.message);
  assert.ok(listed.snapshots.some((snapshot) => snapshot.name === first.name),
    'backups() still lists the old snapshot');
});

test('an overwrite whose rollback also fails names the kept previous backup path', () => {
  const box = sandbox();
  container(box, MANUAL, 1, { title: 'A Life' });
  const first = saves.backup({ saves: box.saves, store: box.store, title: 'Alpha' });
  assert.equal(first.ok, true, first.message);
  const target = path.join(box.store, first.name);
  const before = tree(target);

  const realRenameSync = fs.renameSync;
  const stub = mock.method(fs, 'renameSync', (from, to) => {
    const source = path.basename(String(from));
    if ((source.startsWith('.incoming-') || source.startsWith('.replaced-')) &&
      path.resolve(path.dirname(String(to))) === path.resolve(box.store) &&
      path.basename(String(to)) === first.name) {
      throw new Error('rename refused');
    }
    return realRenameSync(from, to);
  });
  let result;
  try {
    result = saves.backup({
      saves: box.saves,
      store: box.store,
      title: 'Alpha',
      overwrite: true,
    });
  } finally {
    stub.mock.restore();
  }
  assert.equal(result.ok, false);
  assert.match(result.message, /Could not back up/);
  const replaced = fs.readdirSync(box.store).filter((name) => name.startsWith('.replaced-'));
  assert.equal(replaced.length, 1, 'the old snapshot is kept aside');
  const kept = path.join(box.store, replaced[0]);
  assert.equal(path.isAbsolute(kept), true);
  assert.ok(result.message.includes(kept), `message names ${kept}: ${result.message}`);
  assert.match(result.message, /previous backup is kept at/);
  assert.deepEqual(tree(kept), before, 'the kept copy is the whole old snapshot');
  assert.deepEqual(fs.readdirSync(box.store).filter((name) => name.startsWith('.incoming-')), [],
    'no incoming folder is left behind');
});
