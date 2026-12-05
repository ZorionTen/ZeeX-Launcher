'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const configStore = require('./config');
const {
  SettingsDocument,
  compose,
  isRowVisible,
  loadBaseline,
  loadValues,
  readLegacySettings,
  sha256,
  writeFileAtomic,
} = require('./settings-store');
const { allRows, loadLayout } = require('./layout');
const updater = require('./updater');
const game = require('./game');

const APP_TITLE = 'ZeeX — VI Launcher';
const SHOTS_MODE = process.argv.includes('--shots');
const LAUNCHER_PAGE = {
  title: 'Launcher',
  subtitle: 'Startup behaviour and the folders it uses.',
  launcher: true,
  sections: [],
};

let win = null;
let where = null;
let config = null;
let layout = null;
let rows = [];
let values = {};
let baseline = {};
let initial = {};
let gameDir = '';
let gameFound = false;
let homeProblem = '';
let importedFile = '';
let running = false;
let launching = false;
let pollTimer = null;
let quitting = false;
let boundsTimer = null;

const state = {
  status: { text: 'Ready.', error: false },
  updateStatus: '',
};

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
// A first run beside the earlier build's settings shows those settings, keys renamed: nothing is
// written until Save, which writes them into this build's file while the engine's own carry-over
// may not have run yet. The baseline stays what this build's file holds (no line at all), so the
// panel says plainly that they are not saved here yet.
function loadSettings({ keepStatus = false, keepEdits = false } = {}) {
  let doc;
  let warning = '';
  try {
    doc = SettingsDocument.read(where.settingsFile);
  } catch (error) {
    warning = `Could not read the settings file (${error.message}); showing the defaults.`;
    doc = SettingsDocument.empty();
  }
  let source = doc;
  let imported = null;
  importedFile = '';
  if (!doc.existed) {
    for (const file of configStore.legacySettingsCandidates(process.env)) {
      try {
        imported = readLegacySettings(file);
      } catch (error) {
        imported = null; // an old file that cannot be read is simply not shown
      }
      if (imported) {
        importedFile = file;
        break;
      }
    }
    if (imported) source = imported;
  }
  const previous = values;
  rows = pageRows();
  const loaded = loadValues(source, rows);
  const shown = {};
  for (const row of rows) {
    shown[row.key] = keepEdits && Object.prototype.hasOwnProperty.call(previous, row.key)
      ? previous[row.key]
      : loaded[row.key];
  }
  values = shown;
  initial = { ...loaded };
  baseline = loadBaseline(doc, rows);
  if (warning) setStatus(warning, true);
  else if (imported) {
    setStatus('Showing the settings of the earlier build; Save writes them to ' +
      `${where.settingsFile}.`);
  } else if (!keepStatus) setStatus(`Settings loaded from ${where.settingsFile}.`);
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

function snapshot() {
  return {
    title: APP_TITLE,
    pages: [...visiblePages(), LAUNCHER_PAGE],
    values,
    baseline,
    initial,
    dirty: isDirty(),
    gameDir,
    gameFound,
    settingsPath: where.settingsFile,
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
    status: state.status,
  };
}

function pushState() {
  if (win && !win.isDestroyed()) win.webContents.send('state', snapshot());
}

// ---------------------------------------------------------------------------------------
// Settings save
// ---------------------------------------------------------------------------------------
// After a save the file holds what every visible row showed. A hidden row was not written:
// its shown value goes back to what the file still holds, and its baseline stays as it was.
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

function saveSettings() {
  if (!isDirty()) return { ok: true, wrote: false, message: 'No changes to save.' };
  const home = configStore.ensureHome(process.env);
  if (!home.ok) return { ok: false, error: home.error };
  const previousHeld = { owned: config.heldOwned, hash: config.heldHash };
  let result;
  try {
    const doc = SettingsDocument.read(where.settingsFile);
    result = compose({
      doc,
      rows,
      values,
      baseline,
      gameDir,
      settingsHome: where.home,
      legacyHome: where.legacyHome,
      heldOwned: config.heldOwned,
      heldHash: config.heldHash,
    });
  } catch (error) {
    return { ok: false, error: `Could not read ${where.settingsFile}: ${error.message}` };
  }
  if (!result) {
    acceptSaved();
    return { ok: true, wrote: false, message: 'No changes to save.' };
  }

  // launcher.json goes first: a stale hash matches no text on disk and is inert.
  config.heldOwned = result.heldOwnedAfter;
  config.heldHash = result.heldOwnedAfter ? sha256(result.text) : '';
  try {
    configStore.writeConfig(config);
  } catch (error) {
    // ownership is then simply not claimed; the settings write still goes ahead
  }
  try {
    writeFileAtomic(where.settingsFile, result.text);
  } catch (error) {
    config.heldOwned = previousHeld.owned;
    config.heldHash = previousHeld.hash;
    try {
      configStore.writeConfig(config);
    } catch (ignored) {
      // a stale hash matches no on-disk text
    }
    return { ok: false, error: `Could not write ${where.settingsFile}: ${error.message}` };
  }
  acceptSaved();
  return { ok: true, wrote: true, message: `Saved ${where.settingsFile}.` };
}

// ---------------------------------------------------------------------------------------
// Launch
// ---------------------------------------------------------------------------------------
async function chooseFolder() {
  const result = await dialog.showOpenDialog(win, {
    title: 'Choose the game folder (the one holding ZX.exe)',
    properties: ['openDirectory'],
    ...(gameDir ? { defaultPath: gameDir } : {}),
  });
  if (result.canceled || !result.filePaths.length) return false;
  const folder = result.filePaths[0];
  if (!configStore.hasExe(folder)) {
    setStatus(`That folder has no ${configStore.EXE_NAME}: ${folder}`, true);
    return false;
  }
  config.gameDir = folder;
  try {
    configStore.writeConfig(config);
  } catch (error) {
    setStatus(`Could not remember the folder: ${error.message}`, true);
  }
  try {
    configStore.writeGameDirFile(folder);
  } catch (error) {
    setStatus(`Could not record the folder for other tools: ${error.message}`, true);
  }
  refreshGameDir();
  setStatus(`Game folder: ${gameDir}`);
  pushState();
  return true;
}

function startRunningPoll() {
  if (pollTimer) clearInterval(pollTimer);
  let sawGame = false;
  let emptyTicks = 0;
  pollTimer = setInterval(() => {
    const pids = game.gameProcesses(gameDir);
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
      const chosen = await chooseFolder();
      if (!chosen) {
        setStatus(`${configStore.EXE_NAME} is not in a game folder — choose the folder first.`, true);
        return { ok: false };
      }
    }

    const pids = game.gameProcesses(gameDir);
    if (pids.length > 0) {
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

    const saved = saveSettings();
    if (!saved.ok) {
      setStatus(saved.error, true);
      return { ok: false };
    }
    pushState();

    try {
      const started = await game.launchGame({
        gameDir,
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
// Auto update
// ---------------------------------------------------------------------------------------
let updateBusy = false;

async function runUpdateCheck({ quiet = false } = {}) {
  if (updateBusy || SHOTS_MODE || !gameFound) return;
  updateBusy = true;
  if (!quiet) setStatus('Checking GitHub for a newer ZX.exe…');
  try {
    const result = await updater.checkForUpdate({
      gameDir,
      config,
      env: process.env,
      tokenFile: where.tokenFile,
    });
    config.lastUpdateCheck = new Date().toISOString();
    if (result.update) config.update = result.update;
    try {
      configStore.writeConfig(config);
    } catch (error) {
      // the status already tells the story of the check itself
    }
    state.updateStatus = result.status;
    setStatus(result.status, /failed|rejected/.test(result.status));
    pushState();
  } finally {
    updateBusy = false;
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

function createWindow() {
  const bounds = clampBounds(config.window || {});
  win = new BrowserWindow({
    ...bounds,
    minWidth: configStore.WINDOW_MIN.width,
    minHeight: configStore.WINDOW_MIN.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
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

  win.once('ready-to-show', () => {
    win.show();
    if (homeProblem) {
      setStatus(homeProblem, true);
    } else if (importedFile && !gameFound) {
      // The first thing an upgrading player should read: their picture is here, and Save keeps it.
      setStatus('Showing the settings of the earlier build; Save writes them to ' +
        `${where.settingsFile}.`);
    } else if (!gameFound) {
      setStatus(`${configStore.EXE_NAME} is not in a game folder yet — choose the folder first.`, true);
    }
  });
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
function registerIpc() {
  ipcMain.handle('state:get', () => snapshot());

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

  // The page set and the rows follow the toggle at once: no restart, and no write to the game's
  // settings file (only launcher.json records the choice).
  ipcMain.handle('launcher:set-developer', (event, enabled) => {
    config.developer = !!enabled;
    try {
      configStore.writeConfig(config);
    } catch (error) {
      setStatus(`Could not save the launcher setting: ${error.message}`, true);
      return { ok: false };
    }
    loadSettings({ keepStatus: true, keepEdits: true });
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

  ipcMain.handle('folder:choose', async () => {
    const changed = await chooseFolder();
    return { ok: changed };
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
// Developer mode decides which pages exist, so each sandbox home names its own state in
// launcher.json: with it off the run writes player-general.png (and general-s.png or
// general-x.png, per DARNER_MENU_CONSOLE in that home) plus launcher.png; with it on the run
// writes dev-advanced.png. The files are not changed; the game is not started.
// ---------------------------------------------------------------------------------------
async function captureShots() {
  const folder = path.join(app.getAppPath(), 'shots');
  fs.mkdirSync(folder, { recursive: true });
  let profile = 'series-x';
  try {
    const doc = SettingsDocument.read(where.settingsFile);
    profile = doc.get('DARNER_MENU_CONSOLE') === 'series-s' ? 'series-s' : 'series-x';
  } catch (error) {
    // an unreadable file means the default profile; the window already shows it
  }
  const shoot = async (name, index) => {
    await win.webContents.executeJavaScript('window.__zeexRefresh()');
    await win.webContents.executeJavaScript(`window.__zeexShowPage(${index})`);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const image = await win.webContents.capturePage();
    fs.writeFileSync(path.join(folder, `${name}.png`), image.toPNG());
    process.stdout.write(`shots/${name}.png\n`);
  };

  // The Launcher page is the last one: General first, Advanced when it is offered.
  const launcherIndex = visiblePages().length;
  if (config.developer) {
    await shoot('dev-advanced', 1);
    await shoot('dev-launcher', launcherIndex);
  } else {
    await shoot(profile === 'series-s' ? 'general-s' : 'general-x', 0);
    await shoot('player-general', 0);
    await shoot('launcher', launcherIndex);
  }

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
    app.setAppUserModelId('com.zeeex.launcher');
    where = configStore.paths(process.env);
    // Before anything is written: the earlier build's folder becomes this one (once), or this one
    // is made. A folder a running game holds is left alone and named in the window instead.
    const home = configStore.ensureHome(process.env);
    homeProblem = home.ok ? '' : home.error;
    if (!home.ok) process.stderr.write(`${home.error}\n`);
    config = configStore.readConfig(process.env);
    refreshGameDir();

    // A layout.json beside the exe overrides the copy shipped inside the app.
    const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'));
    const beside = path.join(exeDir, 'layout.json');
    const embedded = path.join(__dirname, '..', 'src', 'layout.json');
    const layoutFile = fs.existsSync(beside) ? beside : embedded;
    layout = loadLayout(layoutFile);
    loadSettings({ keepStatus: true });

    registerIpc();
    createWindow();

    // The renderer says so once its first page is built: capturing before that catches an
    // empty window, and the first state push would arrive before anything could use it.
    ipcMain.once('renderer:ready', async () => {
      if (SHOTS_MODE) {
        await captureShots();
        return;
      }
      pushState();
      if (config.autoUpdate && gameFound) {
        setTimeout(() => runUpdateCheck({ quiet: true }), 700);
      }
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
