'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('../electron/config');
const { askForGame } = require('../electron/game-pick');

function dump({ game = true, engine = true } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-dump-'));
  if (game) fs.writeFileSync(path.join(folder, 'game_scarlett_master.exe'), 'MZ');
  if (engine) {
    fs.mkdirSync(path.join(folder, 'zx'));
    fs.writeFileSync(path.join(folder, 'zx', 'ZX.exe'), 'MZ');
  }
  return folder;
}

// ---------------------------------------------------------------------------------------
// The path logic
// ---------------------------------------------------------------------------------------
test('the chosen executable names its folder', () => {
  const folder = dump();
  const file = path.join(folder, 'game_scarlett_master.exe');
  assert.deepEqual(config.gameDirFromExe(file), { ok: true, dir: folder, error: '' });
});

test('the name check ignores case, the way Windows does', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-case-'));
  const file = path.join(folder, 'Game_Scarlett_Master.EXE');
  fs.writeFileSync(file, 'MZ');
  const check = config.gameDirFromExe(file);
  assert.equal(check.ok, true);
  assert.equal(check.dir, folder);
});

test('another file is refused by name, and the message names the one wanted', () => {
  const folder = dump();
  const wrong = path.join(folder, 'victory.exe');
  fs.writeFileSync(wrong, 'MZ');
  const check = config.gameDirFromExe(wrong);
  assert.equal(check.ok, false);
  assert.equal(check.dir, '');
  assert.match(check.error, /not the game executable/);
  assert.match(check.error, /game_scarlett_master\.exe/);

  // An empty answer is not an error to show: the player cancelled.
  assert.equal(config.gameDirFromExe('').ok, false);
  assert.equal(config.gameDirFromExe('').error, 'No file was chosen.');
});

test('a file that is not there any more is refused', () => {
  const folder = dump();
  const gone = path.join(folder, 'sub', 'game_scarlett_master.exe');
  const check = config.gameDirFromExe(gone);
  assert.equal(check.ok, false);
  assert.match(check.error, /not there any more/);
});

test('a folder without zx\\ZX.exe is still a game folder: the engine download may be pending', () => {
  const folder = dump({ engine: false });
  const check = config.gameDirFromExe(path.join(folder, 'game_scarlett_master.exe'));
  assert.equal(check.ok, true);
  assert.equal(check.dir, folder);
  // Which is exactly what resolution does not need, and what Play does.
  assert.equal(config.hasGame(folder), true);
  assert.equal(config.hasExe(folder), false);

  const env = { ...process.env, ZEEX_HOME: folder };
  const where = config.paths(env);
  fs.writeFileSync(where.gameDirFile, `${folder}\n`);
  assert.deepEqual(config.resolveGameDir({ gameDir: '' }, env), { dir: folder, found: true });
});

// ---------------------------------------------------------------------------------------
// The ask loop
// ---------------------------------------------------------------------------------------
test('a file of another name is refused and the picker opens again', async () => {
  const folder = dump();
  const asked = [];
  const errors = [];
  const answers = [path.join(folder, 'not_the_game.exe'), path.join(folder, 'game_scarlett_master.exe')];
  fs.writeFileSync(answers[0], 'MZ');

  const result = await askForGame({
    openFile: async () => answers.shift() || '',
    inform: async (message) => { errors.push(message); asked.push(message); },
  });
  assert.equal(result.ok, true);
  assert.equal(result.dir, folder);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /not the game executable/);
});

test('cancelling the picker asks nothing further and is not an error', async () => {
  let calls = 0;
  const result = await askForGame({
    openFile: async () => { calls += 1; return ''; },
    inform: async () => { throw new Error('no refusal expected'); },
  });
  assert.deepEqual(result, { ok: false, dir: '', cancelled: true, error: '' });
  assert.equal(calls, 1);
});

test('the picker closing on a cancel after a refusal still ends cleanly', async () => {
  const folder = dump();
  const answers = [path.join(folder, 'zx', 'ZX.exe'), ''];
  let refusals = 0;
  const result = await askForGame({
    openFile: async () => answers.shift() || '',
    inform: async () => { refusals += 1; },
  });
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.equal(refusals, 1);
});
