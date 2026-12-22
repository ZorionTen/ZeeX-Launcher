'use strict';

// The spawn environment: the panel's rows, as the LARP_* variables the engine reads. larp has no
// settings file the panel can write (its data\<title>\settings.ini belongs to the in-game menu),
// so these are launcher state and Play is the only place they reach the engine.
//
// Every reader this maps is in the engine tree (crates/larp-game/src/settings.rs for the picture
// rows, apps/larp/src/run.rs and crates/larp-gpu for the diagnostics). A row with no reader here
// is not offered by layout.json.
//
// A `component` row is not one of these: its value stays launcher state, read by component.js,
// which installs or removes files beside the engine at Play. It is never an environment variable,
// so the loop below skips its key (upscaler_accel has no LARP_ prefix) and nothing is added here.

const path = require('node:path');
const { DUMP_DIR } = require('./config');

// NVIDIA's models: the folder the SDK download put them in.
const DLSS_FOLDER = path.join('victory', 'nvidia-sdk', 'Streamline', 'bin', 'x64');

// The Diagnostics checkbox's log filter: the three modules whose per-frame counts are logged at
// debug (crates/larp-gpu/src/descriptor/host.rs, finals.rs, mips.rs), everything else at info.
const DIAGNOSTIC_LOG = 'larp_gpu::descriptor=debug,larp_gpu::finals=debug,larp_gpu::mips=debug,info';

// %LOCALAPPDATA% and the rest of the %NAME% forms Windows expands in a value. The launcher builds
// the paths itself, so a missing variable is left as it was rather than becoming an empty path.
function expandEnv(value, env = process.env) {
  return String(value).replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (match, name) => {
    const found = env[name];
    return typeof found === 'string' && found.length > 0 ? found : match;
  });
}

function localAppData(env) {
  if (env.LOCALAPPDATA) return env.LOCALAPPDATA;
  if (env.USERPROFILE) return path.join(env.USERPROFILE, 'AppData', 'Local');
  return '%LOCALAPPDATA%';
}

function inVictory(name, env) {
  return path.join(localAppData(env), name);
}

// The rows that are not a plain `key=value`: the console is a command-line switch, and this one
// names a folder. Everything else is handed over as its stored value.
function envValue(key, value, gameDir, env) {
  if (key === 'LARP_SHADER_SAVE') {
    return value === 'on' ? path.join(gameDir, DUMP_DIR) : null;
  }
  return value === '' ? null : value;
}

// The child's environment: the launcher's own, with every LARP_* it held removed first so the
// panel is the only source of picture and tuning, then the fixed paths and the rows.
function engineEnv(values, { gameDir, env = process.env } = {}) {
  const child = { ...env };
  for (const key of Object.keys(child)) {
    if (key.startsWith('LARP_')) delete child[key];
  }
  child.LARP_NO_CONSOLE = '1';
  child.LARP_SHADER_REPLACE = path.join(gameDir, 'shader-replace');
  child.LARP_DLSS_PATH = inVictory(DLSS_FOLDER, env);
  // Derived engine data (shaders, pipelines, dstorage) lives beside the game, not in
  // %LOCALAPPDATA% on the system drive. The game folder is where the cache belongs.
  child.LARP_CACHE_DIR = path.join(gameDir, 'cache');
  for (const [key, value] of Object.entries(values || {})) {
    if (!key.startsWith('LARP_')) continue; // the console is a switch, not a variable
    // Custom prompt art is retired, and prompts are not a panel setting: never a replaced atlas.
    if (key === 'LARP_REPLACE_STREAMS' || key === 'LARP_PROMPTS') continue;
    const text = envValue(key, String(value), gameDir, env);
    if (text != null) child[key] = expandEnv(text, env);
  }
  // Dynamic prompts (keyboard/mouse or pad, following the last device used), whatever a
  // stored panel value or the caller's environment says.
  child.LARP_PROMPTS = 'auto';
  // The Diagnostics box also turns the counts on: without the filter the checks log their errors
  // but not the numbers. A LARP_LOG the player set by hand — a row, or the launcher's own
  // environment — is theirs, so only add this when neither holds one.
  const shows = values && String(values.LARP_SHOWS) === '1';
  if (shows && !child.LARP_LOG && !env.LARP_LOG) child.LARP_LOG = DIAGNOSTIC_LOG;
  return child;
}

// The console profile the engine is told to see, as the `--console` value.
function consoleProfile(values) {
  return values && values.console === 'series-s' ? 'series-s' : 'series-x';
}

module.exports = {
  DIAGNOSTIC_LOG,
  DLSS_FOLDER,
  consoleProfile,
  engineEnv,
  expandEnv,
  envValue,
  inVictory,
};
