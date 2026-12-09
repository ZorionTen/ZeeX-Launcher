'use strict';

// The DETAILS card's engine-update row: the renderer module decides whether the row is there at
// all and what it says, so the three states are asserted without a window.

const test = require('node:test');
const assert = require('node:assert/strict');

async function row() {
  return import('../src/engine-update.mjs');
}

test('idle and a check with nothing to fetch: no row at all', async () => {
  const { engineUpdateRow } = await row();
  assert.equal(engineUpdateRow(undefined), null);
  assert.equal(engineUpdateRow(null), null);
  assert.equal(engineUpdateRow({ phase: 'idle', percent: null }), null);
});

test('downloading with a size: the row appears and says the whole percent', async () => {
  const { engineUpdateRow } = await row();
  assert.deepEqual(engineUpdateRow({ phase: 'downloading', percent: 42, total: 17825792 }), {
    label: 'Engine update',
    value: '42 %',
    tone: 'normal',
  });
  assert.equal(engineUpdateRow({ phase: 'downloading', percent: 0 }).value, '0 %');
  // A stray number outside 0–100 is clamped rather than printed.
  assert.equal(engineUpdateRow({ phase: 'downloading', percent: 120 }).value, '100 %');
  assert.equal(engineUpdateRow({ phase: 'downloading', percent: 41.6 }).value, '42 %');
});

test('downloading without a size: indeterminate, never a made-up percentage', async () => {
  const { engineUpdateRow } = await row();
  assert.deepEqual(engineUpdateRow({ phase: 'downloading', percent: null, total: null }), {
    label: 'Engine update',
    value: 'Updating…',
    tone: 'normal',
  });
  assert.equal(engineUpdateRow({ phase: 'downloading' }).value, 'Updating…');
});

test('done and failed: one short line, and the row goes when the next check starts', async () => {
  const { engineUpdateRow } = await row();
  assert.deepEqual(engineUpdateRow({ phase: 'done', percent: 100 }), {
    label: 'Engine update',
    value: 'Updated — installs on next play',
    tone: 'ok',
  });
  assert.deepEqual(engineUpdateRow({
    phase: 'failed',
    error: 'update download failed (HTTP 500)',
  }), {
    label: 'Engine update',
    value: 'update download failed (HTTP 500)',
    tone: 'error',
  });
  // The main process resets the row to idle when the next check begins: the row disappears.
  assert.equal(engineUpdateRow({ phase: 'idle', percent: null, error: '' }), null);
});
