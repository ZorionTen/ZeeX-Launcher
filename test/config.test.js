'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('../electron/config');

function home() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-config-'));
  return { env: { ...process.env, VICTORY_HOME: folder }, folder };
}

test('a first run gets every launcher.json field', () => {
  const { env } = home();
  const loaded = config.readConfig(env);
  assert.deepEqual(JSON.parse(JSON.stringify(loaded)), {
    gameDir: '',
    autoUpdate: true,
    customCommand: { enabled: false, command: '' },
    window: { width: 1000, height: 740 },
    heldOwned: false,
    heldHash: '',
    lastUpdateCheck: '',
    update: null,
  });
  assert.equal(loaded.window.x, undefined);
  assert.equal(loaded.window.y, undefined);
});

test('a broken launcher.json falls back to the defaults instead of throwing', () => {
  const { env, folder } = home();
  fs.writeFileSync(path.join(folder, 'launcher.json'), '{ nope');
  assert.equal(config.readConfig(env).window.width, 1000);
});

test('launcher.json keeps the folder it was given, and panel.ini is a fallback only', () => {
  const { env, folder } = home();
  fs.writeFileSync(path.join(folder, 'panel.ini'), '[panel]\r\ngame_dir=D:\\Games\\GTA6\r\n');
  assert.equal(config.readConfig(env).gameDir, '');

  const loaded = config.readConfig(env);
  loaded.gameDir = 'E:\\Elsewhere';
  config.writeConfig(loaded, env);
  assert.equal(config.readConfig(env).gameDir, 'E:\\Elsewhere');
});

test('the window geometry is clamped to a sane minimum', () => {
  const normalized = config.normalizeConfig({
    window: { width: 10, height: 10, x: 5, y: 7 },
    customCommand: { enabled: 'yes', command: 42 },
  });
  assert.equal(normalized.window.width, 900);
  assert.equal(normalized.window.height, 640);
  assert.equal(normalized.customCommand.enabled, true);
  assert.equal(normalized.customCommand.command, '');
});

test('the game folder resolves from config, then game-dir.txt, then panel.ini, then nothing', () => {
  const { env, folder } = home();
  const first = path.join(folder, 'one');
  const second = path.join(folder, 'two');
  const third = path.join(folder, 'three');
  for (const dir of [first, second, third]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'ZX.exe'), 'MZ');
  }
  fs.writeFileSync(path.join(folder, 'game-dir.txt'), `${second}\r\n`);

  assert.equal(config.resolveGameDir({ gameDir: '' }, env).dir, second);
  assert.equal(config.resolveGameDir({ gameDir: first }, env).dir, first);
  assert.equal(config.resolveGameDir({ gameDir: path.join(folder, 'missing') }, env).dir, second);

  fs.unlinkSync(path.join(folder, 'game-dir.txt'));
  fs.writeFileSync(path.join(folder, 'panel.ini'), `[panel]\r\ngame_dir=${third}\r\n`);
  assert.equal(config.resolveGameDir({ gameDir: '' }, env).dir, third);

  fs.unlinkSync(path.join(folder, 'panel.ini'));
  assert.deepEqual(config.resolveGameDir({ gameDir: '' }, env), { dir: '', found: false });
});

test('a chosen folder is also written to game-dir.txt for other tools', () => {
  const { env, folder } = home();
  config.writeGameDirFile('D:\\Games\\GTA6', env);
  assert.equal(fs.readFileSync(path.join(folder, 'game-dir.txt'), 'utf8'), 'D:\\Games\\GTA6\n');
  assert.equal(config.readGameDirFile(path.join(folder, 'game-dir.txt')), 'D:\\Games\\GTA6');
});

test('paths follow VICTORY_HOME and otherwise live under LOCALAPPDATA', () => {
  const named = config.paths({ VICTORY_HOME: 'C:\\moved\\victory' });
  assert.equal(named.settingsFile, path.join('C:\\moved\\victory', 'victory-settings.txt'));

  const plain = config.paths({ LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local' });
  assert.equal(plain.configFile, path.join('C:\\Users\\p\\AppData\\Local', 'victory', 'launcher.json'));
});
