'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { afterRendererReady } = require('../electron/startup');

test('the renderer is handed its state only after the panel work is done', async () => {
  const order = [];
  let finishPanel;
  const panel = new Promise((resolve) => { finishPanel = resolve; });

  const ready = afterRendererReady({
    waitForPanel: () => panel,
    pushState: () => order.push('push'),
    isGameFound: () => { order.push('found?'); return true; },
    scheduleUpdateCheck: () => order.push('check'),
  });

  assert.deepEqual(order, []); // nothing happens while the panel is still working
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(order, []);

  finishPanel();
  await ready;
  assert.deepEqual(order, ['push', 'found?', 'check']);
});

test('a panel that failed still has its state pushed, and no check is scheduled', async () => {
  const order = [];
  await afterRendererReady({
    waitForPanel: async () => { throw new Error('the settings file could not be read'); },
    pushState: () => order.push('push'),
    isGameFound: () => { order.push('found?'); return false; },
    scheduleUpdateCheck: () => order.push('check'),
  });
  assert.deepEqual(order, ['push', 'found?']);
});

test('a check is only scheduled once the game folder is known', async () => {
  const order = [];
  await afterRendererReady({
    waitForPanel: async () => order.push('panel'),
    pushState: () => order.push('push'),
    isGameFound: () => false,
    scheduleUpdateCheck: () => order.push('check'),
  });
  assert.deepEqual(order, ['panel', 'push']);
});
