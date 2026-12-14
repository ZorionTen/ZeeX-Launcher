'use strict';

// The EXPERIMENTAL badge: which choices carry it, what the pill says, and that a choice without
// the field carries nothing at all (so a row without a marked choice is drawn as it was).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { experimentalBadge, hasExperimentalChoice, rowBadges, EXPERIMENTAL, WHY } =
  require('../src/picker.mjs');
const layout = require('../electron/layout');

const SHIPPED = path.join(__dirname, '..', 'src', 'layout.json');

function row(pages, key) {
  return layout.allRows(pages).find((item) => item.key === key);
}

test('an unmarked choice carries no badge', () => {
  assert.equal(experimentalBadge({ value: 'dlss', text: 'DLSS' }), null);
  assert.equal(experimentalBadge({ value: 'x', text: 'x', experimental: false }), null);
  assert.equal(experimentalBadge(null), null);
  assert.equal(hasExperimentalChoice({ choices: [{ value: 'a', text: 'a' }] }), false);
  assert.deepEqual(rowBadges({ choices: [{ value: 'a', text: 'a' }] }), []);
});

test('a marked choice carries the pill, with its own reason as the tooltip', () => {
  const badge = experimentalBadge({ value: 'fsr', text: 'FSR', experimental: true, experimentalWhy: 'No runtime.' });
  assert.deepEqual(badge, { text: EXPERIMENTAL, title: 'No runtime.' });
  assert.equal(EXPERIMENTAL, 'EXPERIMENTAL');
  // A mark with no reason still says what it means.
  assert.deepEqual(experimentalBadge({ value: 'x', text: 'x', experimental: true }),
    { text: EXPERIMENTAL, title: WHY });
  assert.deepEqual(experimentalBadge({ value: 'x', text: 'x', experimental: true, experimentalWhy: '   ' }),
    { text: EXPERIMENTAL, title: WHY });
});

test('only the marked choices of the shipped layout carry a badge', () => {
  const pages = layout.loadLayout(SHIPPED).pages;
  assert.deepEqual(rowBadges(row(pages, 'LARP_RESOLUTION')).map((badge) => badge.value),
    ['3840x2160', '3440x1440', '5120x1440']);
  assert.deepEqual(rowBadges(row(pages, 'LARP_UPSCALER')).map((badge) => badge.value), ['fsr']);
  assert.deepEqual(rowBadges(row(pages, 'LARP_FRAME_GENERATOR')).map((badge) => badge.value),
    ['fsr', 'ditto']);
  assert.deepEqual(rowBadges(row(pages, 'upscaler_accel')).map((badge) => badge.value), ['on']);

  // Nothing else: the other rows of both pages carry no badge at all.
  const marked = [];
  for (const item of layout.allRows(pages)) {
    if (hasExperimentalChoice(item)) marked.push(item.key);
  }
  assert.deepEqual(marked,
    ['LARP_RESOLUTION', 'LARP_UPSCALER', 'upscaler_accel', 'LARP_FRAME_GENERATOR']);
  // The frame-rate, scale, sharpening, display, prompt and diagnostics rows are all plain.
  for (const key of ['LARP_FRAME_RATE', 'LARP_UPSCALER_SCALE', 'LARP_SHARPENING',
    'LARP_DISPLAY_MODE', 'LARP_REPLACE_STREAMS', 'LARP_SHOWS', 'LARP_LOG']) {
    assert.equal(hasExperimentalChoice(row(pages, key)), false, `${key} carries no badge`);
  }
  // DLSS is not marked: its label already says "RTX 40 or newer".
  const generator = row(pages, 'LARP_FRAME_GENERATOR');
  assert.equal(generator.choices.find((choice) => choice.value === 'dlss').experimental, undefined);
  // A marked choice's tooltip says why it may break.
  for (const badge of rowBadges(row(pages, 'LARP_RESOLUTION'))) {
    assert.match(badge.title, /memory|VRAM/);
  }
});

test('choices without the field carry no extra keys, so their rows render unchanged', () => {
  const parsed = layout.parseLayout(JSON.stringify({
    pages: [{
      title: 'X',
      sections: [{
        title: 'S',
        rows: [{
          key: 'LARP_A',
          label: 'a',
          default: 'on',
          note: 'plain',
          choices: [{ value: 'on', text: 'On' }, { value: 'off' }],
        }],
      }],
    }],
  }));
  const [plain] = parsed.pages[0].sections[0].rows;
  // Exactly the two fields the renderer has always read: no experimental, no experimentalWhy.
  assert.deepEqual(plain.choices, [{ value: 'on', text: 'On' }, { value: 'off', text: 'off' }]);
  assert.deepEqual(Object.keys(plain.choices[0]), ['value', 'text']);
  assert.equal(hasExperimentalChoice(plain), false);
});

test('the field is copied only when it is a real mark, and the reason only when it is text', () => {
  const parsed = layout.parseLayout(JSON.stringify({
    pages: [{
      title: 'X',
      sections: [{
        title: 'S',
        rows: [{
          key: 'LARP_A',
          label: 'a',
          default: 'a',
          choices: [
            { value: 'a' },
            { value: 'b', experimental: 'yes' },
            { value: 'c', experimental: true },
            { value: 'd', experimental: true, experimentalWhy: 'runtime may be absent' },
          ],
        }],
      }],
    }],
  }));
  const [parsedRow] = parsed.pages[0].sections[0].rows;
  assert.deepEqual(parsedRow.choices[0], { value: 'a', text: 'a' });
  assert.deepEqual(parsedRow.choices[1], { value: 'b', text: 'b' });
  assert.deepEqual(parsedRow.choices[2], { value: 'c', text: 'c', experimental: true });
  assert.deepEqual(parsedRow.choices[3],
    { value: 'd', text: 'd', experimental: true, experimentalWhy: 'runtime may be absent' });
  assert.deepEqual(rowBadges(parsedRow).map((badge) => badge.value), ['c', 'd']);
  assert.equal(rowBadges(parsedRow)[1].title, 'runtime may be absent');
});
