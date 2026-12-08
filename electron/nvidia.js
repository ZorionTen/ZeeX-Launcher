'use strict';

// NVIDIA's per-application shader heap: query it with the engine's own non-elevated `nv-profile`,
// and set it with the same engine, elevated. The driver keys the profile by executable name, so
// the set covers larp.exe, ZX-larp.exe and the engine's current name (ZX.exe) too.

const { execFile } = require('node:child_process');
const path = require('node:path');

const PROFILE = 'Larp (shader heap)';
const TARGET = 'ZX.exe';
const MIN_MB = 1024;
const SET_MB = 1024;

// `ZX.exe: profile "Larp (shader heap)", shader heap 1024 MiB (0x40000000)`
const IN_PROFILE = /^(.+?): profile "([^"]*)", shader heap (.+?)\s*$/;
// `ZX.exe: in no profile, shader heap not set (the driver's 512 MiB)`
const NO_PROFILE = /^(.+?): in no profile, shader heap not set.*$/;

function parseHeap(text) {
  const found = /^(\d+)\s*MiB\b/.exec(String(text || '').trim());
  return found ? Number(found[1]) : null;
}

// Every `<exe>: ...` line the engine prints, as { exe, profile, heapMb }. Other lines (the D3D12
// runtime note) are ignored.
function parseStatus(text) {
  const rows = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let match = IN_PROFILE.exec(trimmed);
    if (match) {
      rows.push({ exe: match[1], profile: match[2], heapMb: parseHeap(match[3]) });
      continue;
    }
    match = NO_PROFILE.exec(trimmed);
    if (match) rows.push({ exe: match[1], profile: null, heapMb: null });
  }
  return rows;
}

function rowFor(rows, exe = TARGET) {
  const wanted = String(exe || '').toLowerCase();
  return (rows || []).find((row) => row.exe.toLowerCase() === wanted) || null;
}

// The decision for one executable: set only when it is named by a profile and that profile's
// heap is at least the minimum. A profile other than ours still protects the process, so the
// profile's name is reported but not required.
function assess(text, { exe = TARGET, minimum = MIN_MB } = {}) {
  const row = rowFor(parseStatus(text), exe);
  if (!row) return { phase: 'unknown', needed: null, mb: null, profile: null };
  const set = row.heapMb != null && row.heapMb >= minimum;
  return { phase: set ? 'set' : 'missing', needed: !set, mb: row.heapMb, profile: row.profile };
}

function needsSetup(text, options) {
  return assess(text, options).needed === true;
}

// Why the query failed: no NVIDIA driver is not an error to show, just "not needed".
function classifyFailure(stderr, stdout) {
  const text = `${stderr || ''}\n${stdout || ''}`;
  if (/nvapi64\.dll is not on this PC|no NVIDIA driver|no NVIDIA card|NvAPI_Initialize failed/i.test(text)) {
    return 'not-needed';
  }
  return 'error';
}

// `<engine> nv-profile`: read-only, no administrator prompt.
function query(enginePath, { cwd, env = process.env, timeout = 30000 } = {}) {
  const folder = cwd || path.dirname(path.dirname(enginePath));
  return new Promise((resolve) => {
    execFile(enginePath, ['nv-profile'], {
      cwd: folder,
      env,
      windowsHide: true,
      timeout,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error) {
        if (classifyFailure(stderr, stdout) === 'not-needed') {
          return resolve({ ok: false, notNeeded: true, error: 'no NVIDIA driver' });
        }
        const message = String(stderr || stdout || error.message || '').trim();
        return resolve({ ok: false, error: message || 'the query failed' });
      }
      resolve({ ok: true, text: String(stdout || '') });
    });
  });
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

// The elevated helper, as PowerShell run with -EncodedCommand. Start-Process -Verb RunAs raises
// the one UAC prompt; a cancelled prompt is reported as LARP_NV_CANCELLED (0x800704C7 / 1223),
// never as a failure of the launcher.
function setupScript(enginePath, { mb = SET_MB, extras = ['larp.exe', 'ZX-larp.exe'] } = {}) {
  const args = ["'nv-profile'", "'--mb'", `'${mb}'`]
    .concat(extras.flatMap((name) => ["'--exe'", psQuote(name)]))
    .join(',');
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    `  $p = Start-Process -FilePath ${psQuote(enginePath)} -ArgumentList ${args} ` +
      '-Verb RunAs -Wait -PassThru -WindowStyle Hidden',
    "  if ($p.ExitCode -ne 0) { Write-Output ('LARP_NV_EXIT ' + $p.ExitCode); exit 2 }",
    "  Write-Output 'LARP_NV_OK'",
    '} catch {',
    '  $e = $_.Exception',
    '  $code = 0',
    '  try { $code = [int]$e.NativeErrorCode } catch { }',
    "  if ($code -eq 1223 -or $e.HResult -eq -2147023673 -or $e.Message -match 'cancel') {",
    "    Write-Output 'LARP_NV_CANCELLED'",
    '    exit 3',
    '  }',
    "  Write-Output ('LARP_NV_ERROR ' + $e.Message)",
    '  exit 1',
    '}',
  ].join('\n');
}

// Run the elevated helper once. Resolves { ok } / { ok:false, cancelled:true } / { ok:false, error }.
function setup(enginePath, options = {}) {
  return new Promise((resolve) => {
    const encoded = Buffer.from(setupScript(enginePath, options), 'utf16le').toString('base64');
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      timeout: 300000,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    }, (error, stdout, stderr) => {
      const out = String(stdout || '');
      if (out.includes('LARP_NV_CANCELLED')) {
        return resolve({ ok: false, cancelled: true, error: 'the UAC prompt was cancelled' });
      }
      if (out.includes('LARP_NV_OK')) return resolve({ ok: true });
      const exited = /LARP_NV_EXIT\s+(-?\d+)/.exec(out);
      if (exited) {
        return resolve({ ok: false, cancelled: false, error: `the elevated engine exited ${exited[1]}` });
      }
      const failed = /LARP_NV_ERROR\s+(.*)/.exec(out);
      if (failed) return resolve({ ok: false, cancelled: false, error: failed[1].trim() });
      if (/cancel/i.test(`${stderr || ''}\n${out}`)) {
        return resolve({ ok: false, cancelled: true, error: 'the UAC prompt was cancelled' });
      }
      const message = String(stderr || out || (error && error.message) || '').trim();
      resolve({ ok: false, cancelled: false, error: message || 'the elevated setup did not run' });
    });
  });
}

module.exports = {
  IN_PROFILE,
  MIN_MB,
  NO_PROFILE,
  PROFILE,
  SET_MB,
  TARGET,
  assess,
  classifyFailure,
  needsSetup,
  parseHeap,
  parseStatus,
  psQuote,
  query,
  rowFor,
  setup,
  setupScript,
};
