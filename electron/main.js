'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const configStore = require('./config');
const component = require('./component');
const { isRowVisible, loadLayout, allRows } = require('./layout');
const updater = require('./updater');
const game = require('./game');
const gamePicker = require('./game-pick');
const saves = require('./saves');
const { beginCheck, createGpuSetup } = require('./gpu');
const { afterRendererReady } = require('./startup');
const selfUpdate = require('./self-update');

const APP_TITLE = 'ZeeX — VI Launcher';

// ---------------------------------------------------------------------------------------
// Startup timing: one small startup.json per run, beside the launcher's own files. `start` is
// the process's own start (uptime is measured from it), so a wrapper's unpacking is visible in
// the gap between the launcher being started and this file's `startedAt`.
// ---------------------------------------------------------------------------------------
const STARTED_AT = Date.now() - Math.round(process.uptime() * 1000);
const marks = new Map([['start', STARTED_AT]]);
const MEASURE = process.argv.includes('--measure');
let startupWritten = false;

function mark(name, at = Date.now()) {
  marks.set(name, at);
}

function writeStartupReport(force = false) {
  if (startupWritten || !where) return;
  // The frame is on the screen once both are known: the window's own show() and the renderer's
  // first frame. Whichever arrives second writes the file (a broken renderer still gets one after
  // three seconds, from the fallback).
  if (!force && (!marks.has('shown') || !marks.has('firstPaint'))) return;
  startupWritten = true;
  const since = {};
  for (const [name, at] of marks) since[name] = at - STARTED_AT;
  const report = {
    startedAt: STARTED_AT,
    uptimeAtStartMs: Math.round(STARTED_AT ? process.uptime() * 1000 : 0),
    marks: Object.fromEntries(marks),
    sinceStartMs: since,
    executable: process.execPath,
    packaged: app.isPackaged,
    // Which layout the panel was built from, and whether the portable wrapper named a folder: the
    // only thing keyed to the executable's path.
    layoutFile,
    portableDir: process.env.PORTABLE_EXECUTABLE_DIR || null,
  };
  const json = `${JSON.stringify(report, null, 2)}\n`;
  try {
    fs.writeFileSync(path.join(where.home, 'startup.json'), json, 'utf8');
  } catch (error) {
    // a report that cannot be written is no reason to fail a start
  }
  process.stdout.write(`startup ${since.firstPaint || 0} ms to first paint ` +
    `(${JSON.stringify(since)})\n`);
  if (MEASURE) setTimeout(() => app.quit(), 600);
}
const SHOTS_MODE = process.argv.includes('--shots');
// A verification hook (the packaged build included): save the panel, start Play once, write the
// outcome beside launcher.json and quit. The game is detached, so it stays up after the launcher.
const PLAY_ONCE = process.argv.includes('--play-once');
const LAUNCHER_PAGE = {
  title: 'Launcher',
  subtitle: 'Startup behaviour and the folders it uses.',
  launcher: true,
  group: 'settings',
  sections: [],
};

let win = null;
let layoutFile = '';
let where = null;
let config = null;
let layout = null;
let rows = [];
let values = {};
let baseline = {};
let initial = {};
let gameDir = '';
let gameFound = false;
// The launcher's own updates: electron-updater for an installed build, the GitHub API for the
// portable (it has no installer to run) and for a source run.
const PORTABLE = selfUpdate.isPortable(process.env);
let selfUpdater = null;
let selfUpdateTimer = null;
let homeProblem = '';
let running = false;
let launching = false;
let pollTimer = null;
let quitting = false;
let boundsTimer = null;

const state = {
  status: { text: 'Ready.', error: false },
  updateStatus: '',
  pickError: '',
};

// The engine's download, as the DETAILS card draws it: nothing at all when idle, a percentage
// while the bytes arrive, and one short line for what happened. Kept beside `gpuSetup` because
// both are pushed to the renderer on the same `state` channel. `latest`/`checkedAt` are the
// ENGINE card's own: the newest tag a check found and when that check ran; `checking` disables
// the card's button for the whole check, download included.
const ENGINE_UPDATE_IDLE = {
  phase: 'idle',
  percent: null,
  received: 0,
  total: null,
  error: '',
  latest: '',
  latestAt: '',
  checkedAt: '',
  checking: false,
};
const engineUpdate = { ...ENGINE_UPDATE_IDLE };

// What the ENGINE card draws from launcher.json: the record the updater wrote when it last
// downloaded a build (`version`, `sha256`, `at`). The file itself carries no version resource.
function resetEngineProgress() {
  engineUpdate.phase = 'idle';
  engineUpdate.percent = null;
  engineUpdate.received = 0;
  engineUpdate.total = null;
  engineUpdate.error = '';
}

// ZX.exe as the card measures it: the only identity the file itself has (its size and modified
// time). Null when there is no engine file to stat.
function engineFileInfo() {
  if (!gameFound) return null;
  try {
    const info = fs.statSync(configStore.engineExe(gameDir));
    return { size: info.size, modified: new Date(info.mtimeMs).toISOString() };
  } catch (error) {
    return null;
  }
}

// NVIDIA's shader heap: checked when the panel is up and after an engine install. The one
// automatic elevation per session lives inside this object; its state is pushed to the card.
const gpuSetup = createGpuSetup({
  onState: () => {
    if (win && !win.isDestroyed()) pushState();
  },
});

// ---------------------------------------------------------------------------------------
// Startup state
// ---------------------------------------------------------------------------------------
// A page marked `dev` is engine tuning and diagnostics: it is offered only while the launcher's
// developer mode is on. The rows of a hidden page are not loaded either, so a save never writes
// a setting the player cannot see.
function visiblePages() {
  return layout.pages.filter((page) => !page.dev || config.developer);
}

function pageRows() {
  return allRows(visiblePages());
}

function visibleRows() {
  return rows.filter((row) => isRowVisible(row, values));
}

function isDirty() {
  return visibleRows().some((row) => values[row.key] !== baseline[row.key]);
}

function setStatus(text, error = false) {
  state.status = { text, error: !!error };
  if (win && !win.isDestroyed()) win.webContents.send('status', state.status);
}

// Rows for the pages on screen now. `keepEdits` carries edits already made in the panel over to
// the new row set, so turning developer mode on or off never throws them away.
//
// The values are launcher state in launcher.json, not the engine's own file (larp has no settings
// file the panel can write). A row with nothing stored shows its default; the baseline is what is
// stored, so Save is off until a row differs from it.
function loadEngine({ keepStatus = false, keepEdits = false } = {}) {
  const previous = values;
  rows = pageRows();
  const loaded = {};
  for (const row of rows) {
    const stored = config.engine[row.key];
    const known = row.choices.some((choice) => choice.value === stored);
    loaded[row.key] = known ? stored : row.default;
  }
  const shown = {};
  for (const row of rows) {
    shown[row.key] = keepEdits && Object.prototype.hasOwnProperty.call(previous, row.key)
      ? previous[row.key]
      : loaded[row.key];
  }
  values = shown;
  initial = { ...loaded };
  baseline = { ...loaded };
  if (!keepStatus) setStatus(`Launch settings loaded from ${where.configFile}.`);
}

function refreshGameDir() {
  const resolved = configStore.resolveGameDir(config);
  gameFound = resolved.found;
  gameDir = resolved.found ? resolved.dir : (config.gameDir || '');
  if (resolved.found && config.gameDir !== resolved.dir) {
    config.gameDir = resolved.dir;
    try {
      configStore.writeConfig(config);
    } catch (error) {
      // a config that cannot be written is not worth refusing to start over
    }
  }
}

// What the window may draw before the panel work has run: the shell only. The renderer waits for
// the full state a few milliseconds later, so the window is never held back by the settings file,
// the game folder or the update check.
function loadingSnapshot() {
  return {
    title: APP_TITLE,
    loading: true,
    pages: [],
    values: {},
    baseline: {},
    initial: {},
    dirty: false,
    gameDir: '',
    gameFound: false,
    engineInstalled: false,
    pickError: '',
    configPath: where ? where.configFile : '',
    settingsFolder: where ? where.home : '',
    layoutError: null,
    layoutNotes: [],
    launcher: {
      autoUpdate: config.autoUpdate,
      developer: config.developer,
      customCommand: { ...config.customCommand },
    },
    update: null,
    running: false,
    gpu: gpuSetup.snapshot(),
    engineUpdate: { ...engineUpdate },
    engineFile: null,
    status: state.status,
  };
}

function snapshot() {
  if (!layout) return loadingSnapshot();
  return {
    title: APP_TITLE,
    pages: [...visiblePages(), LAUNCHER_PAGE],
    values,
    baseline,
    initial,
    dirty: isDirty(),
    gameDir,
    gameFound,
    engineInstalled: gameFound && configStore.hasExe(gameDir),
    pickError: state.pickError,
    selfUpdate: selfUpdater ? selfUpdater.snapshot() : null,
    configPath: where.configFile,
    settingsFolder: where.home,
    layoutError: layout.error,
    layoutNotes: layout.notes,
    launcher: {
      autoUpdate: config.autoUpdate,
      developer: config.developer,
      customCommand: { ...config.customCommand },
    },
    update: config.update,
    running,
    gpu: gpuSetup.snapshot(),
    engineUpdate: { ...engineUpdate },
    engineFile: engineFileInfo(),
    status: state.status,
  };
}

function pushState() {
  if (win && !win.isDestroyed()) win.webContents.send('state', snapshot());
}

// ---------------------------------------------------------------------------------------
// Launcher state save
// ---------------------------------------------------------------------------------------
// After a save launcher.json holds what every visible row showed. A hidden row was not written:
// its shown value goes back to what was loaded, and its baseline stays as it was.
function acceptSaved() {
  const shown = new Set(visibleRows().map((row) => row.key));
  for (const row of rows) {
    if (shown.has(row.key)) {
      baseline[row.key] = values[row.key];
      initial[row.key] = values[row.key];
    } else {
      values[row.key] = initial[row.key];
    }
  }
}

// The rows Play applies: only what the panel shows now (a developer row hidden by the toggle is
// not injected into the child's environment).
function engineState() {
  const state = {};
  for (const row of visibleRows()) state[row.key] = values[row.key];
  return state;
}

function saveSettings() {
  if (!isDirty()) return { ok: true, wrote: false, message: 'No changes to save.' };
  const home = configStore.ensureHome(process.env);
  if (!home.ok) return { ok: false, error: home.error };
  const previous = { ...config.engine };
  config.engine = { ...config.engine, ...engineState() };
  try {
    configStore.writeConfig(config);
  } catch (error) {
    config.engine = previous;
    return { ok: false, error: `Could not write ${where.configFile}: ${error.message}` };
  }
  acceptSaved();
  return { ok: true, wrote: true, message: `Saved ${where.configFile}.` };
}

// ---------------------------------------------------------------------------------------
// The game executable
// ---------------------------------------------------------------------------------------
// The native picker. Only in a source run (never in the packaged launcher) a queue of paths can
// stand in for it, so a window test can drive the whole flow headless.
const TEST_PICKS = !app.isPackaged && process.env.ZEEX_PICK_FILE != null
  ? process.env.ZEEX_PICK_FILE.split(';')
  : null;
let testPick = 0;

async function openGameFileDialog() {
  if (TEST_PICKS) return TEST_PICKS[testPick++] || '';
  const result = await dialog.showOpenDialog(win, {
    title: `Select ${configStore.GAME_EXE}`,
    properties: ['openFile'],
    filters: [{ name: 'Game executable', extensions: ['exe'] }],
    ...(gameDir ? { defaultPath: gameDir } : {}),
  });
  if (result.canceled || !result.filePaths.length) return '';
  return result.filePaths[0];
}

// The folder is taken, remembered, and the engine is fetched at once if it is not there yet:
// a player who has never installed ZX.exe should not have to restart to get it.
async function adoptGameDir(dir) {
  config.gameDir = dir;
  try {
    configStore.writeConfig(config);
  } catch (error) {
    setStatus(`Could not remember the folder: ${error.message}`, true);
  }
  try {
    configStore.writeGameDirFile(dir);
  } catch (error) {
    setStatus(`Could not record the folder for other tools: ${error.message}`, true);
  }
  refreshGameDir();
  state.pickError = '';
  pushState();

  const hadEngine = configStore.hasExe(gameDir);
  if (hadEngine) setStatus(`Game folder: ${gameDir}`);
  else {
    setStatus('Downloading the engine…');
    pushState();
  }
  await runUpdateCheck({ quiet: true });
  await installStagedEngine();
  if (!configStore.hasExe(gameDir) && !state.status.error) {
    // The check said nothing went wrong but there is still no engine (a repository that cannot be
    // reached, or a download that could not be installed): say plainly that Play is off and why.
    setStatus('The engine is not installed yet — Save and play installs it once the download ' +
      'finishes.', true);
  }
  pushState();
}

// A staged engine (zx\ZX.exe.new) is installed at once when there is no zx\ZX.exe at all: a
// player who has just asked for it should not have to close and reopen the launcher, and Play
// stays off for a file that is not there. An update of an existing install stays staged for the
// next play.
async function installStagedEngine() {
  if (!gameFound || configStore.hasExe(gameDir)) return false;
  if (!fs.existsSync(configStore.stagedExe(gameDir))) return false;
  try {
    await game.prepareLaunch(gameDir);
  } catch (error) {
    setStatus(`Could not install the downloaded ${configStore.EXE_NAME}: ${error.message}`, true);
    return false;
  }
  refreshGameDir();
  if (!configStore.hasExe(gameDir)) return false;
  state.pickError = '';
  // The download this card was describing has just been installed: there is nothing left to say.
  // The newest-release value stays: it is still the last release a check found.
  resetEngineProgress();
  setStatus('The engine was installed; Save and play starts it.');
  // A new/renamed engine can be missing from the driver's profile: check again (no admin).
  gpuSetup.check({ engine: configStore.engineExe(gameDir) }).catch(() => {});
  pushState();
  return true;
}

// Asked for by the first-run modal and by the header's link; a refusal reopens the picker.
async function pickGame() {
  const picked = await gamePicker.askForGame({
    openFile: openGameFileDialog,
    inform: (message) => {
      state.pickError = message;
      setStatus(message, true);
      pushState();
    },
  });
  if (picked.ok) {
    await adoptGameDir(picked.dir);
    return { ok: true };
  }
  state.pickError = '';
  setStatus('The game folder is not chosen yet.', false);
  pushState();
  return { ok: false, cancelled: true };
}

function startRunningPoll() {
  if (pollTimer) clearInterval(pollTimer);
  let sawGame = false;
  let emptyTicks = 0;
  let nullTicks = 0;
  pollTimer = setInterval(() => {
    const pids = game.gameProcesses(gameDir);
    if (pids === null) {
      // Consecutive failed checks only: one flaky query must not end the poll, but three in a row
      // (~6 s) means the check is unavailable and the user has to be told why Play may refuse.
      nullTicks += 1;
      if (nullTicks < 3) return;
      clearInterval(pollTimer);
      pollTimer = null;
      // A definite earlier answer that the game was up wins over the missing answer.
      if (!sawGame) running = false;
      setStatus('The running-process check could not be made — the game state is unknown.', true);
      pushState();
      return;
    }
    nullTicks = 0;
    if (pids.length > 0) {
      sawGame = true;
      emptyTicks = 0;
      return;
    }
    emptyTicks += 1;
    if (emptyTicks < (sawGame ? 2 : 5)) return;
    clearInterval(pollTimer);
    pollTimer = null;
    running = false;
    setStatus(sawGame ? 'The game exited.' : 'The game exited, or did not start.');
    pushState();
  }, 1500);
}

async function saveAndPlay(customCommand = null) {
  if (launching) {
    setStatus('A launch is already in progress.', true);
    return { ok: false, error: 'A launch is already in progress.' };
  }
  launching = true;
  try {
    if (customCommand && typeof customCommand === 'object') {
      config.customCommand = {
        enabled: !!customCommand.enabled,
        command: typeof customCommand.command === 'string' ? customCommand.command : '',
      };
      try {
        configStore.writeConfig(config);
      } catch (error) {
        // the launch still uses this value; only its persistence is lost
      }
    }
    if (running) {
      setStatus('A run is already up.', true);
      return { ok: false };
    }
    if (!gameFound) {
      const picked = await pickGame();
      if (!picked.ok) {
        setStatus('The game folder is not chosen yet — the engine needs it to start.', true);
        return { ok: false };
      }
    }
    if (!configStore.hasExe(gameDir)) {
      setStatus('The engine is not installed yet — Save and play installs it once the ' +
        'download finishes.', true);
      return { ok: false };
    }

    const pids = game.gameProcesses(gameDir);
    const decision = game.launchDecision(pids);
    if (decision.action === 'refuse') {
      setStatus(decision.message, true);
      return { ok: false };
    }
    if (decision.action === 'restart') {
      const answer = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'ZeeX',
        message: 'A run is already up — close it and start again?',
        detail: `Only ${configStore.EXE_NAME} processes started from ${gameDir} are closed.`,
        buttons: ['Close it and start again', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (answer.response !== 0) {
        setStatus('Left the running game alone.');
        return { ok: false };
      }
      const failures = game.killProcesses(pids);
      if (failures.length > 0) setStatus(`Could not end pid ${failures.join(', ')}.`, true);
      if (!(await game.waitForNoGame(gameDir, 6))) {
        setStatus('The running game did not end — not starting another.', true);
        return { ok: false };
      }
    }

    try {
      const notes = await game.prepareLaunch(gameDir);
      if (notes.length > 0) setStatus(notes.join(' '));
    } catch (error) {
      setStatus(error.code === 'EXE_MISSING'
        ? error.message
        : `Could not install the staged ${configStore.EXE_NAME}: ${error.message}`, true);
      return { ok: false };
    }

    // A swapped-in engine may not be named by the driver's profile yet. Start the check/fix
    // without awaiting it: a UAC prompt must never hold the launch. The DETAILS row says
    // "waiting for the admin prompt" while it runs.
    beginCheck(gpuSetup, configStore.engineExe(gameDir));

    const saved = saveSettings();
    if (!saved.ok) {
      setStatus(saved.error, true);
      return { ok: false };
    }

    // A component row is launcher state the engine never sees: Play installs what it names into
    // zx\ or takes it out again, a handful of copies before the spawn. A failure here is the
    // status line only - the launch goes on, just without the component. The rows are read from
    // the layout, so a second component row needs no change here.
    const now = engineState();
    const componentRows = visibleRows().filter((row) => row.type === 'component');
    const pending = componentRows.filter((row) => now[row.key] === 'on' &&
      component.hasComponent(row.component) &&
      component.state(gameDir, row.component) !== 'installed');
    // The copy runs on the main process while the window is already up, and it is a few hundred
    // megabytes on a slow disk: say what is happening before the first byte moves, so the copy
    // cannot look like a hang.
    if (pending.length > 0) {
      setStatus('Installing the accelerated upscaler…');
      pushState();
    }
    for (const row of componentRows) {
      const applied = component.sync({
        gameDir,
        home: configStore.paths().home,
        id: row.component,
        enabled: now[row.key] === 'on',
      });
      if (applied.notes.length > 0) setStatus(applied.notes.join(' '));
      if (applied.error) setStatus(applied.error, true);
    }
    pushState();

    try {
      const started = await game.launchGame({
        gameDir,
        engine: engineState(),
        customCommand: config.customCommand,
      });
      running = true;
      startRunningPoll();
      setStatus(started.kind === 'command'
        ? `Started the custom launch command, pid ${started.pid}. This window stays open.`
        : `Running, pid ${started.pid}. This window stays open.`);
      pushState();
      return { ok: true, saved: saved.message };
    } catch (error) {
      setStatus(`Could not start: ${error.message}`, true);
      return { ok: false };
    }
  } finally {
    launching = false;
  }
}

// ---------------------------------------------------------------------------------------
// --play-once: the verification hook, not a player's path.
// ---------------------------------------------------------------------------------------
async function playOnce() {
  const result = await saveAndPlay(null);
  const report = {
    at: new Date().toISOString(),
    gameDir,
    engine: gameDir ? configStore.engineExe(gameDir) : '',
    result,
  };
  try {
    fs.writeFileSync(path.join(where.home, 'play-once.json'),
      `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  } catch (error) {
    // the stdout line still carries the outcome
  }
  process.stdout.write(`play-once ${JSON.stringify(report)}\n`);
  setTimeout(() => {
    quitting = true;
    app.quit();
  }, 1500);
}

// ---------------------------------------------------------------------------------------
// Auto update
// ---------------------------------------------------------------------------------------
let updateBusy = false;

async function runUpdateCheck({ quiet = false } = {}) {
  // One engine check at a time: a press while the startup check is running joins it rather than
  // starting a second.
  if (updateBusy) return { ok: false, busy: true };
  // Nothing to check against; the card's button is off for the same reason.
  if (SHOTS_MODE || !gameFound) return { ok: false, error: 'no game folder' };
  updateBusy = true;
  // Nothing from the previous run but the identity the card keeps: the card starts silent, so a
  // stale "42 %" never reappears over a check that has not reached its download yet.
  resetEngineProgress();
  engineUpdate.checking = true;
  if (!quiet) setStatus('Checking GitHub for a newer engine…');
  pushState();
  try {
    const result = await updater.checkForUpdate({
      gameDir,
      config,
      env: process.env,
      tokenFile: where.tokenFile,
      // Already throttled in the updater (a whole percent, at most four a second), so this is a
      // handful of snapshots, not a stream of them. Play is never waiting on any of it.
      onProgress: (progress) => {
        engineUpdate.phase = 'downloading';
        engineUpdate.received = Number(progress.received) || 0;
        engineUpdate.total = Number.isFinite(progress.total) ? progress.total : null;
        engineUpdate.percent = Number.isFinite(progress.percent) ? progress.percent : null;
        pushState();
      },
    });
    config.lastUpdateCheck = new Date().toISOString();
    // The ENGINE card's "found" value: the newest tag this check saw, kept when a later check
    // fails. It is the check's finding, not an install record.
    engineUpdate.checkedAt = config.lastUpdateCheck;
    if (result.latest) {
      engineUpdate.latest = String(result.latest);
      engineUpdate.latestAt = config.lastUpdateCheck;
    }
    if (result.update) config.update = result.update;
    try {
      configStore.writeConfig(config);
    } catch (error) {
      // the status already tells the story of the check itself
    }
    state.updateStatus = result.status;
    if (result.downloaded) {
      // The bytes arrived: one short line, and the percentage row is done.
      engineUpdate.phase = 'done';
      engineUpdate.percent = 100;
      engineUpdate.total = engineUpdate.total || engineUpdate.received;
      setStatus('Updated — installs on next play');
    } else if (/update download failed|update rejected/.test(result.status)) {
      // The existing failure text, in the card and in the footer alike.
      engineUpdate.phase = 'failed';
      engineUpdate.error = result.status;
      setStatus(result.status, true);
    } else {
      resetEngineProgress();
      setStatus(result.status, /failed|rejected/.test(result.status));
    }
    pushState();
    return { ok: true, status: result.status, latest: engineUpdate.latest };
  } catch (error) {
    // A check that throws still leaves the card truthful rather than spinning on "Updating…".
    engineUpdate.checkedAt = new Date().toISOString();
    engineUpdate.phase = 'failed';
    engineUpdate.error = `update check failed (${error.message})`;
    setStatus(engineUpdate.error, true);
    pushState();
    return { ok: false, error: engineUpdate.error };
  } finally {
    engineUpdate.checking = false;
    updateBusy = false;
    pushState();
  }
}

// ---------------------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------------------
function clampBounds(saved) {
  const displays = screen.getAllDisplays();
  const width = Math.max(configStore.WINDOW_MIN.width, Math.min(saved.width || 1000, 6000));
  const height = Math.max(configStore.WINDOW_MIN.height, Math.min(saved.height || 740, 4000));
  let x = Number.isFinite(saved.x) ? saved.x : undefined;
  let y = Number.isFinite(saved.y) ? saved.y : undefined;
  if (x !== undefined && y !== undefined) {
    const visible = displays.some((display) => {
      const area = display.workArea;
      return x + 80 < area.x + area.width && x + width - 80 > area.x &&
        y + 40 < area.y + area.height && y + height - 40 > area.y;
    });
    if (!visible) {
      x = undefined;
      y = undefined;
    }
  }
  return { width, height, x, y };
}

function rememberBounds() {
  if (!win || win.isDestroyed() || win.isMaximized() || win.isMinimized()) return;
  const bounds = win.getBounds();
  config.window = {
    x: bounds.x,
    y: bounds.y,
    width: Math.max(configStore.WINDOW_MIN.width, bounds.width),
    height: Math.max(configStore.WINDOW_MIN.height, bounds.height),
  };
  try {
    configStore.writeConfig(config);
  } catch (error) {
    // losing a window position is not worth an error dialog
  }
}

function scheduleBoundsSave() {
  if (boundsTimer) clearTimeout(boundsTimer);
  boundsTimer = setTimeout(rememberBounds, 500);
}

// Everything the first screen needs, run once the window is on the screen. Until it is done, a
// `state:get` waits here instead of the window waiting on it.
let panelReady = false;
let panelReadyResolve = null;
const panelWork = new Promise((resolve) => { panelReadyResolve = resolve; });

async function startPanel() {
  if (panelReady) return;
  try {
    // A layout.json beside the exe overrides the copy shipped inside the app.
    const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
    const beside = path.join(exeDir, 'layout.json');
    const embedded = path.join(__dirname, '..', 'src', 'layout.json');
    layoutFile = fs.existsSync(beside) ? beside : embedded;
    layout = loadLayout(layoutFile);
    refreshGameDir();
    loadEngine({ keepStatus: true });
  } catch (error) {
    setStatus(`Could not read the launch settings: ${error.message}`, true);
  } finally {
    panelReady = true;
    panelReadyResolve();
  }
  mark('panelReady');
  writeStartupReport();
  if (homeProblem) {
    setStatus(homeProblem, true);
  } else if (!gameFound) {
    setStatus('The game folder is not chosen yet — choose the folder first.', true);
  }
  if (win && !win.isDestroyed()) pushState();
  // NVIDIA shader heap: a read-only query, then the one automatic elevation if it is missing.
  // With no engine yet this still settles the row ("the engine is not installed", or not needed).
  gpuSetup.check({
    engine: gameFound && configStore.hasExe(gameDir) ? configStore.engineExe(gameDir) : '',
  }).catch(() => {});
  // The launcher's own update check: a few seconds after the window is up, and never in the way
  // of the first paint. Screenshots never reach for the network.
  if (!SHOTS_MODE && selfUpdater && !selfUpdateTimer) {
    selfUpdateTimer = setTimeout(() => {
      selfUpdateTimer = null;
      selfUpdater.check().catch(() => {});
    }, 3000);
  }
  // An engine staged by an earlier run (the launcher was closed before it could be swapped in)
  // is installed now, so the first start after the download can play.
  if (gameFound && !configStore.hasExe(gameDir)) installStagedEngine().catch(() => {});
}

function createWindow() {
  const bounds = clampBounds(config.window || {});
  win = new BrowserWindow({
    ...bounds,
    minWidth: configStore.WINDOW_MIN.width,
    minHeight: configStore.WINDOW_MIN.height,
    frame: false,
    transparent: true,
    // The window's own colour before the page paints: the app's deepest background, so a frame
    // that arrives before the gradient is dark, never white.
    backgroundColor: '#04070B',
    resizable: true,
    maximizable: true,
    show: false,
    title: APP_TITLE,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  mark('windowCreated');

  // The window goes up at the first of these two: the document is loaded (its background is in
  // the CSS, and the window's own colour is the same dark) or its first frame is ready. It is
  // never held back for the game folder, the settings file or an update check; those start here.
  let shownWindow = false;
  const showWindow = (why) => {
    if (shownWindow) return;
    shownWindow = true;
    mark(why);
    win.show();
    mark('shown');
    writeStartupReport();
    setTimeout(() => writeStartupReport(true), 3000);
    startPanel();
  };
  win.webContents.once('did-finish-load', () => {
    mark('didFinishLoad');
    showWindow('shownOnLoad');
  });
  win.once('ready-to-show', () => showWindow('shownOnReady'));
  win.on('resize', scheduleBoundsSave);
  win.on('move', scheduleBoundsSave);
  win.on('maximize', () => win.webContents.send('window:state', { maximized: true }));
  win.on('unmaximize', () => win.webContents.send('window:state', { maximized: false }));

  win.on('close', (event) => {
    if (quitting || SHOTS_MODE) return;
    rememberBounds();
    if (!isDirty()) {
      quitting = true;
      return;
    }
    event.preventDefault();
    win.webContents.send('close-request', { dirty: true });
  });

  win.on('closed', () => {
    win = null;
  });
}

// ---------------------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------------------
// The live saves and the store, found when the Save manager asks for them — never at startup, so
// the first paint is unchanged. The saves are larp's: <local>\larp\data\<title id>\saves. The
// store is the folder `ZeeX\scripts\zx-save-safe.sh` writes.
function saveRoots() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const data = path.join(local, 'larp', 'data');
  let live = '';
  try {
    for (const entry of fs.readdirSync(data, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(data, entry.name, 'saves');
      if (fs.existsSync(candidate)) {
        live = candidate;
        break;
      }
    }
  } catch (error) {
    live = '';
  }
  return { saves: live, store: path.join(local, 'victory', 'save-safe') };
}

// A save written while the title runs is a torn one: every save action refuses while it is up.
// The same helper Play uses decides that, so the two can never disagree; `null` is the "cannot
// tell" answer, which the save module refuses on too.
function gameRunning() {
  return game.gameRunning(gameDir);
}

function registerIpc() {
  ipcMain.handle('state:get', () => (panelReady ? snapshot() : loadingSnapshot()));

  ipcMain.on('window:first-paint', (event, at) => {
    mark('firstPaint', Number.isFinite(Number(at)) ? Number(at) : Date.now());
    writeStartupReport();
  });

  ipcMain.on('value:set', (event, { key, value }) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return;
    values[key] = typeof value === 'string' ? value : String(value);
    pushState();
  });

  ipcMain.handle('settings:save', () => {
    const result = saveSettings();
    setStatus(result.ok ? result.message : result.error, !result.ok);
    pushState();
    return result;
  });

  ipcMain.handle('settings:save-and-play', async (event, customCommand) => {
    const result = await saveAndPlay(customCommand);
    return result;
  });

  ipcMain.handle('launcher:set-auto-update', async (event, enabled) => {
    config.autoUpdate = !!enabled;
    try {
      configStore.writeConfig(config);
    } catch (error) {
      setStatus(`Could not save the launcher setting: ${error.message}`, true);
      return { ok: false };
    }
    pushState();
    if (config.autoUpdate) await runUpdateCheck({ quiet: false });
    return { ok: true };
  });

  // The page set and the rows follow the toggle at once: no restart, and only launcher.json
  // records the choice.
  ipcMain.handle('launcher:set-developer', (event, enabled) => {
    config.developer = !!enabled;
    try {
      configStore.writeConfig(config);
    } catch (error) {
      setStatus(`Could not save the launcher setting: ${error.message}`, true);
      return { ok: false };
    }
    loadEngine({ keepStatus: true, keepEdits: true });
    setStatus(config.developer
      ? 'Developer mode on: engine tuning and diagnostics are shown.'
      : 'Developer mode off.');
    pushState();
    return { ok: true };
  });

  ipcMain.handle('launcher:set-custom', (event, payload) => {
    config.customCommand = {
      enabled: !!(payload && payload.enabled),
      command: payload && typeof payload.command === 'string' ? payload.command : '',
    };
    try {
      configStore.writeConfig(config);
    } catch (error) {
      setStatus(`Could not save the launcher setting: ${error.message}`, true);
      return { ok: false };
    }
    pushState();
    return { ok: true };
  });

  ipcMain.handle('game:choose', () => pickGame());

  // The DETAILS card's Set up button: the same elevated step, on the player's press.
  ipcMain.handle('gpu:setup', async () => {
    const result = await gpuSetup.fix();
    const ok = result.phase === 'set';
    setStatus(ok
      ? 'GPU shader heap is set.'
      : result.phase === 'skipped'
        ? 'GPU setup skipped — the game may crash after a few minutes.'
        : `GPU setup failed: ${result.detail || 'unknown error'}`, !ok);
    pushState();
    return { ok, state: result };
  });

  // The ENGINE card's Check again: the same release check the startup run uses, on demand. The
  // busy guard inside runUpdateCheck keeps a second press from starting another one.
  ipcMain.handle('engine:check', async () => runUpdateCheck({ quiet: false }));

  // The launcher's own update, on demand from the Launcher page.
  ipcMain.handle('self:check', async () => {
    const snapshot = await selfUpdater.check();
    return { ok: snapshot.phase !== 'error', state: snapshot };
  });
  ipcMain.handle('self:download', async () => {
    const snapshot = await selfUpdater.download();
    return { ok: snapshot.phase !== 'error', state: snapshot };
  });
  ipcMain.handle('self:install', () => ({ ok: selfUpdater.install() }));
  ipcMain.on('self:open', () => {
    shell.openExternal(selfUpdater.snapshot().releaseUrl).catch(() => {});
  });

  ipcMain.on('folder:open', () => {
    const target = gameFound ? gameDir : where.home;
    shell.openPath(target).then((error) => {
      if (error) setStatus(`Could not open ${target}: ${error}`, true);
    });
  });

  ipcMain.on('logs:open', () => {
    const logs = path.join(gameDir || '', 'logs');
    const target = gameFound && fs.existsSync(logs) ? logs : where.home;
    if (target === where.home) {
      const home = configStore.ensureHome(process.env);
      if (!home.ok) {
        setStatus(home.error, true);
        return;
      }
    }
    shell.openPath(target).then((error) => {
      if (error) setStatus(`Could not open ${target}: ${error}`, true);
    });
  });

  // The Save manager's list: read when its page opens, never folded into `state:get`, so nothing
  // about it can reach the first paint. Both halves are returned even when one refuses; the
  // refusal is the message, and the page shows it instead of a list.
  ipcMain.handle('saves:list', () => {
    const roots = saveRoots();
    // One process check for both halves: it is the only slow part of the list.
    const running = gameRunning();
    const isRunning = () => running;
    const live = saves.liveSaves({ saves: roots.saves, running: isRunning });
    const kept = saves.backups({ store: roots.store, running: isRunning });
    const ok = live.ok && kept.ok;
    const message = !live.ok ? live.message : kept.message;
    // A read reports through the cards, not the footer; only a refusal is worth the status line
    // (it says why there is no list, which is the one thing the cards cannot show).
    if (!ok) setStatus(message, true);
    return {
      ok,
      message,
      saves: roots.saves,
      store: roots.store,
      containers: live.containers,
      snapshots: kept.snapshots,
    };
  });

  ipcMain.handle('saves:backup', (event, payload) => {
    const roots = saveRoots();
    const request = payload && typeof payload === 'object' ? payload : { title: payload };
    const result = saves.backup({
      saves: roots.saves,
      store: roots.store,
      title: typeof request.title === 'string' ? request.title : '',
      overwrite: request.overwrite === true,
      running: gameRunning,
    });
    setStatus(result.message, !result.ok);
    return result;
  });

  ipcMain.handle('saves:restore', (event, payload) => {
    const roots = saveRoots();
    const request = payload && typeof payload === 'object' ? payload : {};
    const result = saves.restore({
      saves: roots.saves,
      store: roots.store,
      name: request.name,
      scope: request.scope,
      running: gameRunning,
    });
    setStatus(result.message, !result.ok);
    return result;
  });

  ipcMain.handle('saves:delete-backup', (event, name) => {
    const roots = saveRoots();
    const result = saves.deleteBackup({ store: roots.store, name });
    setStatus(result.message, !result.ok);
    return { ok: result.ok, message: result.message };
  });

  ipcMain.handle('saves:rename-backup', (event, payload) => {
    const roots = saveRoots();
    const request = payload && typeof payload === 'object' ? payload : {};
    const result = saves.renameBackup({
      store: roots.store,
      name: request.name,
      title: request.title,
    });
    setStatus(result.message, !result.ok);
    return { ok: result.ok, message: result.message, title: result.title || '' };
  });

  ipcMain.handle('saves:open-folder', async (event, name) => {
    const roots = saveRoots();
    const folder = saves.snapshotFolder({ store: roots.store, name });
    if (!folder.ok) {
      setStatus(folder.message, true);
      return { ok: false, message: folder.message };
    }
    const error = await shell.openPath(folder.path);
    if (error) {
      const message = `Could not open ${folder.path}: ${error}`;
      setStatus(message, true);
      return { ok: false, message };
    }
    return { ok: true, message: `Opened ${folder.path}.` };
  });

  ipcMain.on('window:minimize', () => win && win.minimize());
  ipcMain.on('window:toggle-max', () => {
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window:close', () => win && win.close());

  ipcMain.handle('close:decision', (event, decision) => {
    if (!win) return { ok: true };
    if (decision === 'cancel') return { ok: true };
    if (decision === 'save') {
      const result = saveSettings();
      if (!result.ok) {
        setStatus(result.error, true);
        return { ok: false, error: result.error };
      }
    }
    quitting = true;
    win.close();
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------------------
// Screenshots (--shots): one PNG per page, then quit. Never launches the game.
// The sandbox home decides what is shot: with no game folder the run writes first-run.png (the
// game-executable modal); with developer mode off it writes save-manager.png, graphics-s.png or
// graphics-x.png (per the console profile that home stores), advanced.png and launcher.png; with
// it on, it also writes dev.png. It also writes sidebar-version.png, sidebar-update.png and
// sidebar-restart.png from the sidebar. Nothing is changed; the game is not started.
// ---------------------------------------------------------------------------------------
async function captureShots() {
  const folder = path.join(app.getAppPath(), 'shots');
  fs.mkdirSync(folder, { recursive: true });
  const profile = config.engine.console === 'series-s' ? 'series-s' : 'series-x';
  const shoot = async (name, index) => {
    await win.webContents.executeJavaScript('window.__zeexRefresh()');
    await win.webContents.executeJavaScript(`window.__zeexShowPage(${index})`);
    // The Save manager reads the save tree after it is shown; wait for that read to finish
    // so the shot carries the list instead of its "Reading…" line.
    if (name === 'save-manager') {
      const until = Date.now() + 3000;
      while (Date.now() < until) {
        const reading = await win.webContents.executeJavaScript(
          "document.body.innerText.includes('Reading the saves')");
        if (!reading) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 350));
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(folder, `${name}.png`), image.toPNG());
    process.stdout.write(`shots/${name}.png\n`);
  };

  // A first run is the modal: that is the whole panel until a game folder is chosen.
  if (!gameFound) {
    await shoot('first-run', 0);
    quitting = true;
    app.quit();
    return;
  }

  // The Launcher page is the last one: Save manager (0), Graphics (1), Advanced (2), Dev (3, only
  // when developer mode is on), then Launcher at visiblePages().length.
  await shoot('save-manager', 0);
  const launcherIndex = visiblePages().length;
  if (config.developer) {
    await shoot(profile === 'series-s' ? 'graphics-s' : 'graphics-x', 1);
    await shoot('advanced', 2);
    await shoot('dev', 3);
    await shoot('dev-launcher', launcherIndex);
  } else {
    await shoot(profile === 'series-s' ? 'graphics-s' : 'graphics-x', 1);
    await shoot('advanced', 2);
    await shoot('launcher', launcherIndex);
  }

  // The sidebar in its three states. Fake self-update phases are pushed to the renderer for the
  // shot only; launcher.json is not touched.
  const bounds = win.getContentBounds();
  const region = { x: 0, y: 40, width: 210, height: Math.max(240, bounds.height - 40) };
  const sidebarShot = async (name, patch) => {
    const real = selfUpdater ? selfUpdater.snapshot() : {};
    win.webContents.send('state', { ...snapshot(), selfUpdate: { ...real, ...patch } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const image = await win.webContents.capturePage(region);
    fs.writeFileSync(path.join(folder, `${name}.png`), image.toPNG());
    process.stdout.write(`shots/${name}.png\n`);
  };
  await sidebarShot('sidebar-version', { phase: 'idle' });
  await sidebarShot('sidebar-update', { phase: 'available', latest: 'v1.0.11' });
  await sidebarShot('sidebar-restart', { phase: 'downloaded', latest: 'v1.0.11' });
  pushState();

  quitting = true;
  app.quit();
}

// ---------------------------------------------------------------------------------------
// App lifecycle
// ---------------------------------------------------------------------------------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(async () => {
    mark('whenReady');
    app.setAppUserModelId('com.zeeex.launcher');

    // Only what the window needs to exist runs before it: where its files are. The home is made
    // first — the move of the earlier build's folder is synchronous and has to happen before any
    // write (it is one rename, not a scan) — and launcher.json is a kilobyte.
    where = configStore.paths(process.env);
    const home = configStore.ensureHome(process.env);
    homeProblem = home.ok ? '' : home.error;
    if (!home.ok) process.stderr.write(`${home.error}\n`);
    config = configStore.readConfig(process.env);

    // The launcher's own updates: electron-updater where it can run (the installed build), the
    // public GitHub API otherwise. ZEEX_UPDATE_FEED points the download feed somewhere else
    // (a mirror, or a local feed in a test).
    let autoUpdater = null;
    if (app.isPackaged && !PORTABLE) {
      ({ autoUpdater } = require('electron-updater'));
      if (process.env.ZEEX_UPDATE_FEED) {
        autoUpdater.setFeedURL({ provider: 'generic', url: process.env.ZEEX_UPDATE_FEED });
      }
    }
    selfUpdater = selfUpdate.createSelfUpdate({
      appVersion: app.getVersion(),
      portable: PORTABLE,
      autoUpdater,
      onChange: (snapshot) => {
        if (win && !win.isDestroyed()) pushState();
        if (snapshot.phase === 'downloaded' && snapshot.latest) {
          setStatus(`Update ${snapshot.latest} downloaded — it installs when you close the launcher.`);
        } else if (snapshot.phase === 'error' && snapshot.error) {
          setStatus(`Update check failed: ${snapshot.error}`, true);
        }
      },
    });
    selfUpdater.init();

    registerIpc();
    mark('preWindowWork');
    createWindow();

    // Nothing else may stand between the process and the window: the page starts loading above,
    // and the rest of the startup runs from `shown` (after `ready-to-show` → `show()`), with the
    // renderer waiting on it rather than the window waiting on the renderer.
    ipcMain.once('renderer:ready', async () => {
      if (SHOTS_MODE) {
        await captureShots();
        return;
      }
      // The panel work runs from the window's show handler and may still be going: pressing on
      // would push a snapshot of a half-built panel and skip the update check for this run.
      await afterRendererReady({
        waitForPanel: () => panelWork,
        pushState,
        isGameFound: () => gameFound,
        scheduleUpdateCheck: () => {
          if (config.autoUpdate) setTimeout(() => runUpdateCheck({ quiet: true }), 0);
        },
      });
      if (PLAY_ONCE) await playOnce();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    if (pollTimer) clearInterval(pollTimer);
  });
}
