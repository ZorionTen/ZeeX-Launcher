'use strict';

// One release check per start (or when the toggle is turned on). Never modal, never blocking.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { engineExe, stagedExe } = require('./config');

// The game repository. GitHub redirects here if the repository is renamed. It is private, so
// the check only sees releases with a token: gh-token.txt in the settings folder, or
// ZEEx_GH_TOKEN in the environment.
const REPO = 'ZorionTen/StarX';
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

async function download(asset, target) {
  const response = await fetch(asset.browser_download_url, {
    headers: { 'user-agent': 'ZeeX-Launcher', accept: 'application/octet-stream' },
    signal: AbortSignal.timeout(120000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const part = `${target}.part`;
  fs.writeFileSync(part, bytes);
  try {
    fs.unlinkSync(target);
  } catch (error) {
    // no previous download
  }
  fs.renameSync(part, target);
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
    return { status: 'ZX.exe is up to date', update: null, checked: true };
  }

  try {
    await download(asset, staged);
  } catch (error) {
    try {
      fs.unlinkSync(staged);
    } catch (ignored) {
      // nothing to clean up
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
    update: {
      version: String(release.tag_name || ''),
      sha256: apiDigest || digest,
      at: new Date().toISOString(),
    },
    checked: true,
  };
}

module.exports = { ASSET_NAME, ENDPOINT, REPO, checkForUpdate, looksLikeProgram, sha256File };
