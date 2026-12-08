'use strict';

// Launch path: swap a staged ZX.exe in under zx\, end only this folder's running game, start play.

const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const {
  EXE_NAME,
  GAME_EXE,
  NEW_NAME,
  PENDING_NAME,
  engineDir,
  engineExe,
  pendingExe,
  stagedExe,
} = require('./config');
const { consoleProfile, engineEnv } = require('./engine');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function looksLikeProgram(file) {
  try {
    const stat = fs.statSync(file);
    if (stat.size < 2) return false;
    const buffer = Buffer.alloc(2);
    const fd = fs.openSync(file, 'r');
    try {
      const read = fs.readSync(fd, buffer, 0, 2, 0);
      return read === 2 && buffer[0] === 0x4d && buffer[1] === 0x5a;
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return false;
  }
}

// The build that is replaced stays as zx\ZX.exe.bak, so a bad staged swap can be undone.
const MISSING_EXE = 'zx\\ZX.exe is missing — restore it from zx\\ZX.exe.bak in the game folder.';

function missingExeError() {
  const error = new Error(MISSING_EXE);
  error.code = 'EXE_MISSING';
  return error;
}

async function swapIn(source, gameDir) {
  fs.mkdirSync(engineDir(gameDir), { recursive: true });
  const exe = engineExe(gameDir);
  const backup = `${exe}.bak`;
  let last = null;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      // Never discard the backup while it is the only copy of the engine.
      if (fs.existsSync(exe) && fs.existsSync(backup)) fs.unlinkSync(backup);
      if (fs.existsSync(exe)) {
        fs.renameSync(exe, backup);
        try {
          fs.renameSync(source, exe);
        } catch (error) {
          try {
            fs.renameSync(backup, exe);
          } catch (ignored) {
            // the caller reports the original failure
          }
          throw error;
        }
      } else {
        fs.renameSync(source, exe);
      }
      return;
    } catch (error) {
      last = error;
      await sleep(250);
    }
  }
  if (!fs.existsSync(exe)) {
    let restored = false;
    if (fs.existsSync(backup)) {
      try {
        fs.copyFileSync(backup, exe);
        restored = fs.existsSync(exe);
      } catch (error) {
        restored = false;
      }
    }
    if (!restored) throw missingExeError();
  }
  throw last || new Error('the file stayed locked');
}

// zx\ZX-pending.exe (a hand-staged build) first, then an auto-update download.
async function prepareLaunch(gameDir) {
  const notes = [];
  const pending = pendingExe(gameDir);
  if (fs.existsSync(pending)) {
    if (!looksLikeProgram(pending)) {
      throw new Error(`${PENDING_NAME} is empty or is not a program (no MZ header): ` +
        `it was left alone and zx\\${EXE_NAME} still runs.`);
    }
    await swapIn(pending, gameDir);
    notes.push(`${PENDING_NAME} was swapped in as zx\\${EXE_NAME}.`);
  }
  const staged = stagedExe(gameDir);
  if (fs.existsSync(staged)) {
    if (!looksLikeProgram(staged)) {
      fs.unlinkSync(staged);
      throw new Error(`${NEW_NAME} is not a program (no MZ header): it was discarded.`);
    }
    await swapIn(staged, gameDir);
    notes.push(`The downloaded ${EXE_NAME} was installed in zx\\.`);
  }
  return notes;
}

function folderPrefix(gameDir) {
  return `${path.resolve(gameDir).replace(/[\\/]+$/, '')}${path.sep}`.toLowerCase();
}

// Only ZX.exe processes whose image is inside this game folder: never one elsewhere.
function gameProcesses(gameDir) {
  if (process.platform !== 'win32' || !gameDir) return [];
  const script = "Get-CimInstance Win32_Process -Filter \"Name='ZX.exe'\" | " +
    'Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress';
  let output;
  try {
    output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
  } catch (error) {
    return [];
  }
  if (!output || !output.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch (error) {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const prefix = folderPrefix(gameDir);
  const found = [];
  for (const row of rows) {
    if (!row || !row.ProcessId) continue;
    if (typeof row.ExecutablePath !== 'string') continue;
    if (path.resolve(row.ExecutablePath).toLowerCase().startsWith(prefix)) {
      found.push(Number(row.ProcessId));
    }
  }
  return found;
}

function killProcesses(pids) {
  const failures = [];
  for (const pid of pids) {
    try {
      execFileSync('taskkill', ['/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' });
    } catch (error) {
      failures.push(pid);
    }
  }
  return failures;
}

async function waitForNoGame(gameDir, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (gameProcesses(gameDir).length === 0) return true;
    await sleep(250);
  }
  return gameProcesses(gameDir).length === 0;
}

// What is started, without starting it: the test drives this, launchGame runs it.
//
// The line is the engine's own: `zx\ZX.exe run <game>\game_scarlett_master.exe --execute
// --console <profile>`, from the game folder (the title path is passed, so the game's data files
// are found from it; zx\ is only there so the engine loads the system's newer msvcp140.dll).
//
// Detached, and not hidden: Windows maps detached to DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
// which gives the console-subsystem child a console of its own (closed by the engine, see
// LARP_NO_CONSOLE below). `windowsHide` must stay off: it is STARTF_USESHOWWINDOW with SW_HIDE,
// which the game's own top-level window inherits — the game then runs with no window at all.
// Detached also keeps the game out of the launcher's process group, so closing the launcher does
// not close it.
function launchSpec({ gameDir, engine = {}, customCommand, env = process.env }) {
  const command = customCommand && customCommand.enabled ? String(customCommand.command || '').trim() : '';
  return {
    file: command ? 'cmd.exe' : engineExe(gameDir),
    args: command
      ? ['/c', command]
      : [
          'run',
          path.join(gameDir, GAME_EXE),
          '--execute',
          '--console',
          consoleProfile(engine),
        ],
    cwd: gameDir,
    env: engineEnv(engine, { gameDir, env }),
    kind: command ? 'command' : 'game',
    detached: true,
    windowsHide: false,
    stdio: 'ignore',
  };
}

function launchGame({ gameDir, engine = {}, customCommand }) {
  const spec = launchSpec({ gameDir, engine, customCommand });
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(spec.file, spec.args, {
        cwd: spec.cwd,
        detached: spec.detached,
        stdio: spec.stdio,
        windowsHide: spec.windowsHide,
        env: spec.env,
      });
    } catch (error) {
      reject(error);
      return;
    }
    child.once('error', reject);
    child.once('spawn', () => {
      const pid = child.pid;
      child.unref();
      resolve({ pid, kind: spec.kind });
    });
  });
}

module.exports = {
  engineEnv,
  gameProcesses,
  killProcesses,
  launchGame,
  launchSpec,
  looksLikeProgram,
  prepareLaunch,
  swapIn,
  waitForNoGame,
};
