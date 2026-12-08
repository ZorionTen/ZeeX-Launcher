'use strict';

// The spawn environment: the panel's rows, as the LARP_* variables the engine reads. larp has no
// settings file the panel can write (its data\<title>\settings.ini belongs to the in-game menu),
// so these are launcher state and Play is the only place they reach the engine.
//
// Every reader this maps is in the engine tree (crates/larp-game/src/settings.rs for the picture
// rows, apps/larp/src/run.rs and crates/larp-gpu for the diagnostics). A row with no reader here
// is not offered by layout.json.

const path = require('node:path');
const { DUMP_DIR } = require('./config');

// The prompt atlas, a 1080p sheet served over the game's own at the stream offset the layer reads
// at start (crates/larp-hle/src/modules/dstorage.rs).
const ATLAS_STREAM = 'data.rpf@293433344';
const ATLAS_FILE = path.join('victory', 'input_icons_kbm.gfx');

// NVIDIA's models: the folder the SDK download put them in.
const DLSS_FOLDER = path.join('victory', 'nvidia-sdk', 'Streamline', 'bin', 'x64');

// The pipelines the merged tree measured with; they still translate to DXIL the card rejects, so
// their draws are dropped rather than costing a wait and a stall. From the game's own
// "PLAY - keep saves.cmd", the configuration the eval was measured at.
const SKIP_PIPELINES = [
  '02384a60fda6f2d0', '731a39171b568298', '6b39336022e5e663', '81dc252c4d183e30',
  'ced45910ad577dcb', '2cb480030989538a', '207bf7d2f14a87e6', '3cf39f4495b908d0',
  'c7aef9c89f12051f', 'cb90a66c7fe122aa', '96d1ef386a0ddcfb', 'ca2c77616107b128',
  '822e62ded676ef45', 'c7213dc64c67638b', 'd28b4922384831fe', 'cd34b8dd52ee5c0c',
  '9db486cee396e315', '82a2ad6d07417d36', '827b309e779552d7', '90a0692af4320129',
  '9ffcaff533995118', '904e7a51e3fab26c', 'b8e420aac4197681', 'dd24ff46af3ae6ee',
  '60b09004fef7f2f1', '8f9eb68d0c6dd5cf', '71ab19b0a4669299', 'd3022ba8427bc72c',
  '77edaab306206e9a', '4518151afe8c6c09', 'c968414adaaeb93d', 'e06a21f3cea46973',
  'b5a672a450b321e2', 'f16876929fa64f9f', '878933b499cfa14d', '75bd00da58a1615c',
  '023439f44041b689', 'aff8936db59182b7', 'a567b9ef845fb680', '409e2cddc90b6d0d',
  '952fd529dd779b27', '1a77e876755eff12', '64fe9fa3cb71d57f', 'ce33eeaaf36bce05',
  'cfd83392ec9ae408', '3592426e3e9142d8', '4a1a6cda9de2974b', '14264103296aa43a',
].join(',');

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

// The rows that are not a plain `key=value`: the console is a command-line switch, and these two
// name a file. Everything else is handed over as its stored value.
function envValue(key, value, gameDir, env) {
  if (key === 'LARP_REPLACE_STREAMS') {
    return value === 'on' ? `${ATLAS_STREAM}=${inVictory(ATLAS_FILE, env)}` : null;
  }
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
  child.LARP_SKIP_PIPELINES = SKIP_PIPELINES;
  for (const [key, value] of Object.entries(values || {})) {
    if (!key.startsWith('LARP_')) continue; // the console is a switch, not a variable
    const text = envValue(key, String(value), gameDir, env);
    if (text != null) child[key] = expandEnv(text, env);
  }
  return child;
}

// The console profile the engine is told to see, as the `--console` value.
function consoleProfile(values) {
  return values && values.console === 'series-s' ? 'series-s' : 'series-x';
}

module.exports = {
  ATLAS_FILE,
  ATLAS_STREAM,
  DLSS_FOLDER,
  SKIP_PIPELINES,
  consoleProfile,
  engineEnv,
  expandEnv,
  envValue,
  inVictory,
};
