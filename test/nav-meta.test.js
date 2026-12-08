'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// The renderer module the sidebar uses.
async function meta() {
  return import('../src/nav-meta.mjs');
}

test('normal: just the running version, muted, and no second line', async () => {
  const { navMeta } = await meta();
  assert.deepEqual(navMeta({ version: '1.0.10', phase: 'idle', latest: '' }), {
    kind: 'normal',
    segments: [{ text: 'v1.0.10', tone: 'muted' }],
    sub: '',
    title: 'ZeeX Launcher v1.0.10',
  });
});

test('update available: the version stays, "Update available" is the second line', async () => {
  const { navMeta } = await meta();
  assert.deepEqual(navMeta({ version: '1.0.10', phase: 'available', latest: 'v1.0.11' }), {
    kind: 'update',
    segments: [{ text: 'v1.0.10', tone: 'muted' }],
    sub: 'Update available',
    title: 'ZeeX Launcher v1.0.10 — update available',
  });
  // Downloading keeps the same indicator until it is ready to restart.
  assert.equal(navMeta({ version: '1.0.10', phase: 'downloading' }).sub, 'Update available');
});

test('downloaded: "Restart to update" on the second line, version still on the first', async () => {
  const { navMeta } = await meta();
  assert.deepEqual(navMeta({ version: '1.0.10', phase: 'downloaded', latest: 'v1.0.11' }), {
    kind: 'restart',
    segments: [{ text: 'v1.0.10', tone: 'muted' }],
    sub: 'Restart to update',
    title: 'ZeeX Launcher v1.0.10 — restart to update',
  });
});

test('no version and no update: nothing takes the row', async () => {
  const { navMeta } = await meta();
  assert.deepEqual(navMeta(null), {
    kind: 'none', segments: [], sub: '', title: 'ZeeX Launcher',
  });
  assert.deepEqual(navMeta({ phase: 'idle' }).segments, []);
});

test('a check in progress shows only the version, never a stale update', async () => {
  const { navMeta } = await meta();
  assert.deepEqual(navMeta({ version: '1.0.10', phase: 'checking', latest: 'v1.0.11' }), {
    kind: 'normal',
    segments: [{ text: 'v1.0.10', tone: 'muted' }],
    sub: '',
    title: 'ZeeX Launcher v1.0.10',
  });
});
