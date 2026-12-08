'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const config = require('../electron/config');

function home() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-config-'));
  const local = path.join(folder, 'appdata');
  return {
    env: { ...process.env, ZEEX_HOME: folder, LOCALAPPDATA: local },
    folder,
    legacy: path.join(local, 'victory'),
  };
}

// A game folder: the title, and (unless asked otherwise) the engine under zx\.
function gameFolder({ engine = true } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-game-'));
  fs.writeFileSync(path.join(folder, 'game_scarlett_master.exe'), 'MZ');
  if (engine) {
    fs.mkdirSync(path.join(folder, 'zx'));
    fs.writeFileSync(path.join(folder, 'zx', 'ZX.exe'), 'MZ');
  }
  return folder;
}

test('a first run gets every launcher.json field, and no engine rows', () => {
  const { env } = home();
  const loaded = config.readConfig(env);
  assert.deepEqual(JSON.parse(JSON.stringify(loaded)), {
    gameDir: '',
    autoUpdate: true,
    developer: false,
    customCommand: { enabled: false, command: '' },
    window: { width: 1000, height: 740 },
    engine: {},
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

test('the engine rows are kept as strings, and only under usable keys', () => {
  const normalized = config.normalizeConfig({
    engine: {
      console: 'series-x',
      LARP_RESOLUTION: '2560x1440',
      LARP_FRAME_RATE: 60,
      'two words': 'x',
      '9bad': 'x',
    },
  });
  assert.deepEqual(normalized.engine, {
    console: 'series-x',
    LARP_RESOLUTION: '2560x1440',
    LARP_FRAME_RATE: '60',
  });
  assert.deepEqual(config.normalizeConfig({ engine: 'nope' }).engine, {});
  assert.deepEqual(config.normalizeConfig({ engine: ['LARP_X'] }).engine, {});
});

test('the game folder resolves from config, then game-dir.txt, then panel.ini, then nothing', () => {
  const { env, folder, legacy } = home();
  const first = gameFolder();
  const second = gameFolder();
  const third = gameFolder();
  fs.writeFileSync(path.join(folder, 'game-dir.txt'), `${second}\r\n`);

  assert.equal(config.resolveGameDir({ gameDir: '' }, env).dir, second);
  assert.equal(config.resolveGameDir({ gameDir: first }, env).dir, first);
  assert.equal(config.resolveGameDir({ gameDir: path.join(folder, 'missing') }, env).dir, second);

  fs.unlinkSync(path.join(folder, 'game-dir.txt'));
  assert.equal(config.resolveGameDir({ gameDir: '' }, env).dir, '');
  fs.mkdirSync(legacy, { recursive: true });
  fs.writeFileSync(path.join(legacy, 'panel.ini'), `[panel]\r\ngame_dir=${third}\r\n`);
  assert.equal(config.resolveGameDir({ gameDir: '' }, env).dir, third);

  fs.unlinkSync(path.join(legacy, 'panel.ini'));
  assert.deepEqual(config.resolveGameDir({ gameDir: '' }, env), { dir: '', found: false });
});

test('the game folder is carried over from the folder the earlier build kept', () => {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-local-'));
  const env = { ...process.env, LOCALAPPDATA: local };
  delete env.ZEEX_HOME;
  const game = gameFolder();

  // Nothing new yet: the earlier build's launcher.json names the folder.
  fs.mkdirSync(path.join(local, 'victory'), { recursive: true });
  fs.writeFileSync(path.join(local, 'victory', 'launcher.json'), JSON.stringify({ gameDir: game }));
  assert.deepEqual(config.resolveGameDir({ gameDir: '' }, env), { dir: game, found: true });

  // And its game-dir.txt does too, when its launcher.json has nothing usable.
  fs.writeFileSync(path.join(local, 'victory', 'launcher.json'), '{ nope');
  fs.writeFileSync(path.join(local, 'victory', 'game-dir.txt'), `${game}\r\n`);
  assert.deepEqual(config.resolveGameDir({ gameDir: '' }, env), { dir: game, found: true });

  // The new folder wins once it names one.
  const elsewhere = gameFolder();
  fs.mkdirSync(path.join(local, 'darner'), { recursive: true });
  fs.writeFileSync(path.join(local, 'darner', 'game-dir.txt'), `${elsewhere}\r\n`);
  assert.deepEqual(config.resolveGameDir({ gameDir: '' }, env), { dir: elsewhere, found: true });
});

test('a chosen folder is also written to game-dir.txt for other tools', () => {
  const { env, folder } = home();
  config.writeGameDirFile('D:\\Games\\GTA6', env);
  assert.equal(fs.readFileSync(path.join(folder, 'game-dir.txt'), 'utf8'), 'D:\\Games\\GTA6\n');
  assert.equal(config.readGameDirFile(path.join(folder, 'game-dir.txt')), 'D:\\Games\\GTA6');
});

test('developer mode is remembered in launcher.json and leaves the engine alone', () => {
  const { env, folder } = home();
  const loaded = config.readConfig(env);
  assert.equal(loaded.developer, false);

  loaded.developer = true;
  config.writeConfig(loaded, env);
  assert.equal(config.readConfig(env).developer, true);
  assert.equal(fs.readdirSync(folder).some((name) => name.includes('settings')), false);

  // A launcher.json written before the switch existed reads as off.
  fs.writeFileSync(path.join(folder, 'launcher.json'), JSON.stringify({ autoUpdate: false }));
  assert.equal(config.readConfig(env).developer, false);
});

test('the panel rows round-trip through launcher.json as the engine keys', () => {
  const { env } = home();
  const loaded = config.readConfig(env);
  loaded.engine = {
    console: 'series-x',
    LARP_RESOLUTION: '3840x2160',
    LARP_UPSCALER: 'fsr',
    LARP_FRAME_RATE: '60',
  };
  config.writeConfig(loaded, env);
  assert.deepEqual(config.readConfig(env).engine, loaded.engine);
});
test('a fresh home is made, and nothing is moved out of the engine folders', () => {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-fresh-'));
  const victory = path.join(local, 'victory');
  fs.mkdirSync(victory, { recursive: true });
  fs.writeFileSync(path.join(victory, 'input_icons_kbm.gfx'), 'gfx');

  const fresh = config.ensureHome({ LOCALAPPDATA: local });
  assert.equal(fresh.ok, true);
  assert.equal(fs.statSync(path.join(local, 'darner')).isDirectory(), true);
  // victory is the engine's own folder (NVIDIA models, prompt atlas): it stays where it is.
  assert.equal(fs.statSync(victory).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(victory, 'input_icons_kbm.gfx'), 'utf8'), 'gfx');
  assert.equal(fs.lstatSync(victory).isSymbolicLink(), false);
});

test('paths follow ZEEX_HOME, else LOCALAPPDATA\\darner, and hold no engine settings file', () => {
  const named = config.paths({ ZEEX_HOME: 'C:\\moved\\zx' });
  assert.equal(named.configFile, path.join('C:\\moved\\zx', 'launcher.json'));
  assert.equal(named.tokenFile, path.join('C:\\moved\\zx', 'gh-token.txt'));
  assert.equal(Object.prototype.hasOwnProperty.call(named, 'settingsFile'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(named, 'nvidiaDir'), false);

  const plain = config.paths({ LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local' });
  assert.equal(plain.home, path.join('C:\\Users\\p\\AppData\\Local', 'darner'));
  assert.equal(plain.configFile,
    path.join('C:\\Users\\p\\AppData\\Local', 'darner', 'launcher.json'));
  assert.equal(plain.legacyHome,
    path.join('C:\\Users\\p\\AppData\\Local', 'victory'));
});

test('the engine is <game>\\zx\\ZX.exe, and a game folder without it is still a game folder', () => {
  const withEngine = gameFolder();
  assert.equal(config.engineExe(withEngine), path.join(withEngine, 'zx', 'ZX.exe'));
  assert.equal(config.hasExe(withEngine), true);
  assert.equal(config.hasGame(withEngine), true);

  const pending = gameFolder({ engine: false });
  assert.equal(config.hasGame(pending), true);
  assert.equal(config.hasExe(pending), false);
  assert.equal(config.stagedExe(pending), path.join(pending, 'zx', 'ZX.exe.new'));
  assert.equal(config.pendingExe(pending), path.join(pending, 'zx', 'ZX-pending.exe'));
});
