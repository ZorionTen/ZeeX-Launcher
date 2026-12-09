'use strict';

// The launcher's own updates. The engine's release check (updater.js) is a different thing: this
// one looks at ZorionTen/ZeeX-Launcher and updates the launcher itself.
//
// The installed build uses electron-updater (GitHub provider, NSIS): check, download only when
// the player asks, install on quit or on Restart. The portable build has no installer to run, so
// it asks the public GitHub API for the newest tag and offers the release page instead.

const DEFAULT_REPO = { owner: 'ZorionTen', repo: 'ZeeX-Launcher' };

// The portable wrapper sets this; the installed app has no such variable.
function isPortable(env = process.env) {
  return !!(env && env.PORTABLE_EXECUTABLE_DIR);
}

function versionParts(version) {
  return String(version == null ? '' : version)
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .map((part) => {
      const number = parseInt(part, 10);
      return Number.isFinite(number) ? number : 0;
    });
}

// 1 when `a` is newer than `b`, -1 when older, 0 when the same (1.0.10 > 1.0.9).
function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const one = left[i] || 0;
    const other = right[i] || 0;
    if (one !== other) return one > other ? 1 : -1;
  }
  return 0;
}

function releasePage(repo = DEFAULT_REPO) {
  return `https://github.com/${repo.owner}/${repo.repo}/releases/latest`;
}

// The newest release tag, for the builds electron-updater cannot serve (portable, a source run).
async function latestTag({ fetchImpl = fetch, repo = DEFAULT_REPO, timeout = 15000 } = {}) {
  const response = await fetchImpl(
    `https://api.github.com/repos/${repo.owner}/${repo.repo}/releases/latest`,
    {
      headers: { 'user-agent': 'ZeeX-Launcher', accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(timeout),
    },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const release = await response.json();
  const tag = String((release && release.tag_name) || '').trim();
  if (!tag) throw new Error('the newest release has no tag');
  return tag;
}

// `autoUpdater` is electron-updater's, or null where it cannot work (portable, a source run).
function createSelfUpdate({
  appVersion,
  portable = false,
  autoUpdater = null,
  repo = DEFAULT_REPO,
  fetchImpl = fetch,
  onChange = () => {},
}) {
  const state = {
    portable: !!portable,
    canSelfUpdate: !portable && !!autoUpdater,
    phase: 'idle', // idle | checking | available | downloading | downloaded | error
    version: String(appVersion || ''),
    latest: '',
    // The newest tag the check saw, whether or not it was newer than this build: the LAUNCHER
    // card's "Latest release" is what the check found, not only what it offered.
    found: '',
    error: '',
    progress: 0,
  };
  let wired = false;
  let checking = false;

  const snapshot = () => ({
    portable: state.portable,
    canSelfUpdate: state.canSelfUpdate,
    phase: state.phase,
    version: state.version,
    latest: state.latest,
    found: state.found,
    error: state.error,
    progress: state.progress,
    canInstall: state.phase === 'downloaded' && state.canSelfUpdate,
    releaseUrl: releasePage(repo),
  });

  const set = (patch) => {
    Object.assign(state, patch);
    onChange(snapshot());
  };

  // electron-updater is only wired where it can work; portable and source runs never call it.
  function init() {
    if (!state.canSelfUpdate) return snapshot();
    autoUpdater.autoDownload = false; // the download starts on the player's press, never before
    autoUpdater.autoInstallOnAppQuit = true; // "installs when you close the launcher"
    if (!wired) {
      wired = true;
      autoUpdater.on('checking-for-update', () => set({ phase: 'checking', error: '' }));
      autoUpdater.on('update-available', (info) => set({
        phase: 'available',
        latest: String((info && info.version) || ''),
        found: String((info && info.version) || state.found),
        error: '',
      }));
      autoUpdater.on('update-not-available', (info) => set({
        phase: 'idle',
        latest: '',
        found: String((info && info.version) || state.found),
        error: '',
      }));
      autoUpdater.on('download-progress', (progress) => set({
        phase: 'downloading',
        progress: Math.max(0, Math.min(100, Math.round((progress && progress.percent) || 0))),
      }));
      autoUpdater.on('update-downloaded', (info) => set({
        phase: 'downloaded',
        latest: String((info && info.version) || state.latest),
        found: String((info && info.version) || state.found),
        progress: 100,
        error: '',
      }));
      autoUpdater.on('error', (error) => set({
        phase: 'error',
        error: String((error && error.message) || error),
      }));
    }
    return snapshot();
  }

  async function check() {
    // The card's button is disabled while a check runs; this keeps a second caller (the DETAILS
    // link, the startup timer) from starting another one anyway.
    if (checking) return snapshot();
    checking = true;
    set({ phase: 'checking', error: '' });
    try {
      if (!state.canSelfUpdate) {
        try {
          const tag = await latestTag({ fetchImpl, repo });
          const newer = compareVersions(tag, state.version) > 0;
          set({ phase: newer ? 'available' : 'idle', latest: tag, found: tag, error: '' });
        } catch (error) {
          set({ phase: 'error', error: String((error && error.message) || error) });
        }
        return snapshot();
      }
      try {
        await autoUpdater.checkForUpdates();
        // electron-updater reports its outcome by event; if a build ever resolves without one,
        // the card must not be left on "Checking…" forever.
        if (state.phase === 'checking') set({ phase: 'idle' });
      } catch (error) {
        set({ phase: 'error', error: String((error && error.message) || error) });
      }
      return snapshot();
    } finally {
      checking = false;
    }
  }

  async function download() {
    if (!state.canSelfUpdate) return snapshot();
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      set({ phase: 'error', error: String((error && error.message) || error) });
    }
    return snapshot();
  }

  function install() {
    if (!state.canSelfUpdate || state.phase !== 'downloaded') return false;
    // Silent, and started again after: an update is one press, not an installer to click through.
    autoUpdater.quitAndInstall(true, true);
    return true;
  }

  return { snapshot, init, check, download, install };
}

module.exports = {
  DEFAULT_REPO,
  compareVersions,
  createSelfUpdate,
  isPortable,
  latestTag,
  releasePage,
};
