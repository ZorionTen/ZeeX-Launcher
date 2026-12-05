'use strict';

// launcher.json: the launcher's own state, kept beside the game's settings.
// %LOCALAPPDATA%\darner\launcher.json (DARNER_HOME wins when the player set one).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXE_NAME = 'ZX.exe';
const PENDING_NAME = 'ZX-pending.exe';
const NEW_NAME = 'ZX.exe.new';
const DUMP_DIR = 'shaders-dump';

const WINDOW_DEFAULT = { width: 1000, height: 740 };
const WINDOW_MIN = { width: 900, height: 640 };

// The engine's home: the folder the player named in DARNER_HOME, else %LOCALAPPDATA%\darner —
// the same folder the engine itself uses, so its own carry-over from %LOCALAPPDATA%\victory runs
// (a DARNER_HOME the launcher set itself would make the engine take the folder as chosen and
// skip that carry-over).
function homeFrom(env) {
  const named = env.DARNER_HOME;
  if (named && named.trim()) {
    const value = named.trim();
    // A Windows path handed to a test runner on another OS stays a Windows path.
    return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') ? value : path.resolve(value);
  }
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'darner');
}

function paths(env = process.env) {
  const home = homeFrom(env);
  const named = !!(env.DARNER_HOME && env.DARNER_HOME.trim());
  const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  // The folder the layer used before this build; read for the game folder and the settings the
  // first run shows. Never written, and moved whole into the home by ensureHome.
  const legacy = path.join(localAppData, 'victory');
  return {
    home,
    named,
    configFile: path.join(home, 'launcher.json'),
    settingsFile: path.join(home, 'darner-settings.txt'),
    tokenFile: path.join(home, 'gh-token.txt'),
    nvidiaDir: path.join(home, 'nvidia-sdk'),
    gameDirFile: path.join(home, 'game-dir.txt'),
    legacyHome: legacy,
    legacySettingsFile: path.join(legacy, 'victory-settings.txt'),
    legacyConfigFile: path.join(legacy, 'launcher.json'),
    legacyGameDirFile: path.join(legacy, 'game-dir.txt'),
    legacyIni: path.join(legacy, 'panel.ini'),
  };
}

function isDirectory(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch (error) {
    return false;
  }
}

// A junction (or a directory link) from the old path to the new one, so a tool that still writes
// to %LOCALAPPDATA%\victory reaches the same files. Best effort: the move is the part that counts.
function linkHome(at, to) {
  try {
    fs.symlinkSync(to, at, 'junction');
    return true;
  } catch (error) {
    return false;
  }
}

// Makes the home exist the way the engine's own first start does it: the earlier build's folder
// becomes this one, whole and once, and the old path is left as a link. Creating an empty folder
// here would tell the engine there is nothing to carry over — the player's saves, cache, NVIDIA
// files and token would stay behind in %LOCALAPPDATA%\victory for good.
//
// A folder a running game holds cannot be moved: then nothing is created and the caller says so
// (close the game, reopen the launcher) rather than leaving an empty folder in the way.
function ensureHome(env = process.env) {
  const where = paths(env);
  const result = { ok: true, home: where.home, moved: false, linked: false, code: '', error: '' };
  try {
    if (fs.existsSync(where.home)) return result;
    // A folder the player named is their own: never moved into (the engine skips it too).
    if (!where.named && isDirectory(where.legacyHome)) {
      try {
        fs.renameSync(where.legacyHome, where.home);
      } catch (error) {
        return {
          ...result,
          ok: false,
          code: error.code || 'MOVE_FAILED',
          error: `Could not move ${where.legacyHome} to ${where.home} (${error.message}). ` +
            'Close the game, then reopen the launcher. Nothing was changed or created.',
        };
      }
      result.moved = true;
      result.linked = linkHome(where.legacyHome, where.home);
      return result;
    }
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

// Where the settings the first run shows may be: inside the home first (a folder ensureHome moved
// whole brings victory-settings.txt with it, and the engine's own carry-over reads it there), then
// the old folder itself (the player named a folder of their own, so nothing was moved).
function legacySettingsCandidates(env = process.env) {
  const where = paths(env);
  const list = [path.join(where.home, 'victory-settings.txt')];
  if (!list.includes(where.legacySettingsFile)) list.push(where.legacySettingsFile);
  return list;
}

function defaultConfig() {
  return {
    gameDir: '',
    autoUpdate: true,
    developer: false,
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

function hasExe(folder) {
  try {
    return !!folder && fs.existsSync(path.join(folder, EXE_NAME));
  } catch (error) {
    return false;
  }
}

// The game the engine runs. The folder is only a game folder while this file is in it; the
// engine's own ZX.exe may not be there yet (the first play downloads it).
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
  EXE_NAME,
  GAME_EXE,
  ensureHome,
  ensuredHome,
  NEW_NAME,
  PENDING_NAME,
  WINDOW_DEFAULT,
  WINDOW_MIN,
  defaultConfig,
  gameDirFromExe,
  hasExe,
  hasGame,
  legacySettingsCandidates,
  normalizeConfig,
  paths,
  readConfig,
  readGameDirFile,
  resolveGameDir,
  writeConfig,
  writeGameDirFile,
};
