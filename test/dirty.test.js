'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// The renderer's own comparison, the one that disables Save: imported as the module the panel
// loads, so a change to it that breaks the button breaks this test too.
async function dirty() {
  return import('../src/dirty.mjs');
}

const rows = [{ key: 'A' }, { key: 'B' }];
const allShown = () => true;

test('Save is enabled only while the panel differs from the settings file', async () => {
  const { hasUnsavedChanges } = await dirty();
  const file = { A: '1', B: '2' };

  // Nothing changed: the button is off.
  assert.equal(hasUnsavedChanges(rows, { A: '1', B: '2' }, file, allShown), false);

  // One row edited: on.
  assert.equal(hasUnsavedChanges(rows, { A: '3', B: '2' }, file, allShown), true);

  // A save writes what is shown, so the baseline becomes the shown values: off again.
  assert.equal(hasUnsavedChanges(rows, { A: '3', B: '2' }, { A: '3', B: '2' }, allShown), false);

  // Edited again after the save: on.
  assert.equal(hasUnsavedChanges(rows, { A: '3', B: '9' }, { A: '3', B: '2' }, allShown), true);
});

test('a hidden row never enables Save: its line is not written', async () => {
  const { hasUnsavedChanges } = await dirty();
  const file = { A: '1', B: '2' };
  const onlyA = (row) => row.key === 'A';
  assert.equal(hasUnsavedChanges(rows, { A: '1', B: '9' }, file, onlyA), false);
  assert.equal(hasUnsavedChanges(rows, { A: '9', B: '2' }, file, onlyA), true);
});

test('a value that reads the same as the file leaves Save off', async () => {
  const { hasUnsavedChanges } = await dirty();
  assert.equal(hasUnsavedChanges(rows, { A: '', B: '2' }, { A: '', B: '2' }, allShown), false);
});
