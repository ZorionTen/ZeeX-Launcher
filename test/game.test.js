'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const game = require('../electron/game');

const GAME_DIR = 'C:\\Games\\GTA6';

test('the normal launch is ZX.exe play with two pipeline workers', () => {
  const spec = game.launchSpec({ gameDir: GAME_DIR, customCommand: null });
  assert.equal(spec.file, path.join(GAME_DIR, 'ZX.exe'));
  assert.deepEqual(spec.args, ['play', '--set', 'DARNER_PIPELINE_WORKERS=2']);
  assert.equal(spec.cwd, GAME_DIR);
  assert.equal(spec.kind, 'game');
});

test('the game is not detached: a console-subsystem child would get its own black window', () => {
  const spec = game.launchSpec({ gameDir: GAME_DIR, customCommand: null });
  // Windows maps detached to DETACHED_PROCESS, which gives ZX.exe a console window and ignores
  // windowsHide. The child is not killed with its parent without it.
  assert.equal(spec.detached, false);
  assert.equal(spec.windowsHide, true);
  assert.equal(spec.stdio, 'ignore');

  // The custom command is started the same way.
  const custom = game.launchSpec({
    gameDir: GAME_DIR,
    customCommand: { enabled: true, command: 'start.bat' },
  });
  assert.equal(custom.detached, false);
  assert.equal(custom.windowsHide, true);
  assert.equal(custom.stdio, 'ignore');
});

test('the child environment adds no home and no NVIDIA folder: only the update check is off', () => {
  const spec = game.launchSpec({ gameDir: GAME_DIR, customCommand: null });
  assert.deepEqual(game.engineEnv(), { DARNER_UPDATE_CHECK: '0' });

  // A DARNER_HOME the launcher set itself reads as "the player chose this folder" to the engine,
  // which then skips its own carry-over from the earlier build's settings.
  assert.equal(Object.prototype.hasOwnProperty.call(spec.env, 'DARNER_HOME'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(spec.env, 'DARNER_STREAMLINE_DIR'), false);
  assert.equal(spec.env.DARNER_UPDATE_CHECK, '0');

  // The rest of the environment is handed on unchanged (LOCALAPPDATA and the like), and a
  // DARNER_HOME the player set is not touched either.
  assert.equal(spec.env.PATH, process.env.PATH);
  const playerHome = game.launchSpec({
    gameDir: GAME_DIR,
    customCommand: null,
    env: { DARNER_HOME: 'D:\\moved\\darner' },
  });
  assert.equal(playerHome.env.DARNER_HOME, 'D:\\moved\\darner');
});

test('a custom command replaces the ZX.exe line but keeps the same environment', () => {
  const spec = game.launchSpec({
    gameDir: GAME_DIR,
    customCommand: { enabled: true, command: 'start.bat --windowed' },
  });
  assert.equal(spec.file, 'cmd.exe');
  assert.deepEqual(spec.args, ['/c', 'start.bat --windowed']);
  assert.equal(spec.cwd, GAME_DIR);
  assert.equal(spec.kind, 'command');
  assert.equal(spec.env.DARNER_UPDATE_CHECK, '0');

  // An empty command is no command: the normal launch, not `cmd.exe /c ""`.
  const empty = game.launchSpec({
    gameDir: GAME_DIR,
    customCommand: { enabled: true, command: '  ' },
  });
  assert.equal(empty.kind, 'game');
});
