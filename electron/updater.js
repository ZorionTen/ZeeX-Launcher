'use strict';

// One release check per start (or when the toggle is turned on). Never modal, never blocking.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const { engineExe, stagedExe } = require('./config');

// The engine repository. GitHub redirects here if it is renamed. It is public, so the check
// needs no token; one can still be given in gh-token.txt or ZEEx_GH_TOKEN to lift the
// anonymous rate limit.
const REPO = 'ZorionTen/ZeeX';
const ASSET_NAME = 'ZX.exe';
const ENDPOINT = `https://api.github.com/repos/${REPO}/releases/latest`;

function readToken(env, tokenFile) {
  const named = env.ZEEx_GH_TOKEN;
  if (named && named.trim()) return named.trim();
  try {
    const token = fs.readFileSync(tokenFile, 'utf8').trim();
    return token || '';
  } catch (error) {
    return '';
  }
}

function looksLikeProgram(file) {
  try {
    const buffer = Buffer.alloc(2);
    const fd = fs.openSync(file, 'r');
    try {
      const read = fs.readSync(fd, buffer, 0, 2, 0);
      return read === 2 && buffer[0] === 0x4d && buffer[1] === 0x5a; // "MZ"
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return false;
  }
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function statOf(file) {
  try {
    return fs.statSync(file);
  } catch (error) {
    return null;
  }
}

// A progress listener is told about the bytes as they arrive, at most four times a second: one
// whole percent is worth a push, and a state with no size (no `content-length`) is kept alive on
// the timer alone. Nothing is pushed once the transfer is over — the caller says what happened.
const PROGRESS_INTERVAL_MS = 250;

// The server's own length, or nothing. The release asset carries a size too, but a server that
// does not send `content-length` must give an indeterminate row rather than a made-up percentage;
// a gzipped proxy can also make the two disagree.
function contentLength(response) {
  const header = response.headers.get('content-length');
  if (header == null) return null;
  const size = Number(header);
  return Number.isFinite(size) && size > 0 ? size : null;
}

async function download(asset, target, { onProgress } = {}) {
  const response = await fetch(asset.browser_download_url, {
    headers: { 'user-agent': 'ZeeX-Launcher', accept: 'application/octet-stream' },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const total = contentLength(response);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const part = `${target}.part`;

  let received = 0;
  let sentAt = 0;
  let sentPercent = null;
  let sent = false;

  const percentNow = () => (total ? Math.min(100, Math.floor((received / total) * 100)) : null);
  const report = (force = false) => {
    if (typeof onProgress !== 'function') return;
    const percent = percentNow();
    const at = Date.now();
    const due = percent === null
      ? at - sentAt >= PROGRESS_INTERVAL_MS
      : percent !== sentPercent && at - sentAt >= PROGRESS_INTERVAL_MS;
    if (!force && !due) return;
    sent = true;
    sentAt = at;
    sentPercent = percent;
    try {
      onProgress({ received, total, percent });
    } catch (error) {
      // a listener that throws is no reason to lose a download
    }
  };

  const count = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      report();
      callback(null, chunk);
    },
  });

  try {
    // The row says so from the first byte: "0 %" (or "Updating…") instead of a silent card.
    report(true);
    if (!response.body) throw new Error('the server sent no body');
    await pipeline(Readable.fromWeb(response.body), count, fs.createWriteStream(part));
  } catch (error) {
    // No partial file: the transfer's own half-written `.part` goes with the failure.
    try {
      fs.unlinkSync(part);
    } catch (ignored) {
      // nothing was written
    }
    throw error;
  }
  if (sent && total && sentPercent !== 100) {
    // A final whole percent, still before the caller hears about completion.
    try {
      onProgress({ received: Math.max(received, total), total, percent: 100 });
    } catch (error) {
      // a listener that throws is no reason to lose a download
    }
  }
  try {
    fs.unlinkSync(target);
  } catch (error) {
    // no previous download
  }
  fs.renameSync(part, target);
  return { bytes: received, total };
}

// Compares the release asset with the stored record and the local ZX.exe.
// Returns { status, update } where `update` is the record to store, or null.
// No local ZX.exe at all is not an error: it is the first run's job to fetch one, so it takes the
// same download path as an outdated build (into ZX.exe.new, verified the same way).
async function checkForUpdate({
  gameDir,
  config,
  env = process.env,
  tokenFile,
  endpoint = env.ZEEX_UPDATE_ENDPOINT || ENDPOINT,
  onProgress = null,
}) {
  const token = readToken(env, tokenFile);
  const headers = {
    'user-agent': 'ZeeX-Launcher',
    accept: 'application/vnd.github+json',
  };
  if (token) headers.authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(20000) });
  } catch (error) {
    return { status: 'update check failed (no network)', update: null, checked: true };
  }
  if (response.status === 404 || response.status === 403) {
    // A private (or renamed-away) repository is not an error the user can act on.
    return { status: 'update check skipped (repository not reachable)', update: null, checked: true };
  }
  if (!response.ok) {
    return { status: `update check failed (HTTP ${response.status})`, update: null, checked: true };
  }

  let release;
  try {
    release = await response.json();
  } catch (error) {
    return { status: 'update check failed (unreadable release)', update: null, checked: true };
  }
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset = assets.find((item) => item && item.name === ASSET_NAME);
  if (!asset) {
    return { status: 'update check: the latest release has no ZX.exe', update: null, checked: true };
  }

  const exe = engineExe(gameDir);
  const staged = stagedExe(gameDir);
  const local = statOf(exe);
  const apiDigest = typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')
    ? asset.digest.slice('sha256:'.length).toLowerCase()
    : null;
  const stored = config.update;
  const assetTime = Date.parse(asset.updated_at || '') || 0;

  const stagedLooksSame = statOf(staged) && asset.size != null && statOf(staged).size === asset.size;
  if (stagedLooksSame && looksLikeProgram(staged)) {
    return {
      status: 'ZX.exe update ready — it installs on the next play',
      latest: String(release.tag_name || ''),
      update: stored || {
        version: String(release.tag_name || ''),
        sha256: apiDigest || '',
        at: new Date().toISOString(),
      },
      checked: true,
    };
  }

  // A record only says anything about a file that is there: with no ZX.exe the download runs.
  const storedMatches = local && stored && (
    (apiDigest && stored.sha256 === apiDigest) ||
    (!apiDigest && stored.version === String(release.tag_name || '') && local.size === asset.size)
  );
  const localMatches = local && asset.size != null && local.size === asset.size &&
    assetTime > 0 && local.mtimeMs >= assetTime;

  if (storedMatches || localMatches) {
    return {
      status: 'ZX.exe is up to date',
      latest: String(release.tag_name || ''),
      update: null,
      checked: true,
    };
  }

  try {
    await download(asset, staged, { onProgress });
  } catch (error) {
    try {
      fs.unlinkSync(staged);
    } catch (ignored) {
      // nothing to clean up
    }
    try {
      fs.unlinkSync(`${staged}.part`);
    } catch (ignored) {
      // the download removed its own partial file
    }
    return { status: `update download failed (${error.message})`, update: null, checked: true };
  }

  const size = statOf(staged) ? statOf(staged).size : 0;
  const digest = await sha256File(staged);
  const bad = [];
  if (!looksLikeProgram(staged)) bad.push('not a program (no MZ header)');
  if (asset.size != null && size !== asset.size) bad.push(`size ${size} is not ${asset.size}`);
  if (apiDigest && digest !== apiDigest) bad.push('digest does not match');
  if (bad.length > 0) {
    try {
      fs.unlinkSync(staged);
    } catch (ignored) {
      // nothing to clean up
    }
    return { status: `update rejected (${bad.join(', ')})`, update: null, checked: true };
  }

  return {
    status: 'ZX.exe update ready — it installs on the next play',
    latest: String(release.tag_name || ''),
    update: {
      version: String(release.tag_name || ''),
      sha256: apiDigest || digest,
      at: new Date().toISOString(),
    },
    checked: true,
    // This run fetched the asset: the card says what happened rather than staying silent.
    downloaded: true,
  };
}

module.exports = { ASSET_NAME, ENDPOINT, REPO, checkForUpdate, looksLikeProgram, sha256File };
