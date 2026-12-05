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
    env: { ...process.env, DARNER_HOME: folder, LOCALAPPDATA: local },
    folder,
    legacy: path.join(local, 'victory'),
  };
}

test('a first run gets every launcher.json field', () => {
  const { env } = home();
  const loaded = config.readConfig(env);
  assert.deepEqual(JSON.parse(JSON.stringify(loaded)), {
    gameDir: '',
    autoUpdate: true,
    developer: false,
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
  const { env, folder, legacy } = home();
  const first = path.join(folder, 'one');
  const second = path.join(folder, 'two');
  const third = path.join(folder, 'three');
  for (const dir of [first, second, third]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'game_scarlett_master.exe'), 'MZ');
    fs.writeFileSync(path.join(dir, 'ZX.exe'), 'MZ');
  }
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
  delete env.DARNER_HOME;
  const game = path.join(local, 'game');
  fs.mkdirSync(game, { recursive: true });
  fs.writeFileSync(path.join(game, 'game_scarlett_master.exe'), 'MZ');

  // Nothing new yet: the earlier build's launcher.json names the folder.
  fs.mkdirSync(path.join(local, 'victory'), { recursive: true });
  fs.writeFileSync(path.join(local, 'victory', 'launcher.json'), JSON.stringify({ gameDir: game }));
  assert.deepEqual(config.resolveGameDir({ gameDir: '' }, env), { dir: game, found: true });

  // And its game-dir.txt does too, when its launcher.json has nothing usable.
  fs.writeFileSync(path.join(local, 'victory', 'launcher.json'), '{ nope');
  fs.writeFileSync(path.join(local, 'victory', 'game-dir.txt'), `${game}\r\n`);
  assert.deepEqual(config.resolveGameDir({ gameDir: '' }, env), { dir: game, found: true });

  // The new folder wins once it names one.
  const elsewhere = path.join(local, 'elsewhere');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.writeFileSync(path.join(elsewhere, 'game_scarlett_master.exe'), 'MZ');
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

test('developer mode is remembered in launcher.json and leaves the settings file alone', () => {
  const { env, folder } = home();
  const loaded = config.readConfig(env);
  assert.equal(loaded.developer, false);
  fs.writeFileSync(path.join(folder, 'darner-settings.txt'), 'DARNER_MENU_DLSS=quality\r\n');
  const before = fs.readFileSync(path.join(folder, 'darner-settings.txt'), 'utf8');

  loaded.developer = true;
  config.writeConfig(loaded, env);
  assert.equal(config.readConfig(env).developer, true);
  assert.equal(fs.readFileSync(path.join(folder, 'darner-settings.txt'), 'utf8'), before);

  // A launcher.json written before the switch existed reads as off.
  fs.writeFileSync(path.join(folder, 'launcher.json'), JSON.stringify({ autoUpdate: false }));
  assert.equal(config.readConfig(env).developer, false);
});

// A scratch %LOCALAPPDATA% with the earlier build's folder, as an upgrading player has it.
function installed() {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-install-'));
  const env = { LOCALAPPDATA: local };
  const old = path.join(local, 'victory');
  fs.mkdirSync(path.join(old, 'data'), { recursive: true });
  fs.writeFileSync(path.join(old, 'victory-settings.txt'), 'VICTORY_MENU_DLSS=quality\r\n');
  fs.writeFileSync(path.join(old, 'data', 'save'), '1');
  return { env, local, old, home: path.join(local, 'darner') };
}

test('an upgrading player: the old folder is moved whole, once, and left as a link', () => {
  const { env, old, home } = installed();
  const first = config.ensureHome(env);
  assert.equal(first.ok, true);
  assert.equal(first.moved, true);
  assert.equal(fs.existsSync(home), true);
  assert.equal(fs.readFileSync(path.join(home, 'victory-settings.txt'), 'utf8'),
    'VICTORY_MENU_DLSS=quality\r\n');
  assert.equal(fs.readFileSync(path.join(home, 'data', 'save'), 'utf8'), '1');

  // The old path still reaches the same files.
  assert.equal(fs.lstatSync(old).isSymbolicLink(), true);
  assert.equal(fs.realpathSync(old), fs.realpathSync(home));
  assert.equal(fs.readFileSync(path.join(old, 'data', 'save'), 'utf8'), '1');

  // A second start has nothing left to move.
  const again = config.ensureHome(env);
  assert.equal(again.ok, true);
  assert.equal(again.moved, false);
  assert.equal(fs.existsSync(path.join(home, 'data', 'save')), true);
});

test('a fresh install just gets the folder, and a named folder is never moved into', () => {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-fresh-'));
  const fresh = config.ensureHome({ LOCALAPPDATA: local });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.moved, false);
  assert.equal(fs.statSync(path.join(local, 'darner')).isDirectory(), true);

  // DARNER_HOME is the player's own folder: made, but nothing is moved into it.
  const { env, old, home } = installed();
  const named = path.join(local, 'mine');
  const result = config.ensureHome({ ...env, DARNER_HOME: named });
  assert.equal(result.ok, true);
  assert.equal(result.moved, false);
  assert.equal(fs.existsSync(named), true);
  assert.equal(fs.lstatSync(old).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(old, 'victory-settings.txt'), 'utf8'),
    'VICTORY_MENU_DLSS=quality\r\n');
  assert.equal(fs.existsSync(path.join(named, 'victory-settings.txt')), false);
  assert.equal(home, path.join(env.LOCALAPPDATA, 'darner'));
});

test('a folder the game holds: the move fails and no empty home is left in its way', () => {
  const { env, home } = installed();
  const rename = fs.renameSync;
  fs.renameSync = () => {
    const error = new Error('EBUSY: resource busy or locked');
    error.code = 'EBUSY';
    throw error;
  };
  try {
    const result = config.ensureHome(env);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'EBUSY');
    assert.match(result.error, /Close the game, then reopen the launcher/);
    assert.match(result.error, /Nothing was changed or created/);
    assert.equal(fs.existsSync(home), false);
    assert.throws(() => config.writeConfig({}, env), /Close the game/);
  } finally {
    fs.renameSync = rename;
  }
});

test('the settings of a moved folder are found inside the home', () => {
  const { env, home } = installed();
  assert.equal(config.ensureHome(env).moved, true);
  assert.deepEqual(config.legacySettingsCandidates(env), [
    path.join(home, 'victory-settings.txt'),
    path.join(env.LOCALAPPDATA, 'victory', 'victory-settings.txt'),
  ]);
  // The first candidate is the file the move brought along.
  assert.equal(fs.existsSync(config.legacySettingsCandidates(env)[0]), true);
});

test('paths follow a DARNER_HOME the player set, else LOCALAPPDATA\\darner', () => {
  const named = config.paths({ DARNER_HOME: 'C:\\moved\\zx' });
  assert.equal(named.settingsFile, path.join('C:\\moved\\zx', 'darner-settings.txt'));
  assert.equal(named.configFile, path.join('C:\\moved\\zx', 'launcher.json'));
  assert.equal(named.tokenFile, path.join('C:\\moved\\zx', 'gh-token.txt'));
  assert.equal(named.nvidiaDir, path.join('C:\\moved\\zx', 'nvidia-sdk'));

  // The engine's own folder, exactly: its carry-over from %LOCALAPPDATA%\victory runs only when
  // the launcher has not named one.
  const plain = config.paths({ LOCALAPPDATA: 'C:\\Users\\p\\AppData\\Local' });
  assert.equal(plain.home, path.join('C:\\Users\\p\\AppData\\Local', 'darner'));
  assert.equal(plain.configFile,
    path.join('C:\\Users\\p\\AppData\\Local', 'darner', 'launcher.json'));
  assert.equal(plain.settingsFile,
    path.join('C:\\Users\\p\\AppData\\Local', 'darner', 'darner-settings.txt'));
  assert.equal(plain.legacyHome,
    path.join('C:\\Users\\p\\AppData\\Local', 'victory'));
  assert.equal(plain.legacySettingsFile,
    path.join('C:\\Users\\p\\AppData\\Local', 'victory', 'victory-settings.txt'));
});
