'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const selfUpdate = require('../electron/self-update');

// electron-updater's autoUpdater, as the launcher uses it: an emitter with the three calls.
function fakeAutoUpdater() {
  const handlers = new Map();
  const calls = [];
  return {
    calls,
    handlers,
    autoDownload: true,
    autoInstallOnAppQuit: false,
    on(name, handler) { handlers.set(name, handler); },
    emit(name, payload) { const handler = handlers.get(name); if (handler) handler(payload); },
    async checkForUpdates() { calls.push('checkForUpdates'); this.emit('checking-for-update'); },
    async downloadUpdate() { calls.push('downloadUpdate'); this.emit('download-progress', { percent: 42 }); },
    quitAndInstall(...args) { calls.push(`quitAndInstall:${args.join(',')}`); },
  };
}

function feed(tag, { fail = false } = {}) {
  return async () => {
    if (fail) throw new Error('no network');
    return {
      ok: true,
      status: 200,
      async json() { return { tag_name: tag }; },
    };
  };
}

test('the portable is detected by its wrapper variable', () => {
  assert.equal(selfUpdate.isPortable({ PORTABLE_EXECUTABLE_DIR: 'D:\\Games' }), true);
  assert.equal(selfUpdate.isPortable({}), false);
  assert.equal(selfUpdate.isPortable(undefined), false);
});

test('versions compare the way a release does', () => {
  assert.equal(selfUpdate.compareVersions('1.0.5', '1.0.4'), 1);
  assert.equal(selfUpdate.compareVersions('1.0.4', '1.0.5'), -1);
  assert.equal(selfUpdate.compareVersions('1.0.4', '1.0.4'), 0);
  assert.equal(selfUpdate.compareVersions('v1.0.4', '1.0.4'), 0);
  assert.equal(selfUpdate.compareVersions('1.0.10', '1.0.9'), 1);
  assert.equal(selfUpdate.compareVersions('1.0', '1.0.0'), 0);
  assert.equal(selfUpdate.compareVersions('', '0.0.0'), 0);
});

test('the portable never initialises electron-updater: it asks the GitHub API instead', async () => {
  const autoUpdater = fakeAutoUpdater();
  const updater = selfUpdate.createSelfUpdate({
    appVersion: '1.0.4',
    portable: true,
    autoUpdater,
    fetchImpl: feed('v1.0.5'),
  });
  const started = updater.init();
  assert.equal(started.canSelfUpdate, false);
  assert.equal(autoUpdater.calls.length, 0); // nothing wired, nothing checked
  assert.equal(autoUpdater.autoDownload, true); // untouched
  assert.equal(autoUpdater.handlers.size, 0);

  const after = await updater.check();
  assert.equal(after.phase, 'available');
  assert.equal(after.latest, 'v1.0.5');
  assert.equal(after.canInstall, false);
  assert.equal(autoUpdater.calls.length, 0);
  // The portable's update is a download of the release page, never an installer.
  assert.equal(updater.install(), false);
  assert.match(after.releaseUrl, /github\.com\/ZorionTen\/ZeeX-Launcher\/releases\/latest/);
});

test('a portable that is current says so, and a failed check is an error', async () => {
  const current = selfUpdate.createSelfUpdate({
    appVersion: '1.0.4', portable: true, autoUpdater: null, fetchImpl: feed('v1.0.4'),
  });
  const same = await current.check();
  assert.equal(same.phase, 'idle');
  assert.equal(same.latest, 'v1.0.4');
  // The tag the check found is kept even when it is not newer: the LAUNCHER card shows it.
  assert.equal(same.found, 'v1.0.4');

  const broken = selfUpdate.createSelfUpdate({
    appVersion: '1.0.4', portable: true, autoUpdater: null, fetchImpl: feed('', { fail: true }),
  });
  const failed = await broken.check();
  assert.equal(failed.phase, 'error');
  assert.match(failed.error, /no network/);
});

test('the installed build is initialised: no automatic download, install on quit', async () => {
  const autoUpdater = fakeAutoUpdater();
  const updater = selfUpdate.createSelfUpdate({ appVersion: '1.0.4', portable: false, autoUpdater });
  const started = updater.init();
  assert.equal(started.canSelfUpdate, true);
  assert.equal(autoUpdater.autoDownload, false);
  assert.equal(autoUpdater.autoInstallOnAppQuit, true);
  assert.ok(autoUpdater.handlers.has('update-available'));

  await updater.check();
  assert.deepEqual(autoUpdater.calls, ['checkForUpdates']);

  autoUpdater.emit('update-available', { version: '1.0.5' });
  let state = updater.snapshot();
  assert.equal(state.phase, 'available');
  assert.equal(state.latest, '1.0.5');
  assert.equal(autoUpdater.calls.includes('downloadUpdate'), false); // never without a press

  await updater.download();
  state = updater.snapshot();
  assert.equal(autoUpdater.calls.at(-1), 'downloadUpdate');
  assert.equal(state.phase, 'downloading');
  assert.equal(state.progress, 42);

  autoUpdater.emit('update-downloaded', { version: '1.0.5' });
  state = updater.snapshot();
  assert.equal(state.phase, 'downloaded');
  assert.equal(state.canInstall, true);

  assert.equal(updater.install(), true);
  assert.equal(autoUpdater.calls.at(-1), 'quitAndInstall:true,true');
});

test('an updater error is shown, and installing before a download does nothing', async () => {
  const autoUpdater = fakeAutoUpdater();
  const updater = selfUpdate.createSelfUpdate({ appVersion: '1.0.4', portable: false, autoUpdater });
  updater.init();
  autoUpdater.emit('error', new Error('HTTP 404'));
  const state = updater.snapshot();
  assert.equal(state.phase, 'error');
  assert.match(state.error, /404/);
  assert.equal(updater.install(), false);
  assert.equal(autoUpdater.calls.filter((call) => call.startsWith('quitAndInstall')).length, 0);
});

test('a source run (no electron-updater) uses the API and the release page', async () => {
  const updater = selfUpdate.createSelfUpdate({
    appVersion: '1.0.4', portable: false, autoUpdater: null, fetchImpl: feed('v1.0.5'),
  });
  const started = updater.init();
  assert.equal(started.canSelfUpdate, false);
  const state = await updater.check();
  assert.equal(state.phase, 'available');
  assert.equal(updater.install(), false);
});

test('an unchanged release is still recorded as the newest found', async () => {
  const autoUpdater = fakeAutoUpdater();
  const updater = selfUpdate.createSelfUpdate({ appVersion: '1.0.4', portable: false, autoUpdater });
  updater.init();
  autoUpdater.emit('update-not-available', { version: '1.0.4' });
  const state = updater.snapshot();
  assert.equal(state.phase, 'idle');
  assert.equal(state.latest, ''); // the DETAILS row keeps its existing "up to date" wording
  assert.equal(state.found, '1.0.4');
});

test('a check that resolves without an event does not leave the card checking', async () => {
  const autoUpdater = fakeAutoUpdater();
  autoUpdater.checkForUpdates = async () => {}; // a build that never emits an outcome
  const updater = selfUpdate.createSelfUpdate({ appVersion: '1.0.4', portable: false, autoUpdater });
  updater.init();
  const state = await updater.check();
  assert.equal(state.phase, 'idle');
});

test('a check already running is not started a second time', async () => {
  const autoUpdater = fakeAutoUpdater();
  let started = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  autoUpdater.checkForUpdates = async () => {
    started += 1;
    await gate;
  };
  const updater = selfUpdate.createSelfUpdate({ appVersion: '1.0.4', portable: false, autoUpdater });
  updater.init();
  const first = updater.check();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(updater.snapshot().phase, 'checking');
  const second = await updater.check();
  assert.equal(second.phase, 'checking');
  assert.equal(started, 1); // the second call joined the first, it did not start another
  release();
  await first;
});
