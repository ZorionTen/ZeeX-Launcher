'use strict';

// launcher.json: the launcher's own state, kept beside the game's settings.
// %LOCALAPPDATA%\victory\launcher.json (VICTORY_HOME wins when the layer has been moved).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXE_NAME = 'ZX.exe';
const PENDING_NAME = 'ZX-pending.exe';
const NEW_NAME = 'ZX.exe.new';
const DUMP_DIR = 'shaders-dump';

const WINDOW_DEFAULT = { width: 1000, height: 740 };
const WINDOW_MIN = { width: 900, height: 640 };

function paths(env = process.env) {
  const named = env.VICTORY_HOME;
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  let home;
  if (named && named.trim()) {
    const value = named.trim();
    // A Windows path handed to a test runner on another OS stays a Windows path.
    home = /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') ? value : path.resolve(value);
  } else {
    home = path.join(localAppData, 'victory');
  }
  return {
    home,
    configFile: path.join(home, 'launcher.json'),
    settingsFile: path.join(home, 'victory-settings.txt'),
    tokenFile: path.join(home, 'gh-token.txt'),
    legacyIni: path.join(home, 'panel.ini'),
    gameDirFile: path.join(home, 'game-dir.txt'),
  };
}

function defaultConfig() {
  return {
    gameDir: '',
    autoUpdate: true,
    customCommand: { enabled: false, command: '' },
    window: { ...WINDOW_DEFAULT },
    heldOwned: false,
    heldHash: '',
    lastUpdateCheck: '',
    update: null,
  };
}

function numberIn(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

// Fills a parsed object with the defaults, discarding anything of the wrong shape.
function normalizeConfig(raw) {
  const base = defaultConfig();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const custom = raw.customCommand && typeof raw.customCommand === 'object' ? raw.customCommand : {};
  const win = raw.window && typeof raw.window === 'object' ? raw.window : {};
  const update = raw.update && typeof raw.update === 'object' ? raw.update : null;
  return {
    gameDir: typeof raw.gameDir === 'string' ? raw.gameDir : '',
    autoUpdate: raw.autoUpdate === undefined ? base.autoUpdate : !!raw.autoUpdate,
    customCommand: {
      enabled: !!custom.enabled,
      command: typeof custom.command === 'string' ? custom.command : '',
    },
    window: {
      x: Number.isFinite(Number(win.x)) ? Math.round(Number(win.x)) : undefined,
      y: Number.isFinite(Number(win.y)) ? Math.round(Number(win.y)) : undefined,
      width: numberIn(win.width, WINDOW_MIN.width, 6000, WINDOW_DEFAULT.width),
      height: numberIn(win.height, WINDOW_MIN.height, 4000, WINDOW_DEFAULT.height),
    },
    heldOwned: !!raw.heldOwned,
    heldHash: typeof raw.heldHash === 'string' ? raw.heldHash : '',
    lastUpdateCheck: typeof raw.lastUpdateCheck === 'string' ? raw.lastUpdateCheck : '',
    update: update && typeof update.sha256 === 'string'
      ? {
          version: typeof update.version === 'string' ? update.version : '',
          sha256: update.sha256,
          at: typeof update.at === 'string' ? update.at : '',
        }
      : null,
  };
}

// panel.ini (the old settings panel) held one useful line: game_dir.
function readLegacyGameDir(file) {
  try {
    const contents = fs.readFileSync(file, 'utf8');
    for (const line of contents.split(/\r?\n/)) {
      const equals = line.indexOf('=');
      if (equals <= 0) continue;
      if (line.slice(0, equals).trim().toLowerCase() === 'game_dir') {
        return line.slice(equals + 1).trim();
      }
    }
  } catch (error) {
    // no panel.ini, or one that cannot be read: nothing to migrate
  }
  return '';
}

function readConfig(env = process.env) {
  const where = paths(env);
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(where.configFile, 'utf8'));
  } catch (error) {
    parsed = null; // absent or broken: first-run defaults
  }
  // The legacy panel.ini is not folded in here: resolveGameDir reads it only after
  // launcher.json and game-dir.txt, and the resolved folder is written back on startup.
  return normalizeConfig(parsed);
}

function writeConfig(config, env = process.env) {
  const where = paths(env);
  fs.mkdirSync(where.home, { recursive: true });
  const text = `${JSON.stringify(config, null, 2)}\n`;
  const temporary = `${where.configFile}.tmp`;
  fs.writeFileSync(temporary, text, 'utf8');
  try {
    fs.renameSync(temporary, where.configFile);
  } catch (error) {
    try {
      fs.unlinkSync(where.configFile);
    } catch (ignored) {
      // the rename below reports the real failure
    }
    fs.renameSync(temporary, where.configFile);
  }
  return where.configFile;
}

function readGameDirFile(file) {
  try {
    const contents = fs.readFileSync(file, 'utf8');
    const first = contents.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0);
    return first || '';
  } catch (error) {
    return '';
  }
}

// Also record the choice where other tools look for it.
function writeGameDirFile(dir, env = process.env) {
  const where = paths(env);
  fs.mkdirSync(where.home, { recursive: true });
  fs.writeFileSync(where.gameDirFile, `${dir}\n`, 'utf8');
  return where.gameDirFile;
}

function hasExe(folder) {
  try {
    return !!folder && fs.existsSync(path.join(folder, EXE_NAME));
  } catch (error) {
    return false;
  }
}

// config -> %LOCALAPPDATA%\victory\game-dir.txt -> the legacy panel.ini -> nothing (picker).
function resolveGameDir(config, env = process.env) {
  const where = paths(env);
  const candidates = [config.gameDir, readGameDirFile(where.gameDirFile), readLegacyGameDir(where.legacyIni)];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (hasExe(candidate)) return { dir: candidate.replace(/[\\/]+$/, ''), found: true };
  }
  return { dir: '', found: false };
}

module.exports = {
  DUMP_DIR,
  EXE_NAME,
  NEW_NAME,
  PENDING_NAME,
  WINDOW_DEFAULT,
  WINDOW_MIN,
  defaultConfig,
  hasExe,
  normalizeConfig,
  paths,
  readConfig,
  readGameDirFile,
  resolveGameDir,
  writeConfig,
  writeGameDirFile,
};
