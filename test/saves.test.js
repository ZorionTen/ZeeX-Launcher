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

// Every sandbox this file made, removed when the last test is done.
const made = [];

function sandbox() {
  fs.mkdirSync(BASE, { recursive: true });
  const root = fs.mkdtempSync(path.join(BASE, 'zeex-saves-'));
  made.push(root);
  return {
    root,
    saves: path.join(root, 'larp', 'data', 'TITLE1', 'saves'),
    store: path.join(root, 'victory', 'save-safe'),
  };
}

test.after(() => {
  for (const root of made) fs.rmSync(root, { recursive: true, force: true });
});

// A container's `0`: the ASAV magic, then the display title as UTF-16LE.
function asav(title) {
  const header = Buffer.alloc(0x20);
  header.write('ASAV', 0, 'latin1');
  const text = Buffer.from(`${title}\u0000`, 'utf16le');
  return Buffer.concat([header, text, Buffer.alloc(0x20)]);
}

// One container with one version: the slot files the game writes.
function container(box, name, version, { title = '' } = {}) {
  const dir = path.join(box.saves, '0000000000000001', 'cfg', name);
  const versionDir = path.join(dir, `v${version}`);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(versionDir, '0'), title ? asav(title) : Buffer.from('plain'));
  fs.writeFileSync(path.join(versionDir, '1'), Buffer.from(`blob ${name} v${version}`));
  fs.writeFileSync(path.join(versionDir, 'manifest'), Buffer.from('{"slot":1}'));
  return { dir, versionDir };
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

test('saves:list reads a container: ASAV title, kind, newest version, bytes and time', () => {
  const box = sandbox();
  container(box, AUTOSAVE, 2, { title: '(Autosave) Building a Life' });
  container(box, MANUAL, 1, { title: 'A Life' });
  // An older version beside the newest one: the list shows the newest only.
  fs.mkdirSync(path.join(box.saves, '0000000000000001', 'cfg', AUTOSAVE, 'v1'));
  fs.writeFileSync(path.join(box.saves, '0000000000000001', 'cfg', AUTOSAVE, 'v1', '0'), 'old');

  const listed = saves.liveSaves({ saves: box.saves, running: () => false });
  assert.equal(listed.ok, true, listed.message);
  const autosave = listed.containers.find((item) => item.name === AUTOSAVE);
  assert.equal(autosave.kind, 'autosave');
  assert.equal(autosave.version, 2);
  assert.equal(autosave.title, '(Autosave) Building a Life');
  assert.ok(autosave.bytes > 0);
  assert.match(autosave.modified, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.equal(autosave.dir, path.join(box.saves, '0000000000000001', 'cfg', AUTOSAVE));
  const manual = listed.containers.find((item) => item.name === MANUAL);
  assert.equal(manual.kind, 'manual');
  assert.equal(manual.title, 'A Life');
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
  const treeDir = path.join(box.store, treeName);
  fs.cpSync(box.saves, treeDir, { recursive: true });
  saves.writeManifest(treeDir, { source: box.saves, created: treeName });
  assert.equal(saves.verifySnapshot(treeDir, { hashes: true }).ok, true);
  const listed = saves.backups({ store: box.store });
  assert.equal(listed.snapshots.find((item) => item.name === treeName).valid, true);

  fs.writeFileSync(path.join(player.versionDir, '1'), 'changed');
  const restoredTree = saves.restore({ saves: box.saves, store: box.store, name: treeName, scope: 'tree' });
  assert.equal(restoredTree.ok, true, restoredTree.message);
  assert.deepEqual(tree(box.saves), original, 'Player and Settings came back with the whole tree');

  // A per-container snapshot made earlier for Player verifies and restores in place too.
  const backed = saves.backup({ saves: box.saves, store: box.store, dir: player.dir });
  assert.equal(backed.ok, true, backed.message);
  assert.equal(saves.verifySnapshot(path.join(box.store, backed.name), { hashes: true }).ok, true);
  fs.writeFileSync(path.join(player.versionDir, '1'), 'changed again');
  const restoredOne = saves.restore({
    saves: box.saves,
    store: box.store,
    name: backed.name,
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

test('a container snapshot writes the shell tool\'s manifest layout, with a scope line', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  const result = saves.backup({ saves: box.saves, store: box.store, dir: made.dir });
  assert.equal(result.ok, true, result.message);
  assert.equal(result.name, fs.readdirSync(box.store).find((name) => /^\d/.test(name)));

  const text = fs.readFileSync(path.join(box.store, result.name, 'manifest.txt'), 'utf8');
  assert.ok(text.endsWith('\n'));
  assert.ok(!text.endsWith('\n\n'), 'one trailing newline, no blank line');
  const lines = text.split('\n').slice(0, -1);
  assert.match(lines[0], /^source: /);
  assert.match(lines[1], /^created: \d{8}T\d{4}Z$/);
  assert.match(lines[2], /^files: \d+$/);
  assert.match(lines[3], /^bytes: \d+$/);
  assert.equal(lines[4], `scope: container=${MANUAL}`);
  const hashes = lines.slice(5);
  assert.equal(hashes.length, Number(lines[2].slice('files: '.length)));
  for (const line of hashes) assert.match(line, /^[0-9a-f]{64} {2}\S/);
  const paths = hashes.map((line) => line.slice(66));
  assert.deepEqual(paths, [...paths].sort(), 'hash lines are sorted by relative path');
  assert.ok(paths.includes('v1/0'));
  assert.ok(!paths.includes('manifest.txt'), 'the store manifest is never hashed');
  assert.equal(text.includes('manifest.txt'), false);
});

test('a tree manifest is byte-identical to the shell tool\'s layout', () => {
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
});

test('a container restore round-trips the bytes and leaves every other container untouched', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  const other = container(box, OTHER, 1, { title: 'Other' });
  const before = tree(made.versionDir);
  const otherBefore = tree(other.versionDir);

  const backup = saves.backup({ saves: box.saves, store: box.store, dir: made.dir });
  assert.equal(backup.ok, true, backup.message);
  fs.writeFileSync(path.join(made.versionDir, '1'), 'played on');

  const result = saves.restore({
    saves: box.saves,
    store: box.store,
    name: backup.name,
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
  // A tree snapshot made by hand, in the shell tool's own layout: the whole saves tree.
  const name = '20260101T0000Z';
  const dir = path.join(box.store, name);
  fs.cpSync(box.saves, dir, { recursive: true });
  saves.writeManifest(dir, { source: box.saves, created: name });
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

test('a snapshot whose bytes changed is refused, and nothing is restored', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  const backup = saves.backup({ saves: box.saves, store: box.store, dir: made.dir });
  const before = tree(box.saves);
  const blob = path.join(box.store, backup.name, 'v1', '1');
  const bytes = fs.readFileSync(blob);
  bytes[0] = bytes[0] === 0x41 ? 0x42 : 0x41;
  fs.writeFileSync(blob, bytes);

  const result = saves.restore({ saves: box.saves, store: box.store, name: backup.name });
  assert.equal(result.ok, false);
  assert.match(result.message, /not a usable snapshot/);
  assert.match(result.message, /hash differs: v1\/1/);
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

test('the autosave container is deleted whole, every version: no copy is kept', () => {
  const box = sandbox();
  const auto = container(box, AUTOSAVE, 2, { title: '(Autosave) A Life' });
  const manual = container(box, MANUAL, 1, { title: 'A Life' });
  const old = path.join(auto.dir, 'v1');
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, '0'), 'older autosave');
  const manualBefore = tree(manual.dir);

  const result = saves.deleteAutosave({ saves: box.saves });
  assert.equal(result.ok, true, result.message);
  assert.match(result.message, /cannot be undone/);
  assert.equal(fs.existsSync(auto.dir), false, 'the whole container, every version, is gone');
  assert.equal(fs.existsSync(auto.versionDir), false);
  assert.equal(fs.existsSync(old), false, 'the older version is gone too, not promoted back');
  assert.deepEqual(tree(manual.dir), manualBefore, 'no other container is touched');
  assert.equal(fs.existsSync(box.store), false, 'nothing was copied into the store');
});

test('the autosave is refused by backup and restore, only delete is allowed', () => {
  const box = sandbox();
  const auto = container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });

  const backed = saves.backup({ saves: box.saves, store: box.store, dir: auto.dir });
  assert.equal(backed.ok, false);
  assert.match(backed.message, /the autosave can only be deleted/i);
  assert.equal(fs.existsSync(box.store), false, 'nothing was written to the store');

  const shortScope = saves.restore({
    saves: box.saves,
    store: box.store,
    name: 'x',
    scope: 'container=SARC0015',
  });
  assert.equal(shortScope.ok, false);
  assert.match(shortScope.message, /the autosave can only be deleted/i);
  assert.equal(fs.existsSync(box.store), false);

  // A snapshot whose own manifest names the autosave is refused even with no scope asked.
  const name = '20260101T0000Z';
  const snapshot = path.join(box.store, name);
  fs.cpSync(auto.dir, snapshot, { recursive: true });
  saves.writeManifest(snapshot, { source: auto.dir, created: name, scope: `container=${AUTOSAVE}` });
  const fromManifest = saves.restore({ saves: box.saves, store: box.store, name });
  assert.equal(fromManifest.ok, false);
  assert.match(fromManifest.message, /the autosave can only be deleted/i);
  assert.equal(fs.existsSync(auto.versionDir), true, 'the autosave is still in the live tree');
});

test('a failed pre-restore snapshot leaves the live tree untouched and reports it', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  const backup = saves.backup({ saves: box.saves, store: box.store, dir: made.dir });
  assert.equal(backup.ok, true, backup.message);
  fs.writeFileSync(path.join(made.versionDir, '1'), 'played on');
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
      scope: `container=${MANUAL}`,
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
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  const backup = saves.backup({ saves: box.saves, store: box.store, dir: made.dir });
  assert.equal(backup.ok, true, backup.message);
  fs.writeFileSync(path.join(made.versionDir, '1'), 'played on');
  const before = tree(box.saves);
  const stage = path.join(path.dirname(made.dir), `.${path.basename(made.dir)}.incoming-${process.pid}`);

  const realRename = fs.renameSync;
  let failed = 0;
  const stub = mock.method(fs, 'renameSync', (from, to) => {
    if (from === stage && to === made.dir) {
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
      scope: `container=${MANUAL}`,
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
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  container(box, AUTOSAVE, 1, { title: '(Autosave) A Life' });
  const backup = saves.backup({ saves: box.saves, store: box.store, dir: made.dir });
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
    saves.backup({ saves: box.saves, store: box.store, dir: made.dir, running }),
    saves.restore({
      saves: box.saves,
      store: box.store,
      name: backup.name,
      scope: `container=${MANUAL}`,
      running,
    }),
    saves.deleteAutosave({ saves: box.saves, running }),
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
  assert.equal(saves.backup({ saves: box.saves, store: box.store, dir: made.dir, running }).ok, false);
  assert.equal(saves.restore({ saves: box.saves, store: box.store, name: 'x', running }).ok, false);
  assert.equal(saves.deleteAutosave({ saves: box.saves, running }).ok, false);
  // A guard that cannot run is a closed gate, not an open one.
  assert.equal(saves.liveSaves({ saves: box.saves, running: () => { throw new Error('no'); } }).ok, false);
  assert.equal(fs.existsSync(made.versionDir), true);
});

test('the store lock is a shared directory: a second writer refuses, a stale one is broken', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });
  fs.mkdirSync(path.join(box.store, '.lock'), { recursive: true });
  fs.writeFileSync(path.join(box.store, '.lock', 'pid'), '999999\n');

  const refused = saves.backup({ saves: box.saves, store: box.store, dir: made.dir });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /\.lock is held/);
  assert.match(refused.message, /pid 999999/);
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), true, 'the held lock is left alone');

  const old = new Date(Date.now() - 20 * 60 * 1000);
  fs.utimesSync(path.join(box.store, '.lock'), old, old);
  const broken = saves.backup({ saves: box.saves, store: box.store, dir: made.dir });
  assert.equal(broken.ok, true, broken.message);
  assert.match(broken.message, /stale/);
  assert.match(broken.message, /was broken/);
  assert.equal(fs.existsSync(path.join(box.store, '.lock')), false, 'the lock is released after the write');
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
  const backed = saves.backup({ saves: box.saves, store: box.store, dir: flat });
  assert.equal(backed.ok, false);
  assert.match(backed.message, /flattened tree/);
  assert.equal(saves.deleteAutosave({ saves: box.saves }).ok, false);
});

test('a store inside the saves tree, or a saves tree inside the store, is refused', () => {
  const box = sandbox();
  const made = container(box, MANUAL, 1, { title: 'A Life' });

  const insideSaves = saves.backup({
    saves: box.saves,
    store: path.join(box.saves, 'store'),
    dir: made.dir,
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
  const other = saves.backup({ saves: nested, store, dir: MANUAL });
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
