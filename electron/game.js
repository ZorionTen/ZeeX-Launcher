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
  playLogFile,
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

// The shell tool's own process-name rule: numbered deploys (ZX2.exe, ZX3.exe) count too.
const GAME_PROCESS = /^zx[0-9a-z_-]*\.exe$/i;

function queryGameProcesses() {
  const script = 'Get-CimInstance Win32_Process | Where-Object { $_.Name -match ' +
    "'^(?i)zx[0-9a-z_-]*\\.exe$'" +
    ' } | Select-Object Name,ProcessId,ExecutablePath | ConvertTo-Json -Compress';
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
}

// Only the game's processes whose image is inside this game folder, never one elsewhere. `null`
// means the query itself failed: the running state is unknown, not "not running".
function gameProcesses(gameDir, { query = queryGameProcesses, platform = process.platform } = {}) {
  if (platform !== 'win32' || !gameDir) return [];
  let output;
  try {
    output = query();
  } catch (error) {
    return null;
  }
  if (!output || !output.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch (error) {
    return null;
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const prefix = folderPrefix(gameDir);
  const found = [];
  for (const row of rows) {
    if (!row || !row.ProcessId) continue;
    if (typeof row.Name === 'string' && !GAME_PROCESS.test(row.Name)) continue;
    if (typeof row.ExecutablePath !== 'string') continue;
    if (path.resolve(row.ExecutablePath).toLowerCase().startsWith(prefix)) {
      found.push(Number(row.ProcessId));
    }
  }
  return found;
}

// true when the game is up, false when it is not, null when the check could not be made.
function gameRunning(gameDir, options) {
  const pids = gameProcesses(gameDir, options);
  return pids === null ? null : pids.length > 0;
}

// What Play does with the process query: `null` is a failed check and refuses with a reason,
// an empty list starts, any pid goes to the close-and-restart prompt.
function launchDecision(pids) {
  if (pids === null) {
    return {
      action: 'refuse',
      message: 'The running-process check could not be made — not starting another game.',
    };
  }
  if (pids.length > 0) return { action: 'restart' };
  return { action: 'start' };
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
    const pids = gameProcesses(gameDir);
    if (pids === null) return false;
    if (pids.length === 0) return true;
    await sleep(250);
  }
  const pids = gameProcesses(gameDir);
  return pids !== null && pids.length === 0;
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
//
// The child's output is not a pipe (nothing to drain, nothing to hold the launcher): launchGame
// opens `logFile` and hands the same file descriptor over as its stdout and stderr.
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
    logFile: playLogFile(env),
  };
}

// The launcher's own first line: when, what was started, and which build of it (the engine ships
// no version resource, so size and file time are its build's identity; its own first output line
// carries the build name). Never throws: a header that cannot be written is not a failed launch.
function logHeader(spec, gameDir, at = new Date()) {
  let build = 'not readable';
  try {
    const info = fs.statSync(spec.file);
    build = `${info.size} bytes, modified ${new Date(info.mtimeMs).toISOString()}`;
  } catch (error) {
    // the spawn reports a file that is gone; the line still says what was asked for
  }
  return `# ${at.toISOString()} ${spec.kind} ${spec.file} (${build}) in ${gameDir}\n`;
}

// The log this launch truncates is moved aside first, as `launcher-play-previous.log`: a launch
// used to erase the run before it, and a multi-hour session is exactly the record worth keeping
// (the same one rename `ZZZ - play.cmd` does). A log that cannot be moved never stops a launch.
function previousLogFile(file) {
  return path.join(path.dirname(file), 'launcher-play-previous.log');
}

function keepPreviousLog(file) {
  try {
    if (!fs.existsSync(file)) return false;
    fs.renameSync(file, previousLogFile(file));
    return true;
  } catch (error) {
    return false;
  }
}

// The log, truncated per launch, with the launcher's line in it; the run before it is kept as the
// previous log first. The caller closes the descriptor once the child has its own copy.
function openLaunchLog(spec, gameDir) {
  fs.mkdirSync(path.dirname(spec.logFile), { recursive: true });
  keepPreviousLog(spec.logFile);
  const fd = fs.openSync(spec.logFile, 'w');
  try {
    fs.writeSync(fd, logHeader(spec, gameDir));
  } catch (error) {
    // the child's output is still worth capturing without a header
  }
  return fd;
}

function closeQuietly(fd) {
  try {
    fs.closeSync(fd);
  } catch (error) {
    // already closed, or never opened
  }
}

function launchGame({ gameDir, engine = {}, customCommand }) {
  const spec = launchSpec({ gameDir, engine, customCommand });
  let fd = null;
  let closed = false;
  const closeLog = () => {
    if (fd == null || closed) return;
    closed = true;
    closeQuietly(fd);
  };
  try {
    fd = openLaunchLog(spec, gameDir);
  } catch (error) {
    // an unwritable log never stops a launch: the engine's output is then dropped, as before
  }
  // The same descriptor for both streams: the engine's stdout and stderr land in one file, and a
  // file is not a pipe, so nothing has to be read to let the child run.
  const stdio = fd == null ? 'ignore' : ['ignore', fd, fd];
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(spec.file, spec.args, {
        cwd: spec.cwd,
        detached: spec.detached,
        stdio,
        windowsHide: spec.windowsHide,
        env: spec.env,
      });
    } catch (error) {
      closeLog();
      reject(error);
      return;
    }
    // The child holds its own duplicate of the handle once spawned; the parent's copy closes, and
    // only once (a second close could shut a descriptor number that has since been reused).
    child.once('error', (error) => {
      closeLog();
      reject(error);
    });
    child.once('spawn', () => {
      closeLog();
      const pid = child.pid;
      child.unref();
      resolve({ pid, kind: spec.kind });
    });
  });
}

module.exports = {
  engineEnv,
  gameProcesses,
  gameRunning,
  keepPreviousLog,
  killProcesses,
  launchDecision,
  launchGame,
  launchSpec,
  logHeader,
  looksLikeProgram,
  openLaunchLog,
  prepareLaunch,
  previousLogFile,
  swapIn,
  waitForNoGame,
};
