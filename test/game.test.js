'use strict';

const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const game = require('../electron/game');

const GAME_DIR = 'C:\\Games\\GTA6';
const ENGINE = path.join(GAME_DIR, 'zx', 'ZX.exe');
const TITLE = path.join(GAME_DIR, 'game_scarlett_master.exe');

test('the normal launch is zx\\ZX.exe run with the title, execute and the console profile', () => {
  const spec = game.launchSpec({ gameDir: GAME_DIR, engine: { console: 'series-s' } });
  assert.equal(spec.file, ENGINE);
  assert.deepEqual(spec.args, ['run', TITLE, '--execute', '--console', 'series-s']);
  assert.equal(spec.cwd, GAME_DIR);
  assert.equal(spec.kind, 'game');

  // The engine defaults to Series X when the panel names nothing.
  const seriesX = game.launchSpec({ gameDir: GAME_DIR });
  assert.deepEqual(seriesX.args, ['run', TITLE, '--execute', '--console', 'series-x']);
});

test('the game is detached and not hidden: hiding would hide its own window too', () => {
  const spec = game.launchSpec({ gameDir: GAME_DIR });
  // windowsHide is STARTF_USESHOWWINDOW/SW_HIDE, which the game's window inherits; detached keeps
  // it out of the launcher's process group and gives it the console the engine frees.
  assert.equal(spec.detached, true);
  assert.equal(spec.windowsHide, false);
  assert.equal(spec.env.LARP_NO_CONSOLE, '1');

  // The custom command is started the same way.
  const custom = game.launchSpec({
    gameDir: GAME_DIR,
    customCommand: { enabled: true, command: 'start.bat' },
  });
  assert.equal(custom.detached, true);
  assert.equal(custom.windowsHide, false);
  assert.equal(custom.env.LARP_NO_CONSOLE, '1');
});

test('the engine output is captured to %LOCALAPPDATA%\\larp\\logs\\launcher-play.log', () => {
  const spec = game.launchSpec({
    gameDir: GAME_DIR,
    env: { LOCALAPPDATA: 'C:\\L', PATH: 'C:\\Windows' },
  });
  assert.equal(spec.logFile, path.join('C:\\L', 'larp', 'logs', 'launcher-play.log'));

  // The log is truncated per launch, and carries the launcher's own first line.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-log-'));
  const file = path.join(dir, 'logs', 'launcher-play.log');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'a previous run\n');
  const fd = game.openLaunchLog({ ...spec, file: ENGINE, logFile: file }, GAME_DIR);
  fs.closeSync(fd);
  const written = fs.readFileSync(file, 'utf8');
  assert.match(written, /^# .* game /);
  assert.match(written, /ZX\.exe/);
  assert.match(written, /C:\\Games\\GTA6/);
  assert.equal(written.includes('a previous run'), false);
});

test('the log is moved to launcher-play-previous.log before it is truncated', () => {
  const file = path.join('C:\\L', 'larp', 'logs', 'launcher-play.log');
  const previous = path.join('C:\\L', 'larp', 'logs', 'launcher-play-previous.log');
  assert.equal(game.previousLogFile(file), previous);
  const order = [];
  // A stubbed fs: the rename has to happen, before the truncating open, and nothing else may.
  const mocks = [
    mock.method(fs, 'mkdirSync', (target) => order.push(['mkdir', target])),
    mock.method(fs, 'existsSync', (target) => {
      order.push(['exists', target]);
      return target === file;
    }),
    mock.method(fs, 'renameSync', (from, to) => order.push(['rename', from, to])),
    mock.method(fs, 'openSync', (target, flags) => {
      order.push(['open', target, flags]);
      return 7;
    }),
    mock.method(fs, 'writeSync', () => order.push(['write'])),
  ];
  try {
    const fd = game.openLaunchLog({ file: ENGINE, logFile: file }, GAME_DIR);
    assert.equal(fd, 7);
  } finally {
    for (const stubbed of mocks) stubbed.mock.restore();
  }
  assert.deepEqual(order.map((call) => call[0]), ['mkdir', 'exists', 'rename', 'open', 'write']);
  const rename = order.find((call) => call[0] === 'rename');
  assert.deepEqual(rename, ['rename', file, previous]);
  const open = order.find((call) => call[0] === 'open');
  assert.equal(open[1], file);
  assert.equal(open[2], 'w');
});

test('a launch with no earlier log renames nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-log-first-'));
  const file = path.join(dir, 'logs', 'launcher-play.log');
  const fd = game.openLaunchLog({ ...game.launchSpec({ gameDir: GAME_DIR }), file: ENGINE, logFile: file },
    GAME_DIR);
  fs.closeSync(fd);
  assert.equal(fs.existsSync(game.previousLogFile(file)), false);
});

test('the previous run is kept: the next launch does not erase the log before it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-log-keep-'));
  const file = path.join(dir, 'launcher-play.log');
  const previous = game.previousLogFile(file);
  const spec = { ...game.launchSpec({ gameDir: GAME_DIR }), file: ENGINE, logFile: file };

  fs.writeFileSync(file, 'the run before\n');
  fs.closeSync(game.openLaunchLog(spec, GAME_DIR));
  assert.equal(fs.readFileSync(previous, 'utf8'), 'the run before\n');
  assert.equal(fs.readFileSync(file, 'utf8').includes('the run before'), false);

  // Only one log is kept: the second launch moves the first one over the older one.
  fs.closeSync(game.openLaunchLog(spec, GAME_DIR));
  assert.match(fs.readFileSync(previous, 'utf8'), /^# /);
  assert.match(fs.readFileSync(previous, 'utf8'), /ZX\.exe/);
  assert.match(fs.readFileSync(file, 'utf8'), /^# /);
});

test('the child environment is the panel: each row reaches its LARP_ variable', () => {
  const spec = game.launchSpec({
    gameDir: GAME_DIR,
    engine: {
      console: 'series-x',
      LARP_RESOLUTION: '2560x1440',
      LARP_UPSCALER: 'fsr',
      LARP_UPSCALER_SCALE: 'balanced',
      LARP_FRAME_GENERATION: '3x',
      LARP_FRAME_RATE: '40',
      LARP_SHARPENING: '0.75',
      LARP_REPLACE_STREAMS: 'on',
    },
    env: { LOCALAPPDATA: 'C:\\L', PATH: 'C:\\Windows' },
  });
  assert.equal(spec.env.LARP_RESOLUTION, '2560x1440');
  assert.equal(spec.env.LARP_UPSCALER, 'fsr');
  assert.equal(spec.env.LARP_UPSCALER_SCALE, 'balanced');
  assert.equal(spec.env.LARP_FRAME_GENERATION, '3x');
  assert.equal(spec.env.LARP_FRAME_RATE, '40');
  assert.equal(spec.env.LARP_SHARPENING, '0.75');
  // Custom prompt art is off: even a stored LARP_REPLACE_STREAMS row is dropped, dynamic prompts set.
  assert.equal(Object.prototype.hasOwnProperty.call(spec.env, 'LARP_REPLACE_STREAMS'), false);
  assert.equal(spec.env.LARP_PROMPTS, 'auto');
  assert.equal(spec.env.LARP_CACHE_DIR, path.join(GAME_DIR, 'cache'));
  assert.equal(spec.env.LARP_SHADER_REPLACE, path.join(GAME_DIR, 'shader-replace'));
  assert.equal(spec.env.PATH, 'C:\\Windows');
});

test('a custom command replaces the engine line but keeps the same environment', () => {
  const spec = game.launchSpec({
    gameDir: GAME_DIR,
    engine: { LARP_RESOLUTION: '3840x2160' },
    customCommand: { enabled: true, command: 'start.bat --windowed' },
  });
  assert.equal(spec.file, 'cmd.exe');
  assert.deepEqual(spec.args, ['/c', 'start.bat --windowed']);
  assert.equal(spec.cwd, GAME_DIR);
  assert.equal(spec.kind, 'command');
  assert.equal(spec.env.LARP_RESOLUTION, '3840x2160');

  // An empty command is no command: the normal launch, not `cmd.exe /c ""`.
  const empty = game.launchSpec({
    gameDir: GAME_DIR,
    customCommand: { enabled: true, command: '  ' },
  });
  assert.equal(empty.kind, 'game');
});

// ---------------------------------------------------------------------------------------
// Play's launch guard: what the process query means
// ---------------------------------------------------------------------------------------
test('a failed running-process check refuses Play and names the check', () => {
  const decision = game.launchDecision(null);
  assert.equal(decision.action, 'refuse');
  assert.match(decision.message, /running-process check could not be made/);
});

test('no running game lets Play start', () => {
  assert.deepEqual(game.launchDecision([]), { action: 'start' });
});

test('a running game asks to close it and start again', () => {
  assert.deepEqual(game.launchDecision([101, 102]), { action: 'restart' });
});

// ---------------------------------------------------------------------------------------
// Swapping a staged build in, under zx\
// ---------------------------------------------------------------------------------------
function dump() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-swap-'));
  fs.writeFileSync(path.join(folder, 'game_scarlett_master.exe'), 'MZ');
  fs.mkdirSync(path.join(folder, 'zx'));
  fs.writeFileSync(path.join(folder, 'zx', 'ZX.exe'), 'MZ-old');
  return folder;
}

test('zx\\ZX-pending.exe is installed as zx\\ZX.exe and the old build kept', async () => {
  const dir = dump();
  fs.writeFileSync(path.join(dir, 'zx', 'ZX-pending.exe'), 'MZ-new');
  const notes = await game.prepareLaunch(dir);
  assert.match(notes.join(' '), /ZX-pending\.exe was swapped in/);
  assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe'), 'utf8'), 'MZ-new');
  assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe.bak'), 'utf8'), 'MZ-old');
  assert.equal(fs.existsSync(path.join(dir, 'zx', 'ZX-pending.exe')), false);
});

test('a staged zx\\ZX.exe.new is installed and the old build kept', async () => {
  const dir = dump();
  fs.writeFileSync(path.join(dir, 'zx', 'ZX.exe.new'), 'MZ-downloaded');
  const notes = await game.prepareLaunch(dir);
  assert.match(notes.join(' '), /downloaded ZX\.exe was installed/);
  assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe'), 'utf8'), 'MZ-downloaded');
  assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe.bak'), 'utf8'), 'MZ-old');
});

test('a file without an MZ header is never installed over the engine', async () => {
  const dir = dump();
  fs.writeFileSync(path.join(dir, 'zx', 'ZX-pending.exe'), 'not a program');
  await assert.rejects(() => game.prepareLaunch(dir), /not a program/);
  assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe'), 'utf8'), 'MZ-old');

  fs.unlinkSync(path.join(dir, 'zx', 'ZX-pending.exe'));
  fs.writeFileSync(path.join(dir, 'zx', 'ZX.exe.new'), 'not a program');
  await assert.rejects(() => game.prepareLaunch(dir), /not a program/);
  assert.equal(fs.existsSync(path.join(dir, 'zx', 'ZX.exe.new')), false);
  assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe'), 'utf8'), 'MZ-old');
});

test('an empty staging folder prepares nothing', async () => {
  const dir = dump();
  assert.deepEqual(await game.prepareLaunch(dir), []);
});
