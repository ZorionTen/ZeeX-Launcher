'use strict';

// The accelerated upscaler: a component row is launcher state, so Play copies a payload into
// <game>\zx\ (or takes it out again) instead of setting a variable. Every path here is a temp
// directory, and every failure is a return value - never a throw, because the launch continues.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const component = require('../electron/component');

const NAMES = ['dxgi.dll', 'dlssg_sm86.ini', 'dlssg_sm86'];
const RECEIPT = '.zeex-upscaler.json';

// A game folder and a launcher home, both empty, with a payload in the home.
function sandbox({ payload = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-component-'));
  const gameDir = path.join(root, 'game');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(gameDir, 'zx'), { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  if (payload) {
    const from = component.payloadDir(home);
    fs.mkdirSync(path.join(from, 'dlssg_sm86', 'backend'), { recursive: true });
    fs.writeFileSync(path.join(from, 'dxgi.dll'), 'proxy');
    fs.writeFileSync(path.join(from, 'dlssg_sm86.ini'), 'kernels');
    fs.writeFileSync(path.join(from, 'dlssg_sm86', 'kernel.bin'), 'kernel');
    // The small file that identifies the folder, so adoption can check it without hashing a tree.
    fs.writeFileSync(path.join(from, 'dlssg_sm86', 'backend', 'sm86_backend.dll'), 'backend');
  }
  return { root, gameDir, home, zx: path.join(gameDir, 'zx') };
}

const receiptFile = (box) => path.join(box.zx, RECEIPT);
const receipt = (box) => JSON.parse(fs.readFileSync(receiptFile(box), 'utf8'));
const listZx = (box) => fs.readdirSync(box.zx).sort();

test('the payload folder and the component list are what the install reads', () => {
  assert.equal(component.payloadDir('C:\\home'), path.join('C:\\home', 'upscaler'));
  assert.deepEqual(component.COMPONENTS.upscaler, {
    files: ['dxgi.dll', 'dlssg_sm86.ini'],
    dirs: ['dlssg_sm86'],
  });
});

test('on copies the files and the folder, and records what it installed', () => {
  const box = sandbox();
  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.equal(result.error, null);
  assert.deepEqual(listZx(box), ['.zeex-upscaler.json', 'dlssg_sm86', 'dlssg_sm86.ini', 'dxgi.dll']);
  assert.equal(fs.readFileSync(path.join(box.zx, 'dxgi.dll'), 'utf8'), 'proxy');
  assert.equal(fs.readFileSync(path.join(box.zx, 'dlssg_sm86.ini'), 'utf8'), 'kernels');
  assert.equal(fs.readFileSync(path.join(box.zx, 'dlssg_sm86', 'kernel.bin'), 'utf8'), 'kernel');
  assert.deepEqual(receipt(box), { component: 'upscaler', files: NAMES });
  assert.match(result.notes.join(' '), /Installed dxgi\.dll, dlssg_sm86\.ini, dlssg_sm86 into/);
  assert.equal(component.state(box.gameDir), 'installed');
});

test('a second on is a no-op: nothing is rewritten and nothing is said', () => {
  const box = sandbox();
  component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  const before = fs.statSync(path.join(box.zx, 'dxgi.dll')).mtimeMs;
  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.equal(result.error, null);
  assert.deepEqual(result.notes, []);
  assert.equal(fs.statSync(path.join(box.zx, 'dxgi.dll')).mtimeMs, before);
});

test('a missing payload is named, and the game folder is left untouched', () => {
  const box = sandbox({ payload: false });
  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.deepEqual(result.notes, []);
  assert.match(result.error, /not in /);
  assert.match(result.error, /upscaler/);
  assert.match(result.error, /unaccelerated/);
  assert.deepEqual(listZx(box), []);
});

// The payload already in place is not somebody else's: an earlier manual install of this same
// payload, or a copy a crash left half done, is adopted and completed.
test('a payload already in place is adopted, the receipt written and the gaps filled', () => {
  const box = sandbox();
  const from = component.payloadDir(box.home);
  // The two files were copied by hand before this launcher existed; the folder was not.
  fs.copyFileSync(path.join(from, 'dxgi.dll'), path.join(box.zx, 'dxgi.dll'));
  fs.copyFileSync(path.join(from, 'dlssg_sm86.ini'), path.join(box.zx, 'dlssg_sm86.ini'));
  assert.equal(fs.existsSync(receiptFile(box)), false);

  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.equal(result.error, null);
  assert.match(result.notes.join(' '), /Installed/);
  assert.deepEqual(receipt(box), { component: 'upscaler', files: NAMES });
  assert.deepEqual(listZx(box), ['.zeex-upscaler.json', 'dlssg_sm86', 'dlssg_sm86.ini', 'dxgi.dll']);
  assert.equal(fs.readFileSync(path.join(box.zx, 'dlssg_sm86', 'kernel.bin'), 'utf8'), 'kernel');
  assert.equal(component.state(box.gameDir), 'installed');
});

test('an interrupted copy finishes on the next run and writes the receipt', () => {
  const box = sandbox();
  // A crash between copies: the proxy landed, nothing else did, and there is no receipt.
  fs.copyFileSync(path.join(component.payloadDir(box.home), 'dxgi.dll'),
    path.join(box.zx, 'dxgi.dll'));
  assert.equal(fs.existsSync(receiptFile(box)), false);
  assert.equal(component.state(box.gameDir), 'partial');

  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.equal(result.error, null);
  assert.deepEqual(listZx(box), ['.zeex-upscaler.json', 'dlssg_sm86', 'dlssg_sm86.ini', 'dxgi.dll']);
  assert.deepEqual(receipt(box), { component: 'upscaler', files: NAMES });
  assert.equal(component.state(box.gameDir), 'installed');
});

test('a dxgi.dll that is not the payload copy is never overwritten, and is named', () => {
  const box = sandbox();
  fs.writeFileSync(path.join(box.zx, 'dxgi.dll'), 'someone else');
  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.equal(result.notes.length, 0);
  assert.match(result.error, /dxgi\.dll/);
  assert.match(result.error, /something else/);
  assert.equal(fs.readFileSync(path.join(box.zx, 'dxgi.dll'), 'utf8'), 'someone else');
  // Only the foreign file is there: no payload file, no folder, no receipt.
  assert.deepEqual(listZx(box), ['dxgi.dll']);
});

test('a folder of the payload name that is not the payload copy is named and left alone', () => {
  const box = sandbox();
  // Same name, its own backend: the marker is what tells them apart.
  fs.mkdirSync(path.join(box.zx, 'dlssg_sm86', 'backend'), { recursive: true });
  fs.writeFileSync(path.join(box.zx, 'dlssg_sm86', 'backend', 'sm86_backend.dll'), 'other backend');

  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.equal(result.notes.length, 0);
  assert.match(result.error, /dlssg_sm86/);
  assert.match(result.error, /something else/);
  assert.equal(
    fs.readFileSync(path.join(box.zx, 'dlssg_sm86', 'backend', 'sm86_backend.dll'), 'utf8'),
    'other backend');
  assert.deepEqual(listZx(box), ['dlssg_sm86']);
});

test('a component id this build does not have is skipped with a note, never a throw', () => {
  const box = sandbox();
  const on = component.sync({
    gameDir: box.gameDir, home: box.home, enabled: true, id: 'not-a-component',
  });
  assert.equal(on.error, null);
  assert.equal(on.notes.length, 1);
  assert.match(on.notes[0], /not-a-component/);
  assert.deepEqual(listZx(box), []);

  const off = component.sync({
    gameDir: box.gameDir, home: box.home, enabled: false, id: 'not-a-component',
  });
  assert.equal(off.error, null);
  assert.match(off.notes[0], /not-a-component/);
  assert.deepEqual(listZx(box), []);
});

test('off removes exactly what the receipt names, and nothing else', () => {
  const box = sandbox();
  component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  // Things that are not the launcher's: the engine's exe and a folder with the payload's name.
  fs.writeFileSync(path.join(box.zx, 'ZX.exe'), 'engine');
  fs.writeFileSync(path.join(box.zx, 'player.txt'), 'mine');
  const receiptNow = receipt(box);
  receiptNow.files = ['dxgi.dll', 'dlssg_sm86.ini'];
  fs.writeFileSync(receiptFile(box), JSON.stringify(receiptNow));

  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: false });
  assert.equal(result.error, null);
  // The folder the receipt does not mention stays: it is not the launcher's to delete.
  assert.deepEqual(listZx(box), ['ZX.exe', 'dlssg_sm86', 'player.txt']);
  assert.equal(fs.existsSync(receiptFile(box)), false);
  assert.match(result.notes.join(' '), /Removed dxgi\.dll, dlssg_sm86\.ini from/);
  // The unmentioned folder is still there, so the install is no longer complete.
  assert.equal(component.state(box.gameDir), 'partial');
});

test('off after an install the launcher did not record still removes the three names', () => {
  const box = sandbox();
  const from = component.payloadDir(box.home);
  fs.cpSync(from, box.zx, { recursive: true });
  fs.writeFileSync(path.join(box.zx, 'ZX.exe'), 'engine');
  assert.equal(fs.existsSync(receiptFile(box)), false);

  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: false });
  assert.equal(result.error, null);
  assert.deepEqual(listZx(box), ['ZX.exe']);
  assert.match(result.notes.join(' '), /Removed dxgi\.dll, dlssg_sm86\.ini, dlssg_sm86 from/);
  assert.match(result.notes.join(' '), /no record of the install/);
});

test('off with nothing installed says nothing and touches nothing', () => {
  const box = sandbox();
  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: false });
  assert.deepEqual(result, { notes: [], error: null });
  assert.deepEqual(listZx(box), []);
});

test('state reports absent, partial and installed', () => {
  const box = sandbox();
  assert.equal(component.state(box.gameDir), 'absent');

  // A folder of the payload's name on its own is a partial install.
  fs.mkdirSync(path.join(box.zx, 'dlssg_sm86'));
  assert.equal(component.state(box.gameDir), 'partial');

  fs.rmSync(path.join(box.zx, 'dlssg_sm86'), { recursive: true, force: true });
  component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.equal(component.state(box.gameDir), 'installed');

  // Every name present but no receipt: the install is not the launcher's record, so it is partial.
  fs.unlinkSync(receiptFile(box));
  assert.equal(component.state(box.gameDir), 'partial');
});

test('a component that cannot be installed never throws: the path is in the error', () => {
  // A payload entry that is not there is a failure the copy reports, with both paths in it.
  const box = sandbox();
  fs.unlinkSync(path.join(component.payloadDir(box.home), 'dlssg_sm86.ini'));
  const result = component.sync({ gameDir: box.gameDir, home: box.home, enabled: true });
  assert.match(result.error, /dlssg_sm86\.ini/);
  assert.equal(fs.existsSync(receiptFile(box)), false);
});
