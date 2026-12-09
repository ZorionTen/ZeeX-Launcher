'use strict';

// launcher.json: the launcher's own state, and the engine rows applied to the spawn environment.
// %LOCALAPPDATA%\darner\launcher.json (ZEEX_HOME wins when one is set).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXE_NAME = 'ZX.exe';
// The engine lives in <game>\zx\, not beside the title: the game ships an old msvcp140.dll and
// Windows resolves a DLL from the executable's own folder first, so an engine in the game root
// loads the game's copy and dies on its first frames.
const ENGINE_DIR = 'zx';
const PENDING_NAME = 'ZX-pending.exe';
const NEW_NAME = 'ZX.exe.new';
const DUMP_DIR = 'shaders-dump';

const WINDOW_DEFAULT = { width: 1000, height: 740 };
const WINDOW_MIN = { width: 900, height: 640 };

// A key the panel may keep: the console profile, or a LARP_ environment variable.
const ENGINE_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;

// The launcher's own folder. It keeps the name earlier versions used, so the game folder and the
// window position carry over; the engine has its own folders and never reads this one.
function homeFrom(env) {
  const named = env.ZEEX_HOME;
  if (named && named.trim()) {
    const value = named.trim();
    // A Windows path handed to a test runner on another OS stays a Windows path.
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') ? value : path.resolve(value);
  }
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'darner');
}

function localAppDataFrom(env = process.env) {
  return env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
}

function paths(env = process.env) {
  const home = homeFrom(env);
  const localAppData = localAppDataFrom(env);
  // The folder the layer used before this launcher; read for the game folder only. Never written.
  const legacy = path.join(localAppData, 'victory');
  return {
    home,
    configFile: path.join(home, 'launcher.json'),
    tokenFile: path.join(home, 'gh-token.txt'),
    gameDirFile: path.join(home, 'game-dir.txt'),
    legacyHome: legacy,
    legacyConfigFile: path.join(legacy, 'launcher.json'),
    legacyGameDirFile: path.join(legacy, 'game-dir.txt'),
    legacyIni: path.join(legacy, 'panel.ini'),
  };
}

// The engine's stdout+stderr, captured by Play: one file, truncated at each launch. It sits in
// %LOCALAPPDATA%\larp\logs beside the engine's own logs (larp keeps its data under larp\).
function playLogFile(env = process.env) {
  return path.join(localAppDataFrom(env), 'larp', 'logs', 'launcher-play.log');
}

// The launcher's folder, made if need be. Nothing is moved into it: the engine's folders
// (%LOCALAPPDATA%\victory for the NVIDIA files and the prompt atlas, %LOCALAPPDATA%\larp for its
// own data) are the engine's to keep.
function ensureHome(env = process.env) {
  const where = paths(env);
  const result = { ok: true, home: where.home, code: '', error: '' };
  try {
    fs.mkdirSync(where.home, { recursive: true });
    return result;
  } catch (error) {
    return {
      ...result,
      ok: false,
      code: error.code || 'HOME_FAILED',
      error: `Could not create ${where.home} (${error.message}).`,
    };
  }
}

// The home, made if need be; throws the message ensureHome wrote.
function ensuredHome(env = process.env) {
  const result = ensureHome(env);
  if (!result.ok) {
    const error = new Error(result.error);
    error.code = result.code;
    throw error;
  }
  return result;
}

function defaultConfig() {
  return {
    gameDir: '',
    autoUpdate: true,
    developer: false,
    customCommand: { enabled: false, command: '' },
    window: { ...WINDOW_DEFAULT },
    // The panel's rows, by key: the console profile and the LARP_* variables Play sets. An
    // absent key means the row's own default, which is what Play applies anyway.
    engine: {},
    lastUpdateCheck: '',
    update: null,
  };
}

function numberIn(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function normalizeEngine(raw) {
  const engine = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return engine;
  for (const [key, value] of Object.entries(raw)) {
    if (!ENGINE_KEY.test(key)) continue;
    if (typeof value !== 'string' && typeof value !== 'number') continue;
    engine[key] = String(value);
  }
  return engine;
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
    developer: raw.developer === undefined ? base.developer : !!raw.developer,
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
    engine: normalizeEngine(raw.engine),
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

// The game folder a launcher.json holds, for the one kept in the pre-this-build folder.
function readConfigGameDir(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed.gameDir === 'string') return parsed.gameDir;
  } catch (error) {
    // absent or broken: nothing to migrate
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
  ensuredHome(env);
  const where = paths(env);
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
  ensuredHome(env);
  const where = paths(env);
  fs.writeFileSync(where.gameDirFile, `${dir}\n`, 'utf8');
  return where.gameDirFile;
}

// Where the engine is: <game>\zx\ZX.exe.
function engineDir(gameDir) {
  return path.join(gameDir, ENGINE_DIR);
}

function engineExe(gameDir) {
  return path.join(engineDir(gameDir), EXE_NAME);
}

function stagedExe(gameDir) {
  return path.join(engineDir(gameDir), NEW_NAME);
}

function pendingExe(gameDir) {
  return path.join(engineDir(gameDir), PENDING_NAME);
}

function hasExe(folder) {
  try {
    return !!folder && fs.existsSync(engineExe(folder));
  } catch (error) {
    return false;
  }
}

// The game the engine runs. The folder is only a game folder while this file is in it; the
// engine's own zx\ZX.exe may not be there yet (the first play downloads it).
const GAME_EXE = 'game_scarlett_master.exe';

function hasGame(folder) {
  try {
    return !!folder && fs.existsSync(path.join(folder, GAME_EXE));
  } catch (error) {
    return false;
  }
}

// The game executable the player picked -> the folder it lives in. The name decides: anything
// else is refused by name, and a file that is no longer there is refused too.
function gameDirFromExe(file) {
  const chosen = typeof file === 'string' ? file.trim() : '';
  if (!chosen) return { ok: false, dir: '', error: 'No file was chosen.' };
  if (path.basename(chosen).toLowerCase() !== GAME_EXE) {
    return {
      ok: false,
      dir: '',
      error: `That is not the game executable — the engine runs \`${GAME_EXE}\`.`,
    };
  }
  try {
    if (!fs.statSync(chosen).isFile()) throw new Error('not a file');
  } catch (error) {
    return {
      ok: false,
      dir: '',
      error: `That file is not there any more — choose \`${GAME_EXE}\` again.`,
    };
  }
  return { ok: true, dir: path.dirname(chosen), error: '' };
}

// config -> %LOCALAPPDATA%\darner\game-dir.txt -> the pre-this-build folder's copy (its
// launcher.json, game-dir.txt and legacy panel.ini) -> nothing (picker).
function resolveGameDir(config, env = process.env) {
  const where = paths(env);
  const candidates = [
    config.gameDir,
    readGameDirFile(where.gameDirFile),
    readConfigGameDir(where.legacyConfigFile),
    readGameDirFile(where.legacyGameDirFile),
    readLegacyGameDir(where.legacyIni),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (hasGame(candidate)) return { dir: candidate.replace(/[\\/]+$/, ''), found: true };
  }
  return { dir: '', found: false };
}

module.exports = {
  DUMP_DIR,
  ENGINE_DIR,
  ENGINE_KEY,
  EXE_NAME,
  GAME_EXE,
  NEW_NAME,
  PENDING_NAME,
  WINDOW_DEFAULT,
  WINDOW_MIN,
  defaultConfig,
  engineDir,
  engineExe,
  ensureHome,
  ensuredHome,
  gameDirFromExe,
  hasExe,
  hasGame,
  normalizeConfig,
  paths,
  pendingExe,
  playLogFile,
  readConfig,
  readGameDirFile,
  resolveGameDir,
  stagedExe,
  writeConfig,
  writeGameDirFile,
};
