'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const engine = require('../electron/engine');

const GAME_DIR = 'C:\\Games\\GTA6';
const LOCAL = 'C:\\Users\\player\\AppData\\Local';
const BASE_ENV = { LOCALAPPDATA: LOCAL, PATH: 'C:\\Windows\\System32' };

test('the fixed environment: console freed, replacement shaders, NVIDIA models, no skip list', () => {
  const env = engine.engineEnv({}, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(env.LARP_NO_CONSOLE, '1');
  assert.equal(env.LARP_SHADER_REPLACE, path.join(GAME_DIR, 'shader-replace'));
  assert.equal(env.LARP_DLSS_PATH,
    path.join(LOCAL, 'victory', 'nvidia-sdk', 'Streamline', 'bin', 'x64'));
  // Derived engine data stays beside the game; prompts follow the last device used.
  assert.equal(env.LARP_CACHE_DIR, path.join(GAME_DIR, 'cache'));
  assert.equal(env.LARP_PROMPTS, 'auto');
  // The Darner-era crash blacklist is gone: no pipeline is skipped by the launcher.
  assert.equal(Object.prototype.hasOwnProperty.call(env, 'LARP_SKIP_PIPELINES'), false);
  // The rest of the launcher's environment is handed on unchanged.
  assert.equal(env.PATH, BASE_ENV.PATH);
  // No Darner variable survives to be read by mistake.
  assert.equal(Object.prototype.hasOwnProperty.call(env, 'DARNER_NO_CONSOLE'), false);
});

test('an inherited LARP_* is replaced by the panel, never passed through', () => {
  const env = engine.engineEnv(
    { LARP_RESOLUTION: '2560x1440' },
    {
      gameDir: GAME_DIR,
      env: {
        ...BASE_ENV,
        LARP_RESOLUTION: '1280x720',
        LARP_UPSCALER: 'stale',
        LARP_SKIP_PIPELINES: 'stale,darner,blacklist',
      },
    },
  );
  assert.equal(env.LARP_RESOLUTION, '2560x1440');
  assert.equal(Object.prototype.hasOwnProperty.call(env, 'LARP_UPSCALER'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(env, 'LARP_SKIP_PIPELINES'), false);
});

test('the picture rows become the variables the engine reads', () => {
  const env = engine.engineEnv({
    console: 'series-s', // a command-line switch, not a variable
    LARP_RESOLUTION: '1920x1080',
    LARP_DISPLAY_MODE: 'borderless',
    LARP_UPSCALER: 'dlss',
    LARP_UPSCALER_SCALE: 'quality',
    LARP_FRAME_GENERATION: '2x',
    LARP_FRAME_GENERATOR: 'mvfg',
    LARP_FRAME_RATE: '60',
    LARP_SHARPENING: '0',
  }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(env.LARP_RESOLUTION, '1920x1080');
  assert.equal(env.LARP_DISPLAY_MODE, 'borderless');
  assert.equal(env.LARP_UPSCALER, 'dlss');
  assert.equal(env.LARP_UPSCALER_SCALE, 'quality');
  assert.equal(env.LARP_FRAME_GENERATION, '2x');
  assert.equal(env.LARP_FRAME_GENERATOR, 'mvfg');
  assert.equal(env.LARP_FRAME_RATE, '60');
  assert.equal(env.LARP_SHARPENING, '0');
  assert.equal(Object.prototype.hasOwnProperty.call(env, 'console'), false);

  const windowed = engine.engineEnv({ LARP_DISPLAY_MODE: 'windowed' },
    { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(windowed.LARP_DISPLAY_MODE, 'windowed');
});

test('prompts are dynamic, and a stored or inherited atlas/prompt row is ignored', () => {
  const env = engine.engineEnv(
    { LARP_REPLACE_STREAMS: 'on', LARP_PROMPTS: 'keys' },
    { gameDir: GAME_DIR, env: { ...BASE_ENV, LARP_PROMPTS: 'ps', LARP_REPLACE_STREAMS: 'stale' } },
  );
  assert.equal(env.LARP_PROMPTS, 'auto');
  assert.equal(Object.prototype.hasOwnProperty.call(env, 'LARP_REPLACE_STREAMS'), false);
});

test('the shader dump is a folder beside the game; off leaves it out', () => {
  const on = engine.engineEnv({ LARP_SHADER_SAVE: 'on' }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(on.LARP_SHADER_SAVE, path.join(GAME_DIR, 'shaders-dump'));

  const off = engine.engineEnv({ LARP_SHADER_SAVE: 'off' }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(Object.prototype.hasOwnProperty.call(off, 'LARP_SHADER_SAVE'), false);
});

test('the diagnostics that exist are passed, and an empty log filter is unset', () => {
  const env = engine.engineEnv({
    LARP_LOG: '',
    LARP_PERF_OVERLAY: 'mini',
    LARP_D3D12_DEBUG: '1',
    LARP_CARD_TIMES: '1',
    LARP_NAME_OBJECTS: '1',
  }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(Object.prototype.hasOwnProperty.call(env, 'LARP_LOG'), false);
  assert.equal(env.LARP_PERF_OVERLAY, 'mini');
  assert.equal(env.LARP_D3D12_DEBUG, '1');
  assert.equal(env.LARP_CARD_TIMES, '1');
  assert.equal(env.LARP_NAME_OBJECTS, '1');
});

test('the Diagnostics checkbox: the default is off, and only 1 reaches the engine', () => {
  // The row's shipped default ('' from layout.json) leaves the variable out entirely: the
  // engine's own read of an absent LARP_SHOWS is off, so an unticked box costs nothing.
  const rows = require('../electron/layout').loadLayout(
    path.join(__dirname, '..', 'src', 'layout.json'),
  );
  const shows = require('../electron/layout').allRows(rows.pages)
    .find((row) => row.key === 'LARP_SHOWS');
  assert.equal(shows.default, '');
  const off = engine.engineEnv({ LARP_SHOWS: shows.default }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(Object.prototype.hasOwnProperty.call(off, 'LARP_SHOWS'), false);

  const on = engine.engineEnv({ LARP_SHOWS: '1' }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(on.LARP_SHOWS, '1');

  // An inherited value does not survive when the box is off.
  const inherited = engine.engineEnv({ LARP_SHOWS: '' }, {
    gameDir: GAME_DIR,
    env: { ...BASE_ENV, LARP_SHOWS: '1' },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(inherited, 'LARP_SHOWS'), false);
});

test('the Safe mode checkbox: off by default, only 1 reaches the engine, and no inherited leak', () => {
  const rows = require('../electron/layout').loadLayout(
    path.join(__dirname, '..', 'src', 'layout.json'),
  );
  const safe = require('../electron/layout').allRows(rows.pages)
    .find((row) => row.key === 'LARP_SAFE_MODE');
  assert.equal(safe.default, '');
  const off = engine.engineEnv({ LARP_SAFE_MODE: safe.default }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(Object.prototype.hasOwnProperty.call(off, 'LARP_SAFE_MODE'), false);

  const on = engine.engineEnv({ LARP_SAFE_MODE: '1' }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(on.LARP_SAFE_MODE, '1');

  const inherited = engine.engineEnv({ LARP_SAFE_MODE: '' }, {
    gameDir: GAME_DIR,
    env: { ...BASE_ENV, LARP_SAFE_MODE: '1' },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(inherited, 'LARP_SAFE_MODE'), false);
});

test('the Diagnostics checkbox also sets the engine log filter, and off leaves it out', () => {
  const filter = 'larp_gpu::descriptor=debug,larp_gpu::finals=debug,larp_gpu::mips=debug,info';

  const on = engine.engineEnv({ LARP_SHOWS: '1' }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(on.LARP_LOG, filter);

  const off = engine.engineEnv({ LARP_SHOWS: '' }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(Object.prototype.hasOwnProperty.call(off, 'LARP_LOG'), false);
  const absent = engine.engineEnv({}, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(Object.prototype.hasOwnProperty.call(absent, 'LARP_LOG'), false);

  // A filter the player chose in the row, or set in the environment by hand, is not overridden.
  const chosen = engine.engineEnv({ LARP_SHOWS: '1', LARP_LOG: 'warn' }, {
    gameDir: GAME_DIR,
    env: BASE_ENV,
  });
  assert.equal(chosen.LARP_LOG, 'warn');
  const handSet = engine.engineEnv({ LARP_SHOWS: '1' }, {
    gameDir: GAME_DIR,
    env: { ...BASE_ENV, LARP_LOG: 'trace' },
  });
  // The panel owns the child's environment, so a hand-set LARP_LOG is neither kept nor replaced
  // by the filter.
  assert.equal(Object.prototype.hasOwnProperty.call(handSet, 'LARP_LOG'), false);
});

test('a component row is launcher state: upscaler_accel never reaches the spawn environment', () => {
  const on = engine.engineEnv({ upscaler_accel: 'on' }, { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(Object.prototype.hasOwnProperty.call(on, 'upscaler_accel'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(on, 'LARP_UPSCALER_ACCEL'), false);
  // The engine still gets the picture rows beside it, unchanged.
  const both = engine.engineEnv({ upscaler_accel: 'on', LARP_UPSCALER: 'dlss' },
    { gameDir: GAME_DIR, env: BASE_ENV });
  assert.equal(both.LARP_UPSCALER, 'dlss');
  assert.equal(Object.keys(both).filter((key) => /accel/i.test(key)).length, 0);
});

test('the console profile defaults to Series X and never comes from a stray value', () => {
  assert.equal(engine.consoleProfile({ console: 'series-s' }), 'series-s');
  assert.equal(engine.consoleProfile({ console: 'series-x' }), 'series-x');
  assert.equal(engine.consoleProfile({}), 'series-x');
  assert.equal(engine.consoleProfile({ console: 'nonsense' }), 'series-x');
});

test('expandEnv replaces the %NAME% forms Windows expands, and leaves unknown ones', () => {
  assert.equal(engine.expandEnv('%LOCALAPPDATA%\\victory', { LOCALAPPDATA: 'C:\\L' }),
    'C:\\L\\victory');
  assert.equal(engine.expandEnv('%NOPE%\\x', {}), '%NOPE%\\x');
});
